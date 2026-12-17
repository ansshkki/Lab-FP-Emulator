// Free trusted certificates from Let's Encrypt (ACME v2, RFC 8555) using DNS validation, so the server never has to
// be reachable from the internet. No outside libraries: JWS signing and the certificate request are built here.
//
// DNS records are handled either through the Cloudflare API (fully automatic, including renewals and keeping the
// domain's A record pointed at this PC) or by hand (the setup script shows the record to add).
import { createHash, createPublicKey, createPrivateKey, generateKeyPairSync, sign as cryptoSign, X509Certificate } from 'node:crypto';
import { Resolver } from 'node:dns/promises';
import { networkInterfaces } from 'node:os';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { makeNetworkCheck } from './net.js';

export const DIRECTORIES = {
  production: 'https://acme-v02.api.letsencrypt.org/directory',
  staging: 'https://acme-staging-v02.api.letsencrypt.org/directory',
};
export const TERMS_URL = 'https://letsencrypt.org/repository/';

const b64u = (b) => Buffer.from(b).toString('base64url');
const sha256 = (b) => createHash('sha256').update(b).digest();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- minimal DER encoding (enough for a certificate request) ----------------

function derLength(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  for (; n > 0; n >>= 8) bytes.unshift(n & 0xff);
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function der(tag, ...parts) {
  const body = Buffer.concat(parts);
  return Buffer.concat([Buffer.from([tag]), derLength(body.length), body]);
}
const seq = (...p) => der(0x30, ...p);
const set = (...p) => der(0x31, ...p);
function oid(text) {
  const n = text.split('.').map(Number);
  const out = [40 * n[0] + n[1]];
  for (const v of n.slice(2)) {
    const b = [v & 0x7f];
    for (let x = v >> 7; x > 0; x >>= 7) b.unshift(0x80 | (x & 0x7f));
    out.push(...b);
  }
  return der(0x06, Buffer.from(out));
}

// PKCS#10 certificate request for the given names, signed with an EC P-256 key. Returns DER.
export function makeCsr(domains, privateKey) {
  const spki = createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
  const subject = seq(set(seq(oid('2.5.4.3'), der(0x0c, Buffer.from(domains[0], 'utf8')))));
  const altNames = seq(...domains.map((d) => der(0x82, Buffer.from(d, 'ascii'))));
  const extensions = seq(seq(oid('2.5.29.17'), der(0x04, altNames)));
  const attributes = der(0xa0, seq(oid('1.2.840.113549.1.9.14'), set(extensions)));
  const info = seq(der(0x02, Buffer.from([0])), subject, spki, attributes);
  const signature = cryptoSign('sha256', info, privateKey); // DER-encoded ECDSA signature
  return seq(info, seq(oid('1.2.840.10045.4.3.2')), der(0x03, Buffer.concat([Buffer.from([0]), signature])));
}

// RFC 7638 thumbprint of an EC public key.
export function jwkThumbprint(publicKey) {
  const pub = publicKey?.type === 'public' ? publicKey : createPublicKey(publicKey);
  const { crv, kty, x, y } = pub.export({ format: 'jwk' });
  return b64u(sha256(JSON.stringify({ crv, kty, x, y })));
}

// ---------------- ACME client ----------------

export class AcmeClient {
  constructor({ directoryUrl = DIRECTORIES.production, accountKey, log = () => {} }) {
    this.directoryUrl = directoryUrl;
    this.key = accountKey;
    const { crv, kty, x, y } = createPublicKey(accountKey).export({ format: 'jwk' });
    this.jwk = { crv, kty, x, y };
    this.thumbprint = jwkThumbprint(accountKey);
    this.log = log;
    this.nonce = null;
    this.kid = null;
  }

  async init() {
    const res = await fetch(this.directoryUrl);
    if (!res.ok) throw new Error(`Let's Encrypt is not reachable (${res.status}).`);
    this.dir = await res.json();
  }

  async newNonce() {
    const res = await fetch(this.dir.newNonce, { method: 'HEAD' });
    return res.headers.get('replay-nonce');
  }

  // Signed POST. payload null = "POST-as-GET".
  async post(url, payload) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const nonce = this.nonce ?? (await this.newNonce());
      this.nonce = null;
      const head = b64u(JSON.stringify({ alg: 'ES256', nonce, url, ...(this.kid ? { kid: this.kid } : { jwk: this.jwk }) }));
      const body = payload === null ? '' : b64u(JSON.stringify(payload));
      const signature = b64u(cryptoSign('sha256', Buffer.from(`${head}.${body}`), { key: this.key, dsaEncoding: 'ieee-p1363' }));
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/jose+json' },
        body: JSON.stringify({ protected: head, payload: body, signature }),
      });
      this.nonce = res.headers.get('replay-nonce');
      if (res.ok) return res;
      const problem = await res.json().catch(() => ({}));
      if (problem.type === 'urn:ietf:params:acme:error:badNonce') continue;
      throw new Error(`Let's Encrypt: ${problem.detail || res.status}`);
    }
    throw new Error("Let's Encrypt: too many retries");
  }

  async account() {
    const res = await this.post(this.dir.newAccount, { termsOfServiceAgreed: true });
    this.kid = res.headers.get('location');
  }

  async poll(url, done, what, timeoutMs = 3 * 60 * 1000) {
    const until = Date.now() + timeoutMs;
    for (;;) {
      const obj = await (await this.post(url, null)).json();
      if (done(obj)) return obj;
      if (Date.now() > until) throw new Error(`Let's Encrypt: timed out waiting for ${what}`);
      await sleep(3000);
    }
  }

  // dns: { setTxt(name, value) -> handle, removeTxt(handle) }
  async obtain(domain, dns) {
    await this.init();
    await this.account();
    const orderRes = await this.post(this.dir.newOrder, { identifiers: [{ type: 'dns', value: domain }] });
    const orderUrl = orderRes.headers.get('location');
    let order = await orderRes.json();

    for (const authzUrl of order.authorizations) {
      const authz = await (await this.post(authzUrl, null)).json();
      if (authz.status === 'valid') continue;
      const challenge = authz.challenges.find((c) => c.type === 'dns-01');
      if (!challenge) throw new Error("Let's Encrypt offered no DNS challenge.");
      const name = `_acme-challenge.${authz.identifier.value}`;
      const value = b64u(sha256(`${challenge.token}.${this.thumbprint}`));
      const handle = await dns.setTxt(name, value);
      try {
        this.log(`waiting for the DNS record ${name} to be visible...`);
        await (dns.waitForTxt ?? waitForTxt)(name, value);
        await this.post(challenge.url, {});
        const result = await this.poll(authzUrl, (a) => a.status !== 'pending', 'domain check');
        if (result.status !== 'valid') {
          const why = result.challenges?.find((c) => c.error)?.error?.detail ?? result.status;
          throw new Error(`Let's Encrypt could not verify the domain: ${why}`);
        }
      } finally {
        await dns.removeTxt?.(handle);
      }
    }

    order = await this.poll(orderUrl, (o) => o.status !== 'pending', 'order');
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    await this.post(order.finalize, { csr: b64u(makeCsr([domain], privateKey)) });
    order = await this.poll(orderUrl, (o) => o.status === 'valid' || o.status === 'invalid', 'certificate');
    if (order.status !== 'valid') throw new Error("Let's Encrypt refused to issue the certificate.");
    const certPem = await (await this.post(order.certificate, null)).text();
    return { certPem, keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }) };
  }
}

// Waits until public DNS shows the TXT record (Let's Encrypt checks from the internet).
export async function waitForTxt(name, value, timeoutMs = 10 * 60 * 1000) {
  const resolver = new Resolver();
  resolver.setServers(['1.1.1.1', '8.8.8.8']);
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const records = await resolver.resolveTxt(name).catch(() => []);
    if (records.some((chunks) => chunks.join('') === value)) {
      await sleep(15000); // let the other DNS servers catch up
      return;
    }
    await sleep(10000);
  }
  throw new Error(`The DNS record ${name} did not appear within 10 minutes.`);
}

// ---------------- Cloudflare DNS ----------------

export function cloudflareDns(token) {
  async function api(method, path, body) {
    const res = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = await res.json().catch(() => ({}));
    if (!j.success) throw new Error(`Cloudflare: ${j.errors?.map((e) => e.message).join(', ') || res.status}`);
    return j.result;
  }
  const zones = new Map();
  async function zoneFor(name) {
    const parts = name.split('.');
    for (let i = 0; i < parts.length - 1; i++) {
      const candidate = parts.slice(i).join('.');
      if (zones.has(candidate)) return zones.get(candidate);
      const found = await api('GET', `/zones?name=${encodeURIComponent(candidate)}`);
      if (found.length) {
        zones.set(candidate, found[0].id);
        return found[0].id;
      }
    }
    throw new Error(`Cloudflare: the token has no access to a zone for ${name}.`);
  }
  return {
    async setTxt(name, value) {
      const zone = await zoneFor(name);
      const rec = await api('POST', `/zones/${zone}/dns_records`, { type: 'TXT', name, content: value, ttl: 60 });
      return { zone, id: rec.id };
    },
    async removeTxt(handle) {
      await api('DELETE', `/zones/${handle.zone}/dns_records/${handle.id}`).catch(() => {});
    },
    // Points name at ip. Returns true if something changed.
    async setA(name, ip) {
      const zone = await zoneFor(name);
      const existing = await api('GET', `/zones/${zone}/dns_records?type=A&name=${encodeURIComponent(name)}`);
      if (existing[0]?.content === ip) return false;
      if (existing[0]) await api('PATCH', `/zones/${zone}/dns_records/${existing[0].id}`, { content: ip, proxied: false });
      else await api('POST', `/zones/${zone}/dns_records`, { type: 'A', name, content: ip, ttl: 300, proxied: false });
      return true;
    },
  };
}

// ---------------- certificate files ----------------

export function certPaths(domain) {
  return { cert: `certs/${domain}.crt.pem`, key: `certs/${domain}.key.pem`, account: 'certs/acme-account.pem' };
}

// Days until the certificate at path expires (-1 if missing or unreadable).
export function daysLeft(path) {
  try {
    const c = new X509Certificate(readFileSync(path));
    return (new Date(c.validTo).getTime() - Date.now()) / 86400000;
  } catch {
    return -1;
  }
}

function accountKey(path) {
  if (existsSync(path)) return createPrivateKey(readFileSync(path));
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  return privateKey;
}

// Gets a certificate for acme.domain and saves it. Returns the file paths.
export async function issueCertificate(acme, dns, log = () => {}) {
  const paths = certPaths(acme.domain);
  const client = new AcmeClient({
    directoryUrl: DIRECTORIES[acme.directory ?? 'production'] ?? acme.directory,
    accountKey: accountKey(paths.account),
    log,
  });
  const { certPem, keyPem } = await client.obtain(acme.domain, dns);
  mkdirSync(dirname(paths.cert), { recursive: true });
  writeFileSync(paths.key, keyPem);
  writeFileSync(paths.cert, certPem);
  return paths;
}

// This PC's IPv4 address inside the lab network (the first of allowedNetworks).
export function labAddress(allowedNetworks) {
  const inLab = makeNetworkCheck(allowedNetworks.slice(0, 1));
  for (const list of Object.values(networkInterfaces())) {
    for (const a of list ?? []) if (a.family === 'IPv4' && !a.internal && inLab(a.address)) return a.address;
  }
  return null;
}

// Runs inside the server: keeps the domain pointed at this PC and renews the certificate before it expires.
// Only with Cloudflare; a hand-managed DNS needs the setup script to be run again (it warns in the log).
export function startAutoRenew({ web, server, log }) {
  const acme = web.acme;
  const paths = certPaths(acme.domain);
  const dns = acme.cloudflareToken ? cloudflareDns(acme.cloudflareToken) : null;
  let running = false;

  async function check() {
    if (running) return;
    running = true;
    try {
      if (dns && acme.updateARecord !== false) {
        const ip = labAddress(web.allowedNetworks);
        if (ip && (await dns.setA(acme.domain, ip))) log.info(`web: ${acme.domain} now points to ${ip}`);
      }
      const left = daysLeft(paths.cert);
      if (left > 30) return;
      if (!dns) {
        const when = left <= 0 ? 'is missing or expired' : `expires in ${Math.floor(left)} days`;
        log.warn(`web: the certificate for ${acme.domain} ${when}. Run setup again to renew it.`);
        return;
      }
      log.info(`web: renewing the certificate for ${acme.domain}...`);
      await issueCertificate(acme, dns, (m) => log.info(`web: ${m}`));
      server.setSecureContext({ cert: readFileSync(paths.cert), key: readFileSync(paths.key) });
      log.info(`web: new certificate for ${acme.domain} is in use`);
    } catch (err) {
      log.warn(`web: certificate/DNS update failed, will retry: ${err.message}`);
    } finally {
      running = false;
    }
  }

  check();
  const timer = setInterval(check, 12 * 60 * 60 * 1000);
  timer.unref();
  return () => clearInterval(timer);
}

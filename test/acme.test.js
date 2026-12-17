// The Let's Encrypt client against a small fake ACME server that checks what the real one checks:
// signatures, single-use nonces, account key id, and the DNS challenge value.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash, createPublicKey, generateKeyPairSync, verify as cryptoVerify, randomBytes } from 'node:crypto';
import { AcmeClient, makeCsr, jwkThumbprint } from '../src/web/acme.js';

const b64u = (b) => Buffer.from(b).toString('base64url');

function fakeAcme() {
  const nonces = new Set();
  const newNonce = () => {
    const n = b64u(randomBytes(12));
    nonces.add(n);
    return n;
  };
  const state = { accountJwk: null, token: b64u(randomBytes(16)), txt: null, answered: false, csr: null, errors: [] };
  let base;
  const server = http.createServer(async (req, res) => {
    const reply = (status, body, headers = {}) => {
      res.writeHead(status, { 'Replay-Nonce': newNonce(), 'Content-Type': typeof body === 'string' ? 'application/pem-certificate-chain' : 'application/json', ...headers });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    if (req.url === '/dir') return reply(200, { newNonce: `${base}/nonce`, newAccount: `${base}/acct`, newOrder: `${base}/order` });
    if (req.url === '/nonce') return reply(200, {});
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const jws = JSON.parse(Buffer.concat(chunks));
    const head = JSON.parse(Buffer.from(jws.protected, 'base64url'));
    const fail = (why) => {
      state.errors.push(why);
      reply(400, { type: 'urn:ietf:params:acme:error:malformed', detail: why });
    };
    if (!nonces.delete(head.nonce)) return fail('bad nonce');
    if (head.url !== base + req.url) return fail('url mismatch');
    const jwk = req.url === '/acct' ? head.jwk : state.accountJwk;
    if (req.url !== '/acct' && head.kid !== `${base}/acct/1`) return fail('kid missing');
    const ok = cryptoVerify('sha256', Buffer.from(`${jws.protected}.${jws.payload}`), { key: createPublicKey({ key: jwk, format: 'jwk' }), dsaEncoding: 'ieee-p1363' }, Buffer.from(jws.signature, 'base64url'));
    if (!ok) return fail('bad signature');
    const payload = jws.payload ? JSON.parse(Buffer.from(jws.payload, 'base64url')) : null;

    const order = () => ({
      status: state.csr ? 'valid' : state.answered ? 'ready' : 'pending',
      authorizations: [`${base}/authz`],
      finalize: `${base}/finalize`,
      ...(state.csr && { certificate: `${base}/cert` }),
    });
    switch (req.url) {
      case '/acct':
        if (!payload.termsOfServiceAgreed) return fail('terms');
        state.accountJwk = head.jwk;
        return reply(201, { status: 'valid' }, { Location: `${base}/acct/1` });
      case '/order':
        return reply(201, order(), { Location: `${base}/order/1` });
      case '/order/1':
        return reply(200, order());
      case '/authz': {
        const expected = b64u(createHash('sha256').update(`${state.token}.${jwkThumbprint(createPublicKey({ key: state.accountJwk, format: 'jwk' }))}`).digest());
        const status = !state.answered ? 'pending' : state.txt === expected ? 'valid' : 'invalid';
        return reply(200, { status, identifier: { type: 'dns', value: 'attendance.example.com' }, challenges: [{ type: 'dns-01', url: `${base}/chall`, token: state.token }] });
      }
      case '/chall':
        state.answered = true;
        return reply(200, { status: 'processing' });
      case '/finalize':
        state.csr = Buffer.from(payload.csr, 'base64url');
        return reply(200, order());
      case '/cert':
        return reply(200, '-----BEGIN CERTIFICATE-----\nZmFrZQ==\n-----END CERTIFICATE-----\n');
      default:
        return fail('unknown url');
    }
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${server.address().port}`;
    r({ server, state, directoryUrl: `${base}/dir` });
  }));
}

test("gets a certificate through the DNS challenge, like Let's Encrypt", async () => {
  const { server, state, directoryUrl } = await fakeAcme();
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const client = new AcmeClient({ directoryUrl, accountKey: privateKey });
  client.poll = ((orig) => function (url, done, what) { return orig.call(this, url, done, what, 20000); })(client.poll);
  const records = [];
  const dns = {
    setTxt: async (name, value) => { records.push(name); state.txt = value; return name; },
    removeTxt: async () => { state.txt = null; },
    waitForTxt: async () => {},
  };
  let result;
  try {
    result = await client.obtain('attendance.example.com', dns);
  } finally {
    server.closeAllConnections();
    server.close();
  }
  const { certPem, keyPem } = result;
  assert.deepEqual(state.errors, []);
  assert.deepEqual(records, ['_acme-challenge.attendance.example.com']);
  assert.match(certPem, /BEGIN CERTIFICATE/);
  assert.match(keyPem, /BEGIN PRIVATE KEY/);
  assert.equal(state.csr[0], 0x30, 'CSR is DER');
  assert.ok(state.csr.includes(Buffer.from('attendance.example.com')));
});

test('certificate request is well-formed DER', () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const csr = makeCsr(['a.example.com'], privateKey);
  // outer SEQUENCE length covers the whole buffer
  const len = csr[1] & 0x80 ? csr.readUIntBE(2, csr[1] & 0x7f) + 2 + (csr[1] & 0x7f) : csr[1] + 2;
  assert.equal(len, csr.length);
});

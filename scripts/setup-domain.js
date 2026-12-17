// Used by setup.ps1 -Domain: points the domain at this PC and gets a Let's Encrypt certificate.
//   node scripts/setup-domain.js <domain> <ip>
// LAB_CF_TOKEN set = Cloudflare does everything; empty = the DNS records are added by hand (it shows them and waits).
import { createInterface } from 'node:readline/promises';
import { lookup, Resolver } from 'node:dns/promises';
import { readFileSync } from 'node:fs';
import { cloudflareDns, issueCertificate, certPaths, daysLeft } from '../src/web/acme.js';

const [domain, ip] = process.argv.slice(2);
let saved = {};
try {
  saved = JSON.parse(readFileSync('config.json', 'utf8').replace(/^﻿/, '')).web?.acme ?? {};
} catch { /* no config yet */ }
const token = process.env.LAB_CF_TOKEN || (saved.domain === domain ? saved.cloudflareToken : '') || '';
const say = (m) => console.log(`   ${m}`);
const ask = async (q) => {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const a = await rl.question(q);
  rl.close();
  return a;
};

try {
  const dns = token ? cloudflareDns(token) : null;

  // 1. The domain must point at this PC.
  if (dns) {
    say((await dns.setA(domain, ip)) ? `Cloudflare: ${domain} -> ${ip}` : `Cloudflare: ${domain} already points to ${ip}`);
  } else {
    const pub = new Resolver();
    pub.setServers(['1.1.1.1', '8.8.8.8']);
    const current = await pub.resolve4(domain).catch(() => []);
    if (!current.includes(ip)) {
      say(`Add this record at your domain's DNS provider:`);
      say(`   type A    name ${domain}    value ${ip}`);
      await ask('   Press Enter when it is saved... ');
    }
  }

  // 2. Certificate (skipped while the current one has more than 30 days left).
  const paths = certPaths(domain);
  const left = daysLeft(paths.cert);
  if (left > 30) {
    say(`Certificate is valid for ${Math.floor(left)} more days.`);
  } else {
    say("Requesting a certificate from Let's Encrypt (1-3 minutes)...");
    const manual = {
      async setTxt(name, value) {
        say('Add this record at your domain\'s DNS provider:');
        say(`   type TXT    name ${name}    value ${value}`);
        await ask('   Press Enter when it is saved (it is checked automatically)... ');
        return { name };
      },
      async removeTxt() {
        say('You can delete that TXT record now.');
      },
    };
    await issueCertificate({ domain }, dns ?? manual, (m) => say(m));
    say(`Certificate saved, valid for ${Math.floor(daysLeft(paths.cert))} days.`);
  }

  // 3. Can this network find the name? Some routers block public names that point to local addresses.
  const local = await lookup(domain, { family: 4 }).catch(() => null);
  if (!local || local.address !== ip) {
    console.log('');
    say(`WARNING: on this network ${domain} ${local ? `points to ${local.address}` : 'is not found'}, not ${ip}.`);
    say('If it stays like this after a few minutes, the router probably blocks names that point to local');
    say('addresses ("DNS rebinding protection"). Allow the domain there, or add a local DNS entry for it.');
  }
} catch (err) {
  console.error(`   ${err.message}`);
  process.exit(1);
}

// Saves employees from a JSON file: [{ "enrollNo": "101", "name": "..." }, ...]
// Used by import-mdb.ps1. Adds new employees, updates names, never deletes.
import { readFileSync } from 'node:fs';
import { loadConfig } from '../src/config.js';
import { Store } from '../src/store.js';

const file = process.argv[2];
if (!file) {
  console.error('usage: node scripts/import-employees.js employees.json');
  process.exit(1);
}
const rows = JSON.parse(readFileSync(file, 'utf8').replace(/^﻿/, ''));
const { config } = loadConfig('config.json');
const store = new Store(config.database);

let added = 0, renamed = 0, unchanged = 0;
const skipped = [];
const seen = new Set();
for (const r of rows) {
  const no = String(r.enrollNo ?? '').trim();
  const name = String(r.name ?? '').trim();
  if (!/^\d{1,24}$/.test(no)) {
    skipped.push(`"${no}" (not a number)`);
    continue;
  }
  if (seen.has(no)) {
    skipped.push(`${no} (appears twice)`);
    continue;
  }
  seen.add(no);
  const before = store.employee(no);
  // An empty name in the database does not wipe a name already set here.
  store.ensureEmployee(no, name || undefined);
  if (!before) added++;
  else if (name && before.name !== name) renamed++;
  else unchanged++;
}
store.close();
console.log(`Employees: ${added} added, ${renamed} name updated, ${unchanged} unchanged${skipped.length ? `, ${skipped.length} skipped: ${skipped.join(', ')}` : ''}.`);

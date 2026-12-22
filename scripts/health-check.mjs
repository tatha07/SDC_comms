#!/usr/bin/env node
// Post-deployment health check support (no invented deployment target — this
// polls whatever URL the operator hands it and verifies the /api/health shape).
//
//   node scripts/health-check.mjs https://sdc-workspace.example.com
//   BASE_URL=https://sdc-workspace.example.com node scripts/health-check.mjs
//
// Polls <base>/api/health until it returns { ok: true } (retries: 10, 2s apart),
// then exits 0. Any other outcome exits non-zero, so it can gate a release.
const base = process.argv[2] ?? process.env.BASE_URL;
if (!base) {
  console.error('usage: node scripts/health-check.mjs <base-url>   (or set BASE_URL)');
  process.exit(2);
}
const url = new URL(base).origin + '/api/health'; // base origin + health path

const ATTEMPTS = Number(process.env.HEALTHCHECK_ATTEMPTS ?? 10);
const INTERVAL_MS = Number(process.env.HEALTHCHECK_INTERVAL_MS ?? 2000);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let last = '';
for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
  try {
    const res = await fetch(url, { headers: { accept: 'application/json' } });
    const body = await res.json().catch(() => null);
    if (res.ok && body && body.ok === true) {
      console.log(`HEALTHY  ${url}  ->  ${JSON.stringify(body)}  (attempt ${attempt})`);
      process.exit(0);
    }
    last = `HTTP ${res.status} ${JSON.stringify(body)}`;
  } catch (e) {
    last = e.message;
  }
  if (attempt < ATTEMPTS) await sleep(INTERVAL_MS);
}
console.error(`UNHEALTHY  ${url}  after ${ATTEMPTS} attempts: ${last}`);
process.exit(1);

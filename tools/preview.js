#!/usr/bin/env node
/*
 * Preview what the ServiceNow patterns will discover, without ServiceNow.
 *
 *   VSP360_URL=https://vsp360.example.com VSP360_CLIENT_ID=... VSP360_CLIENT_SECRET=... \
 *     node tools/preview.js [--no-volumes] [--insecure] [--json]
 *
 * Uses the same VSP360Discovery script include that runs on the MID Server.
 * SPDX-License-Identifier: MIT
 */
'use strict';
const { execFileSync } = require('node:child_process');
const D = require('../servicenow/mid_server/script_includes/VSP360Discovery.js');

const args = process.argv.slice(2);
const url = process.env.VSP360_URL;
const clientId = process.env.VSP360_CLIENT_ID;
const clientSecret = process.env.VSP360_CLIENT_SECRET;
if (!url || !clientId || !clientSecret) {
  console.error('Set VSP360_URL, VSP360_CLIENT_ID and VSP360_CLIENT_SECRET.');
  process.exit(2);
}

// Synchronous HTTP (the library is synchronous, like the MID Server's HTTPRequest):
// each request runs in a short child Node process using fetch.
const child = `
const req = JSON.parse(process.argv[1]);
if (process.argv[2] === '1') process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
fetch(req.url, { method: req.method, headers: req.headers, body: req.body, redirect: 'manual' })
  .then(async (r) => {
    const headers = {}; r.headers.forEach((v, k) => { headers[k] = v; });
    process.stdout.write(JSON.stringify({ status: r.status, headers, body: await r.text() }));
  })
  .catch((e) => { process.stderr.write(String(e && e.cause ? e.cause.message || e.cause : e)); process.exit(1); });
`;
const insecure = args.includes('--insecure') ? '1' : '0';
const http = {
  request(req) {
    const out = execFileSync(process.execPath, ['-e', child, JSON.stringify(req), insecure], { maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    return JSON.parse(out.toString('utf8'));
  }
};

const res = D.discover({ url, clientId, clientSecret, http, log: (m) => console.error(m) }, { includeVolumes: !args.includes('--no-volumes') });
if (args.includes('--json')) {
  console.log(JSON.stringify(res, null, 2));
} else {
  for (const a of res.arrays) {
    const x = a.array;
    console.log(`${x.name}  S/N ${x.serial_number}  ${x.model_id}  firmware ${x.firmware_version}  ${x.physical_capacity} GiB usable`);
    console.log(`  ${a.pools.length} pools, ${a.ports.length} FC ports, ${a.volumes.length} volumes`);
  }
  for (const e of res.errors) console.error('error: ' + e);
}

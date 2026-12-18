'use strict';
const test = require('node:test');
const assert = require('node:assert');
const D = require('../servicenow/mid_server/script_includes/VSP360Discovery.js');
const { makeFake } = require('./fakeVsp360');

const cfg = (fake) => ({ url: 'https://vsp360.example.com/', clientId: 'id', clientSecret: 'secret', http: fake.http });

test('rejects missing inputs', () => {
  assert.throws(() => new D.Client({ clientId: 'a', clientSecret: 'b', http: {} }), /URL/);
  assert.throws(() => new D.Client({ url: 'https://x', http: {} }), /client ID/);
});

test('token request uses client credentials grant', () => {
  const fake = makeFake();
  new D.Client(cfg(fake)).fetchToken();
  const req = fake.calls[0];
  assert.equal(req.method, 'POST');
  assert.equal(req.url, 'https://vsp360.example.com/api/v1/vsp360/auth/token');
  assert.match(req.body, /grant_type=client_credentials/);
});

test('bad secret gives a clear error', () => {
  const fake = makeFake();
  assert.throws(() => new D.Client({ ...cfg(fake), clientSecret: 'nope' }).fetchToken(), /token request failed \(HTTP 401: .*invalid_client/);
});

test('lists only block arrays, skipping SDS, hosts and switches', () => {
  const res = D.listArrays(new D.Client(cfg(makeFake())));
  assert.deepEqual(res.items.map((a) => a.serial_number), ['70249', '715022']);
  const a = res.items[0];
  assert.equal(a.name, 'DC1-B85-A');
  assert.equal(a.manufacturer, 'Hitachi Vantara');
  assert.equal(a.model_id, 'VSP One B85');
  assert.equal(a.firmware_version, 'A0-05-43-00/00');
  assert.equal(a.ip_address, '10.0.0.10');
  assert.equal(a.correlation_id, 'vsp360:dev-a');
  assert.equal(a.comments, 'https://vsp360.example.com');
  assert.equal(a.physical_capacity, '42348'); // GiB
  assert.equal(res.items[1].ip_address, '10.0.1.21'); // falls back to GUM IP
});

test('maps pools, FC ports and volumes with join keys', () => {
  const c = new D.Client(cfg(makeFake()));
  const pools = D.listPoolRows(c, '70249');
  assert.equal(pools[0].object_id, '70249:pool:0');
  assert.equal(pools[0].free_space_bytes, String(42471700561920 - 3064492720128));
  const ports = D.listPortRows(c, '70249');
  assert.equal(ports.length, 1, 'iSCSI port without WWPN is skipped');
  assert.equal(ports[0].wwpn, '50:06:0E:80:34:12:69:01');
  const vols = D.listVolumeRows(c, '70249');
  assert.equal(vols[0].volume_id, '00:00:01');
  assert.equal(vols[0].object_id, '70249:ldev:00:00:01');
  assert.equal(vols[0].pool_id, pools[0].object_id);
  assert.equal(vols[0].provisioning_type, 'thin');
});

test('follows Link rel=next across pages', () => {
  const fake = makeFake({ volumes: 250 });
  const vols = D.listVolumeRows(new D.Client(cfg(fake)), '70249');
  assert.equal(vols.length, 250);
  assert.equal(vols[249].volume_id, '00:00:FA');
});

test('pages by offset when the HTTP layer exposes no headers (MID Server)', () => {
  const fake = makeFake({ volumes: 205, noHeaders: true });
  const c = new D.Client(cfg(fake));
  assert.equal(D.listVolumeRows(c, '70249').length, 205);
  assert.deepEqual(D.listArrays(c).items.map((a) => a.serial_number), ['70249', '715022']);
});

test('refreshes the token once after a 401', () => {
  const fake = makeFake({ expireFirstToken: true });
  const res = D.listArrays(new D.Client(cfg(fake)));
  assert.equal(res.items.length, 2);
});

test('discover() returns every array with its children', () => {
  const res = D.discover(cfg(makeFake()));
  assert.equal(res.arrays.length, 2);
  assert.equal(res.arrays[0].pools.length, 1);
  assert.equal(res.arrays[0].volumes.length, 3);
  assert.deepEqual(res.errors, []);
});

test('ldev ids are CU:LDEV hex', () => {
  assert.equal(D._internal.ldevDisplayId(0x1a2b3), '01:A2:B3');
});

test('base64 matches Node', () => {
  for (const t of ['', 'a', 'ab', 'abc', 'client-id:s3cr3t/+=', 'ünïcode']) {
    assert.equal(D._internal.base64(t), Buffer.from(t, 'utf8').toString('base64'));
  }
});

test('falls back to client_secret_basic when the form body is refused', () => {
  const fake = makeFake({ basicOnly: true });
  const c = new D.Client(cfg(fake));
  assert.equal(c.fetchToken(), 'tok1');
  assert.equal(fake.calls.length, 2);
  assert.match(fake.calls[1].headers.Authorization, /^Basic /);
});

test('reads collections wrapped in an object, as some VSP 360 releases return', () => {
  for (const wrapKey of ['data', 'items', 'storagePools']) {
    for (const noHeaders of [false, true]) {
      const res = D.discover(cfg(makeFake({ wrapKey, noHeaders, volumes: 150 })));
      assert.equal(res.arrays[0].pools.length, 1, wrapKey);
      assert.equal(res.arrays[0].pools[0].object_id.endsWith(':pool:undefined'), false);
      assert.equal(res.arrays[0].volumes.length, 150, wrapKey);
    }
  }
});

test('asList never turns a non-list response into a row', () => {
  assert.deepEqual(D._internal.asList({ message: 'forbidden' }), []);
  assert.deepEqual(D._internal.asList(null), []);
  assert.deepEqual(D._internal.asList({ x: 1, rows: [1, 2] }), [1, 2]);
});

test('stops paging when VSP 360 ignores offset and repeats the list', () => {
  for (const volumes of [3, 100, 250]) {
    const fake = makeFake({ wrapKey: 'data', noHeaders: true, ignoreOffset: true, volumes });
    const res = D.discover(cfg(fake));
    assert.equal(res.arrays[0].volumes.length, volumes);
    assert.ok(fake.calls.length < 40, 'calls ' + fake.calls.length);
  }
});

test('pages with nextToken like VSP 360 1.4 ({resources, total, nextToken})', () => {
  for (const volumes of [3, 100, 250]) {
    const res = D.discover(cfg(makeFake({ tokenPaging: true, volumes })));
    assert.equal(res.arrays[0].volumes.length, volumes);
    assert.equal(new Set(res.arrays[0].volumes.map(v => v.object_id)).size, volumes);
    assert.equal(res.arrays[0].pools[0].object_id.endsWith(':pool:undefined'), false);
  }
});

test('fills the extra CMDB attributes on every class', () => {
  const a = D.discover(cfg(makeFake({ volumes: 5 }))).arrays[0];
  assert.equal(a.array.vendor, 'Hitachi Vantara');
  assert.equal(a.array.operational_status, '1');
  assert.equal(a.pools[0].num_vols, '5');
  assert.match(a.pools[0].short_description, /on Hitachi array S\/N 70249/);
  assert.equal(a.volumes[0].state, 'in_use');
  assert.match(a.volumes[0].label, /^VOL_\d+$/);
  assert.match(a.volumes[0].correlation_id, /^vsp360:70249:ldev:/);
  assert.equal(a.ports[0].vendor, 'Hitachi Vantara');
});

test('reads volume NAA IDs from VSP 360 Analytics into serial_number', () => {
  const v = D.discover(cfg(makeFake({ volumes: 4 }))).arrays[0].volumes;
  const byId = Object.fromEntries(v.map(x => [x.volume_id, x.serial_number]));
  assert.equal(byId['00:00:01'], '60060e80341269000091126900000001');
  assert.equal(byId['00:00:03'], '60060e80341269000091126900000003');
  assert.equal(byId['00:00:02'], '');
});

test('volumes still load when the Analytics API is refused', () => {
  const v = D.discover(cfg(makeFake({ volumes: 3, analyticsStatus: 403 }))).arrays[0].volumes;
  assert.equal(v.length, 3);
  assert.ok(v.every(x => x.serial_number === ''));
});

test('parses Analytics disk signatures and LDEV names', () => {
  const I = D._internal;
  assert.equal(I.naaFromSignature('disk#vc_host-92021^naa.60060E80289E1D0050809E1D000000E5'), '60060e80289e1d0050809e1d000000e5');
  assert.equal(I.naaFromSignature('disk#vc_host-1^mpx.vmhba32:C0:T0:L0'), '');
  assert.equal(I.ldevFromAnalytics({ signature: 'raidLdev#840477-00^00^E5' }), '00:00:E5');
  assert.equal(I.ldevFromAnalytics({ name: { data: '840477-00:01:7f' } }), '00:01:7F');
  assert.equal(I.analyticsTime(Date.UTC(2026, 11, 18, 3, 4, 5)), '20261218_030405');
});

'use strict';
// In-memory stand-in for the VSP 360 REST API, shaped like real responses.
function page(items, url, limit, offset) {
  const slice = items.slice(offset, offset + limit);
  const headers = {};
  if (offset + limit < items.length) {
    const u = new URL(url);
    u.searchParams.set('offset', String(offset + limit));
    headers.link = `<${u.toString()}>; rel="next"`;
  } else {
    headers.link = `<${url}>; rel="first"`;
  }
  return { slice, headers };
}

function makeFake(opts = {}) {
  const calls = [];
  const devices = [
    { vsp360DeviceId: 'sds-1', deviceType: 'sds', serialNumber: '013242', model: 'VSSBB1', enrollmentStatus: 'SUCCESS' },
    { vsp360DeviceId: 'host-1', deviceType: 'host', model: 'Linux Host', enrollmentStatus: 'SUCCESS' },
    { vsp360DeviceId: 'dev-a', deviceType: 'block', serialNumber: '70249', deviceName: 'DC1-B85-A', model: 'VSP One B85', host: '10.0.0.10', connectivityStatus: 'CONNECTED', enrollmentStatus: 'SUCCESS' },
    { vsp360DeviceId: 'dev-b', deviceType: 'block', serialNumber: '715022', deviceName: 'DC2-E1090', model: 'VSP E1090', host: '10.0.1.21', connectivityStatus: 'CONNECTED', enrollmentStatus: 'SUCCESS' }
  ];
  const systems = {
    '70249': { storageSystemId: '70249', storageSystemName: 'DC1-B85-A', model: 'VSP One B85', serviceIpAddress: '10.0.0.10', firmwareVersion: 'A0-05-43-00/00', totalUsableCapacity: 45470818762752, usedCapacity: 3064492720128, availableCapacity: 39407207841792, subscribedCapacity: 276665462685696, sds: false, deviceNumber: '70249' },
    '715022': { storageSystemId: '715022', storageSystemName: 'DC2-E1090', model: 'VSP E1090', gum1IpAddress: '10.0.1.21', firmwareVersion: '93-07-23-80/00', totalUsableCapacity: 90842853277696, usedCapacity: 36861640704, availableCapacity: 90700026740736, subscribedCapacity: 102429295116288, sds: false, deviceNumber: '715022' }
  };
  const pools = { '70249': [{ storagePoolId: 0, storageSystemId: '70249', label: 'DC1-Main-Pool', capacityInBytes: 42471700561920, usedCapacityInBytes: 3064492720128 }], '715022': [] };
  const ports = {
    '70249': [
      { storagePortId: 'CL1-B', wwn: '50060E8034126901', attributes: ['TARGET_PORT'], speed: 'AUTO', portMode: 'SCSI' },
      { storagePortId: 'CL3-A', wwn: null, attributes: ['TARGET_PORT'], speed: '25G', portMode: 'ISCSI' }
    ],
    '715022': []
  };
  const volumes = { '70249': [], '715022': [] };
  const nVols = opts.volumes || 3;
  for (let i = 1; i <= nVols; i++) {
    volumes['70249'].push({ volumeId: i, storageSystemId: '70249', poolId: '0', label: 'VOL_' + i, size: 107374182400, usedCapacity: 44040192, availableCapacity: 107330142208, attributes: ['THIN', 'DRS'], status: 'NORMAL', provisioningStatus: 'ATTACHED', luns: [i] });
  }
  let tokenN = 0;
  const http = {
    request(req) {
      calls.push(req);
      const u = new URL(req.url);
      if (u.pathname === '/api/v1/vsp360/auth/token') {
        const body = new URLSearchParams(req.body);
        if (opts.basicOnly) {
          const ok = req.headers.Authorization === 'Basic ' + Buffer.from('id:secret').toString('base64');
          if (!ok) return { status: 401, headers: {}, body: '{"error":"invalid_client"}' };
          tokenN++;
          return { status: 200, headers: {}, body: JSON.stringify({ access_token: 'tok' + tokenN, expires_in: 300 }) };
        }
        if (body.get('client_id') !== 'id' || body.get('client_secret') !== 'secret' || body.get('grant_type') !== 'client_credentials') {
          return { status: 401, headers: {}, body: '{"error":"invalid_client"}' };
        }
        tokenN++;
        return { status: 200, headers: {}, body: JSON.stringify({ access_token: 'tok' + tokenN, expires_in: 300 }) };
      }
      if (!/^Bearer tok\d+$/.test(req.headers.Authorization || '')) { return { status: 401, headers: {}, body: '' }; }
      if (opts.expireFirstToken && req.headers.Authorization === 'Bearer tok1') { return { status: 401, headers: {}, body: '' }; }
      const limit = Number(u.searchParams.get('limit') || 50), offset = Number(u.searchParams.get('offset') || 0);
      if (u.pathname === '/api/v1/analytics/dbapi.do') {
        if (opts.analyticsStatus) return { status: opts.analyticsStatus, headers: {}, body: '' };
        const q = JSON.parse(req.body);
        const m2 = /^raidLdev\[=name rx (\d+)-\.\*\]\/&disk$/.exec(q.query);
        if (!m2 || !/^\d{8}_\d{6}$/.test(q.startTime) || !/^\d{8}_\d{6}$/.test(q.endTime)) return { status: 400, headers: {}, body: '' };
        const result = (volumes[m2[1]] || []).filter(v => v.volumeId % 2 === 1).map(v => {
          const h = ('000000' + v.volumeId.toString(16).toUpperCase()).slice(-6);
          const ldev = h.slice(0, 2) + '^' + h.slice(2, 4) + '^' + h.slice(4);
          return { signature: 'raidLdev#' + m2[1] + '-' + ldev, name: { type: 'scalar', name: 'Name', unit: '', data: m2[1] + '-' + ldev.replace(/\^/g, ':') },
            related: [{ signature: 'disk#vsp360_vc_host-1^naa.60060e80341269000091126900' + h.toLowerCase() }] };
        });
        return { status: 200, headers: {}, body: JSON.stringify({ status: { completed: true, hasErrors: false }, result }) };
      }
      let m;
      if (u.pathname === '/api/v1/vsp360/devices/inventory') {
        const p = page(devices, req.url, limit, offset);
        return { status: 200, headers: opts.noHeaders ? {} : p.headers, body: JSON.stringify({ devices: p.slice }) };
      }
      if ((m = /^\/api\/v1\/fleet\/storage-systems\/([^/]+)$/.exec(u.pathname))) {
        return systems[m[1]] ? { status: 200, headers: {}, body: JSON.stringify(systems[m[1]]) } : { status: 404, headers: {}, body: '' };
      }
      if ((m = /^\/api\/v1\/fleet\/storage-systems\/([^/]+)\/(storage-pools|storage-ports|volumes)$/.exec(u.pathname))) {
        const src = { 'storage-pools': pools, 'storage-ports': ports, volumes: volumes }[m[2]][m[1]];
        if (opts.tokenPaging) {
          const start = Number(u.searchParams.get('nextToken') || 0);
          const slice = src.slice(start, start + limit);
          const nt = start + limit < src.length ? String(start + limit) : 'null';
          return { status: 200, headers: {}, body: JSON.stringify({ resources: slice, total: String(src.length), nextToken: nt }) };
        }
        const p = opts.ignoreOffset ? { slice: src, headers: {} } : page(src, req.url, limit, offset);
        return { status: 200, headers: opts.noHeaders ? {} : p.headers, body: JSON.stringify(opts.wrapKey ? { [opts.wrapKey]: p.slice, totalCount: src.length } : p.slice) };
      }
      return { status: 404, headers: {}, body: '' };
    }
  };
  return { http, calls };
}
module.exports = { makeFake };

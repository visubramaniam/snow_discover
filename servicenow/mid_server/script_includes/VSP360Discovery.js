/*
 * VSP360Discovery - MID Server Script Include
 *
 * Reads the block storage arrays registered in Hitachi VSP 360, with their
 * pools, Fibre Channel ports and volumes, and maps them to rows whose keys are
 * ServiceNow CMDB column names. The "Hitachi VSP 360" discovery patterns call it
 * (through HitachiVSP360Api) and parse the rows into CMDB tables.
 *
 * Inputs are only the VSP 360 URL, an OAuth2 client ID and a client secret
 * (a VSP 360 service account with view access to block devices).
 *
 * Written in ES5 so it runs in the MID Server's Rhino engine. The HTTP layer is
 * injected (see HitachiVSP360Api for the MID Server one), so the same file runs
 * under Node.js for the tests and for tools/preview.js.
 *
 * SPDX-License-Identifier: MIT
 */
var VSP360Discovery = (function () {
    'use strict';

    var PAGE_SIZE = 100;
    var MANUFACTURER = 'Hitachi Vantara';

    function trimSlash(url) {
        return String(url).replace(/\/+$/, '');
    }

    function formEncode(obj) {
        var parts = [], k;
        for (k in obj) {
            if (obj.hasOwnProperty(k) && obj[k] !== undefined && obj[k] !== null && obj[k] !== '') {
                parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(obj[k]));
            }
        }
        return parts.join('&');
    }

    /* Returns the URL of rel="next" in an RFC 8288 Link header, or null. */
    function nextLink(linkHeader) {
        if (!linkHeader) { return null; }
        var parts = String(linkHeader).split(','), i, m;
        for (i = 0; i < parts.length; i++) {
            m = /<([^>]+)>\s*;\s*rel="?next"?/.exec(parts[i]);
            if (m) { return m[1]; }
        }
        return null;
    }

    function header(headers, name) {
        if (!headers) { return null; }
        var want = name.toLowerCase(), k;
        for (k in headers) {
            if (headers.hasOwnProperty(k) && String(k).toLowerCase() === want) { return headers[k]; }
        }
        return null;
    }

    /* LDEV IDs are shown as CU:LDEV, for example 1 -> 00:00:01. */
    function ldevDisplayId(id) {
        var hex = ('000000' + Number(id).toString(16).toUpperCase()).slice(-6);
        return hex.slice(0, 2) + ':' + hex.slice(2, 4) + ':' + hex.slice(4, 6);
    }

    function str(v) {
        return (v === null || v === undefined) ? '' : String(v);
    }

    /* ------------------------------------------------------------------ */
    /* VSP 360 REST client                                                 */
    /* ------------------------------------------------------------------ */

    /**
     * @param {object} cfg  { url, clientId, clientSecret, http, log, scope }
     *   http.request({method, url, headers, body}) -> {status, headers, body}
     */
    function Client(cfg) {
        if (!cfg || !cfg.url) { throw new Error('VSP 360 URL is required'); }
        if (!cfg.clientId || !cfg.clientSecret) { throw new Error('VSP 360 client ID and client secret are required'); }
        if (!cfg.http) { throw new Error('An HTTP adapter is required'); }
        this.baseUrl = trimSlash(cfg.url);
        this.clientId = cfg.clientId;
        this.clientSecret = cfg.clientSecret;
        this.scope = cfg.scope;
        this.http = cfg.http;
        this.log = cfg.log || function () {};
        this.token = null;
        this.tokenExpiresAt = 0;
        this.now = cfg.now || function () { return new Date().getTime(); };
    }

    /* RFC 4648 base64 of an ASCII/UTF-8 string (Rhino has no btoa). */
    function base64(text) {
        var chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
        var bytes = [], i, c, out = '';
        text = unescape(encodeURIComponent(String(text)));
        for (i = 0; i < text.length; i++) { bytes.push(text.charCodeAt(i) & 0xff); }
        for (i = 0; i < bytes.length; i += 3) {
            c = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
            out += chars.charAt((c >> 18) & 63) + chars.charAt((c >> 12) & 63) +
                (i + 1 < bytes.length ? chars.charAt((c >> 6) & 63) : '=') +
                (i + 2 < bytes.length ? chars.charAt(c & 63) : '=');
        }
        return out;
    }

    /* Client credentials grant. The secret goes in the form body
     * (client_secret_post); if VSP 360 refuses that, it is retried once in an
     * HTTP Basic header (client_secret_basic). */
    Client.prototype.fetchToken = function () {
        var url = this.baseUrl + '/api/v1/vsp360/auth/token';
        var res = this.http.request({
            method: 'POST',
            url: url,
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/json' },
            body: formEncode({
                grant_type: 'client_credentials',
                client_id: this.clientId,
                client_secret: this.clientSecret,
                scope: this.scope
            })
        });
        if (res.status === 400 || res.status === 401) {
            var first = res;
            res = this.http.request({
                method: 'POST',
                url: url,
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                    'Accept': 'application/json',
                    'Authorization': 'Basic ' + base64(encodeURIComponent(this.clientId) + ':' + encodeURIComponent(this.clientSecret))
                },
                body: formEncode({ grant_type: 'client_credentials', client_id: this.clientId, scope: this.scope })
            });
            if (res.status < 200 || res.status >= 300) { res = first; }
        }
        if (res.status < 200 || res.status >= 300) {
            var detail = String(res.body || '').replace(/\s+/g, ' ').slice(0, 200);
            throw new Error('VSP 360 token request failed (HTTP ' + res.status + (detail ? ': ' + detail : '') +
                '). Check the client ID and secret.');
        }
        var data = JSON.parse(res.body);
        if (!data.access_token) { throw new Error('VSP 360 token response had no access_token'); }
        var ttl = Number(data.expires_in || 300);
        this.token = data.access_token;
        this.tokenExpiresAt = this.now() + Math.max(ttl - 60, ttl / 2) * 1000;
        return this.token;
    };

    Client.prototype.getToken = function (force) {
        if (force || !this.token || this.now() >= this.tokenExpiresAt) { this.fetchToken(); }
        return this.token;
    };

    /* GET a path or absolute URL; retries once with a fresh token on 401. */
    Client.prototype.get = function (pathOrUrl) {
        var url = /^https?:\/\//i.test(pathOrUrl) ? pathOrUrl : this.baseUrl + pathOrUrl;
        var attempt, res;
        for (attempt = 0; attempt < 2; attempt++) {
            res = this.http.request({
                method: 'GET',
                url: url,
                headers: { 'Authorization': 'Bearer ' + this.getToken(attempt > 0), 'Accept': 'application/json' }
            });
            if (res.status !== 401) { break; }
        }
        if (res.status < 200 || res.status >= 300) {
            throw new Error('VSP 360 GET ' + url + ' failed (HTTP ' + res.status + ')');
        }
        return { headers: res.headers || {}, data: res.body ? JSON.parse(res.body) : null };
    };

    /* POST a JSON body to a path; retries once with a fresh token on 401. */
    Client.prototype.postJson = function (path, payload) {
        var url = /^https?:\/\//i.test(path) ? path : this.baseUrl + path;
        var attempt, res;
        for (attempt = 0; attempt < 2; attempt++) {
            res = this.http.request({
                method: 'POST',
                url: url,
                headers: {
                    'Authorization': 'Bearer ' + this.getToken(attempt > 0),
                    'Accept': 'application/json',
                    'Content-Type': 'application/json'
                },
                body: JSON.stringify(payload)
            });
            if (res.status !== 401) { break; }
        }
        if (res.status < 200 || res.status >= 300) {
            throw new Error('VSP 360 POST ' + url + ' failed (HTTP ' + res.status + ')');
        }
        return res.body ? JSON.parse(res.body) : null;
    };

    function pad2(n) { return (n < 10 ? '0' : '') + n; }
    function analyticsTime(ms) {
        var d = new Date(ms);
        return d.getUTCFullYear() + pad2(d.getUTCMonth() + 1) + pad2(d.getUTCDate()) + '_' +
            pad2(d.getUTCHours()) + pad2(d.getUTCMinutes()) + pad2(d.getUTCSeconds());
    }

    /* VSP 360 Analytics MQL query over the last `hours` hours (UTC). */
    Client.prototype.analyticsQuery = function (mql, hours) {
        var end = this.now(), start = end - (hours || 24) * 3600 * 1000;
        var data = this.postJson('/api/v1/analytics/dbapi.do?action=query&dataset=defaultDs&processSync=true', {
            query: mql,
            startTime: analyticsTime(start),
            endTime: analyticsTime(end),
            utcOffset: 'UTC+00:00'
        });
        if (data && data.status && data.status.hasErrors) {
            throw new Error('VSP 360 Analytics query reported errors' + (data.error ? ': ' + data.error : ''));
        }
        return (data && data.result) || [];
    };

    /**
     * Reads every page of a collection. pick(data) returns the page's items.
     * Follows the Link rel="next" header; if the adapter exposes no headers,
     * keeps paging by offset until a page comes back empty.
     */
    /* A page of a collection: either a bare array or an object that wraps the
     * array (VSP 360 1.4 returns {"resources": [...], "total": n, "nextToken": t}).
     * Anything else is treated as an empty page, never as a row. */
    var LIST_KEYS = ['resources', 'data', 'items', 'storagePools', 'storagePorts', 'volumes', 'devices', 'content', 'resources'];
    function asList(data) {
        var i, k;
        if (isArray(data)) { return data; }
        if (!data || typeof data !== 'object') { return []; }
        for (i = 0; i < LIST_KEYS.length; i++) {
            if (isArray(data[LIST_KEYS[i]])) { return data[LIST_KEYS[i]]; }
        }
        for (k in data) {
            if (Object.prototype.hasOwnProperty.call(data, k) && isArray(data[k])) { return data[k]; }
        }
        return [];
    }

    /* Total row count when the response wraps the list and states it. */
    function totalOf(data) {
        var keys = ['totalCount', 'total', 'count', 'totalItems'], i, n;
        if (!data || typeof data !== 'object' || isArray(data)) { return null; }
        for (i = 0; i < keys.length; i++) {
            n = Number(data[keys[i]]);
            if (data[keys[i]] !== undefined && !isNaN(n)) { return n; }
        }
        return null;
    }

    function hasTokenField(data) {
        return !!data && typeof data === 'object' && !isArray(data) && data.hasOwnProperty('nextToken');
    }

    function nextTokenOf(data) {
        var t;
        if (!hasTokenField(data)) { return ''; }
        t = data.nextToken;
        return (t === null || t === undefined || String(t) === 'null' || String(t) === '') ? '' : String(t);
    }

    function isArray(v) { return Object.prototype.toString.call(v) === '[object Array]'; }

    Client.prototype.getAll = function (path, pick) {
        var sep = path.indexOf('?') >= 0 ? '&' : '?';
        var url = path + sep + 'limit=' + PAGE_SIZE + '&offset=0';
        var offset = 0, items = [], page, rows, next, token, guard = 0, total, firstKey, prevKey = null;
        while (url && guard++ < 10000) {
            page = this.get(url);
            rows = asList(pick ? pick(page.data) : page.data);
            /* Some VSP 360 releases ignore offset and return the same page again. */
            firstKey = rows.length ? JSON.stringify(rows[0]) : null;
            if (firstKey !== null && firstKey === prevKey) { break; }
            prevKey = firstKey;
            items = items.concat(rows);
            total = totalOf(page.data);
            next = nextLink(header(page.headers, 'link'));
            token = nextTokenOf(page.data);
            if (next) {
                url = next;
            } else if (token) {
                /* VSP 360 1.4 ignores offset and pages with nextToken. */
                url = (total !== null && items.length >= total) ? null :
                    path + sep + 'limit=' + PAGE_SIZE + '&nextToken=' + encodeURIComponent(token);
            } else if (header(page.headers, 'link') === null && rows.length > 0 && !hasTokenField(page.data) &&
                       (total === null || items.length < total)) {
                offset += PAGE_SIZE;
                url = path + sep + 'limit=' + PAGE_SIZE + '&offset=' + offset;
            } else {
                url = null;
            }
        }
        return items;
    };

    /* Block arrays registered in VSP 360. type=block also returns SDS, switches,
     * hosts and hypervisors, so keep deviceType === 'block' only. */
    Client.prototype.listRegisteredBlockDevices = function () {
        var all = this.getAll('/api/v1/vsp360/devices/inventory?type=block', function (d) { return d && d.devices; });
        var out = [], i;
        for (i = 0; i < all.length; i++) {
            if (all[i].deviceType === 'block') { out.push(all[i]); }
        }
        return out;
    };

    Client.prototype.listFleetStorageSystems = function () {
        return this.getAll('/api/v1/fleet/storage-systems');
    };

    Client.prototype.getStorageSystem = function (id) {
        return this.get('/api/v1/fleet/storage-systems/' + encodeURIComponent(id)).data;
    };

    Client.prototype.listPools = function (id) {
        return this.getAll('/api/v1/fleet/storage-systems/' + encodeURIComponent(id) + '/storage-pools');
    };

    Client.prototype.listPorts = function (id) {
        return this.getAll('/api/v1/fleet/storage-systems/' + encodeURIComponent(id) + '/storage-ports');
    };

    Client.prototype.listVolumes = function (id) {
        return this.getAll('/api/v1/fleet/storage-systems/' + encodeURIComponent(id) + '/volumes');
    };

    /* ------------------------------------------------------------------ */
    /* Mapping to CMDB rows                                                */
    /* ------------------------------------------------------------------ */

    /* ServiceNow storage capacity fields ending in "capacity" are in GB; Hitachi
     * reports binary units, so GB here means GiB (1024^3 bytes), as in the VSP UI. */
    function toGiB(bytes) {
        if (bytes === null || bytes === undefined || bytes === '' || isNaN(bytes)) { return ''; }
        return String(Math.round(Number(bytes) / 1073741824 * 100) / 100);
    }

    function colonWwn(wwn) {
        var w = str(wwn).replace(/[^0-9a-fA-F]/g, '').toUpperCase();
        if (w.length !== 16) { return str(wwn).toUpperCase(); }
        return w.match(/.{2}/g).join(':');
    }

    function poolKey(serial, poolId) { return serial + ':pool:' + poolId; }

    /* One storage server row per block array. dev is the VSP 360 device registry
     * entry (may be empty), sys the Fleet Management storage system. */
    function mapArray(dev, sys, baseUrl) {
        dev = dev || {};
        var serial = str(sys.deviceNumber || sys.storageSystemId || dev.serialNumber);
        var ip = sys.serviceIpAddress || sys.svpIpAddress || sys.gum1IpAddress ||
            (dev.networkConfiguration && dev.networkConfiguration.svpIp) || dev.host || '';
        var model = str(sys.model || dev.model);
        var total = sys.totalUsableCapacity, used = sys.usedCapacity, free = sys.availableCapacity;
        return {
            name: str(sys.storageSystemName || dev.deviceName || ('VSP ' + serial)),
            serial_number: serial,
            manufacturer: MANUFACTURER,
            model_id: model,
            model_number: model,
            os: 'SVOS',
            os_version: str(sys.firmwareVersion),
            firmware_version: str(sys.firmwareVersion),
            ip_address: str(ip),
            physical_capacity: toGiB(total),
            used_physical_capacity: toGiB(used),
            free_physical_capacity: toGiB(free),
            virtual_capacity: toGiB(sys.subscribedCapacity),
            total_used_capacity: toGiB(used),
            total_free_capacity: toGiB(free),
            disk_space: toGiB(total),
            ram: sys.cacheCapacity ? String(Math.round(Number(sys.cacheCapacity) / 1048576)) : '',
            vendor: MANUFACTURER,
            category: 'Storage',
            subcategory: 'Block storage',
            operational_status: dev.connectivityStatus && dev.connectivityStatus !== 'CONNECTED' ? '2' : '1',
            correlation_id: dev.vsp360DeviceId ? 'vsp360:' + dev.vsp360DeviceId : '',
            short_description: 'Hitachi ' + model + ' S/N ' + serial + ' discovered through VSP 360',
            comments: str(baseUrl)
        };
    }

    function mapPool(serial, pool, volumeCount) {
        var size = Number(pool.capacityInBytes || 0), used = Number(pool.usedCapacityInBytes || 0);
        var free = Math.max(size - used, 0);
        var name = str(pool.label || ('Pool ' + pool.storagePoolId));
        return {
            name: name,
            pool_id: str(pool.storagePoolId),
            object_id: poolKey(serial, pool.storagePoolId),
            size_bytes: str(size),
            free_space_bytes: str(free),
            physical_capacity: toGiB(size),
            size: toGiB(size) + ' GB',
            free_space: toGiB(free) + ' GB',
            free_phys_capacity: toGiB(free),
            disk_space: toGiB(size),
            num_vols: volumeCount === undefined || volumeCount === null ? '' : String(volumeCount),
            correlation_id: 'vsp360:' + poolKey(serial, pool.storagePoolId),
            short_description: 'Pool ' + pool.storagePoolId + ' (' + name + ') on Hitachi array S/N ' + serial,
            manufacturer: MANUFACTURER,
            vendor: MANUFACTURER,
            parent_serial_number: serial
        };
    }

    function mapPort(serial, port) {
        var attrs = port.attributes || [];
        return {
            name: str(port.storagePortId),
            wwpn: colonWwn(port.wwn),
            speed: str(port.speed),
            port_type: str(port.portMode),
            port_role: attrs.join(','),
            attributes: [port.topology ? 'topology=' + port.topology : '', port.type ? 'type=' + port.type : '',
                port.securitySwitchEnabled === undefined || port.securitySwitchEnabled === null ? '' : 'lun_security=' + port.securitySwitchEnabled]
                .filter(function (x) { return x; }).join(','),
            correlation_id: 'vsp360:' + serial + ':port:' + str(port.storagePortId),
            short_description: 'Fibre Channel port ' + str(port.storagePortId) + ' on Hitachi array S/N ' + serial,
            manufacturer: MANUFACTURER,
            vendor: MANUFACTURER,
            parent_serial_number: serial
        };
    }

    function mapVolume(serial, vol) {
        var size = Number(vol.size || 0);
        var ldev = ldevDisplayId(vol.volumeId);
        var attrs = vol.attributes || [];
        return {
            name: str(vol.label || ('LDEV ' + ldev)),
            volume_id: ldev,
            object_id: serial + ':ldev:' + ldev,
            size_bytes: str(size),
            used_size_bytes: str(vol.usedCapacity),
            free_space_bytes: str(vol.availableCapacity),
            size: toGiB(size) + ' GB',
            state: vol.provisioningStatus === 'ATTACHED' ? 'in_use' : (vol.provisioningStatus === 'UNATTACHED' ? 'available' : ''),
            label: str(vol.label),
            correlation_id: 'vsp360:' + serial + ':ldev:' + ldev,
            short_description: 'LDEV ' + ldev + (vol.poolName ? ' in pool ' + vol.poolName : '') + ' on Hitachi array S/N ' + serial +
                (vol.provisioningStatus ? ' (' + vol.provisioningStatus.toLowerCase() + (vol.status ? ', ' + String(vol.status).toLowerCase() : '') + ')' : ''),
            vendor: MANUFACTURER,
            provisioning_type: attrs.indexOf('THIN') >= 0 ? 'thin' : 'thick',
            storage_type: 'block',
            lun: (vol.luns || []).join(','),
            pool_id: vol.poolId === null || vol.poolId === undefined || vol.poolId === '' ? '' : poolKey(serial, vol.poolId),
            attributes: attrs.join(','),
            manufacturer: MANUFACTURER,
            parent_serial_number: serial
        };
    }

    /* ------------------------------------------------------------------ */
    /* Discovery building blocks (used one at a time by the pattern)       */
    /* ------------------------------------------------------------------ */

    /* Block arrays registered in VSP 360, as storage server rows. SDS clusters
     * are skipped. options.serials limits the result to those serial numbers. */
    function listArrays(client, options) {
        options = options || {};
        var devices = client.listRegisteredBlockDevices();
        var rows = [], errors = [], i, dev, serial, sys;
        for (i = 0; i < devices.length; i++) {
            dev = devices[i];
            serial = str(dev.serialNumber);
            if (options.serials && options.serials.length && options.serials.indexOf(serial) < 0) { continue; }
            try {
                sys = client.getStorageSystem(serial);
            } catch (e) {
                errors.push('Array ' + serial + ': ' + e.message);
                continue;
            }
            if (sys.sds) { continue; }
            rows.push(mapArray(dev, sys, client.baseUrl));
        }
        return { items: rows, errors: errors };
    }

    function getArray(client, serial) {
        var devs = [], dev = null, i;
        try { devs = client.listRegisteredBlockDevices(); } catch (e) { devs = []; }
        for (i = 0; i < devs.length; i++) { if (str(devs[i].serialNumber) === str(serial)) { dev = devs[i]; } }
        return mapArray(dev, client.getStorageSystem(serial), client.baseUrl);
    }

    function listPoolRows(client, serial) {
        var pools = client.listPools(serial), out = [], counts = {}, vols, i, k;
        try {
            vols = client.listVolumes(serial);
            for (i = 0; i < vols.length; i++) {
                k = String(vols[i].poolId);
                counts[k] = (counts[k] || 0) + 1;
            }
        } catch (e) { counts = null; }
        for (i = 0; i < pools.length; i++) {
            out.push(mapPool(str(serial), pools[i], counts ? (counts[String(pools[i].storagePoolId)] || 0) : null));
        }
        return out;
    }

    /* Fibre Channel ports only: iSCSI and NVMe/TCP ports have no WWPN. */
    function listPortRows(client, serial) {
        var ports = client.listPorts(serial), out = [], i;
        for (i = 0; i < ports.length; i++) {
            if (ports[i].wwn) { out.push(mapPort(str(serial), ports[i])); }
        }
        return out;
    }

    /* SCSI identifiers (NAA, e.g. 60060e80289e1d0050809e1d000000e5) of the
     * array's LDEVs, keyed by CU:LDEV. The volume API does not return them, so
     * they come from VSP 360 Analytics, which learns them from the host disks
     * it monitors (vCenter, hosts with agents). LDEVs that no monitored host
     * sees are absent. A global-active device pair reports its virtual NAA. */
    function naaFromSignature(sig) {
        var m = /naa\.([0-9a-fA-F]{32})(?:[^0-9a-fA-F]|$)/.exec(String(sig || ''));
        return m ? m[1].toLowerCase() : '';
    }

    function ldevFromAnalytics(row) {
        var name = row && row.name && row.name.data ? String(row.name.data) : '';
        if (!name && row && row.signature) { name = String(row.signature).replace(/^raidLdev#/, '').replace(/\^/g, ':'); }
        var m = /-([0-9A-Fa-f]{2}:[0-9A-Fa-f]{2}:[0-9A-Fa-f]{2})$/.exec(name);
        return m ? m[1].toUpperCase() : '';
    }

    function listNaaIds(client, serial) {
        var digits = String(serial).replace(/[^0-9]/g, '');
        if (!digits) { return {}; }
        var rows = client.analyticsQuery('raidLdev[=name rx ' + digits + '-.*]/&disk', 24);
        var out = {}, i, j, ldev, naa, rel;
        for (i = 0; i < rows.length; i++) {
            ldev = ldevFromAnalytics(rows[i]);
            rel = rows[i].related || [];
            for (j = 0; ldev && j < rel.length && !out[ldev]; j++) {
                naa = naaFromSignature(rel[j].signature);
                if (naa) { out[ldev] = naa; }
            }
        }
        return out;
    }

    /* options.naa: false skips the Analytics lookup. */
    function listVolumeRows(client, serial, options) {
        var vols = client.listVolumes(serial), out = [], naa = {}, i, row;
        if (!options || options.naa !== false) {
            try {
                naa = listNaaIds(client, serial);
            } catch (e) {
                client.log('NAA IDs for ' + serial + ' not read from VSP 360 Analytics: ' + e.message);
                naa = {};
            }
        }
        for (i = 0; i < vols.length; i++) {
            row = mapVolume(str(serial), vols[i]);
            row.serial_number = naa[row.volume_id] || '';
            out.push(row);
        }
        return out;
    }

    /**
     * Full discovery in one call (used by tools/preview.js and the tests).
     * options: includeVolumes, includePorts (default true), serials.
     * Returns { arrays: [ {array, pools, ports, volumes} ], errors }.
     */
    function discover(cfg, options) {
        options = options || {};
        var client = cfg instanceof Client ? cfg : new Client(cfg);
        var listed = listArrays(client, options);
        var out = [], errors = listed.errors.slice(), i, a, entry;
        for (i = 0; i < listed.items.length; i++) {
            a = listed.items[i];
            entry = { array: a, pools: [], ports: [], volumes: [] };
            try { entry.pools = listPoolRows(client, a.serial_number); } catch (e1) { errors.push('Pools of ' + a.serial_number + ': ' + e1.message); }
            if (options.includePorts !== false) {
                try { entry.ports = listPortRows(client, a.serial_number); } catch (e2) { errors.push('Ports of ' + a.serial_number + ': ' + e2.message); }
            }
            if (options.includeVolumes !== false) {
                try { entry.volumes = listVolumeRows(client, a.serial_number); } catch (e3) { errors.push('Volumes of ' + a.serial_number + ': ' + e3.message); }
            }
            client.log('Array ' + a.name + ' (' + a.serial_number + '): ' + entry.pools.length + ' pools, ' +
                entry.ports.length + ' FC ports, ' + entry.volumes.length + ' volumes');
            out.push(entry);
        }
        return { arrays: out, errors: errors };
    }

    return {
        Client: Client,
        listArrays: listArrays,
        getArray: getArray,
        listPoolRows: listPoolRows,
        listPortRows: listPortRows,
        listVolumeRows: listVolumeRows,
        listNaaIds: listNaaIds,
        discover: discover,
        _internal: {
            asList: asList, base64: base64, nextLink: nextLink, ldevDisplayId: ldevDisplayId, colonWwn: colonWwn, toGiB: toGiB,
            mapArray: mapArray, mapPool: mapPool, mapPort: mapPort, mapVolume: mapVolume,
            naaFromSignature: naaFromSignature, ldevFromAnalytics: ldevFromAnalytics, analyticsTime: analyticsTime }
    };
})();

if (typeof module !== 'undefined' && module.exports) { module.exports = VSP360Discovery; }

/*
 * HitachiVSP360Api - MID Server Script Include
 *
 * Glue between the "Hitachi VSP 360" discovery patterns and VSP360Discovery:
 * finds the VSP 360 client ID and secret in a Discovery "Basic Auth" credential
 * (User name = client ID, Password = client secret), calls VSP 360 over HTTPS
 * from the MID Server, and returns JSON of the form {"items": [...]} that the
 * pattern's "Parse JSON" step turns into CMDB tables.
 *
 * Requires the VSP360Discovery MID Server Script Include.
 *
 * SPDX-License-Identifier: MIT
 */
var HitachiVSP360Api = Class.create();

HitachiVSP360Api.ERROR_MARKER = 'VSP360_ERROR';

HitachiVSP360Api.prototype = {

    initialize: function () {
        this.provider = Packages.com.snc.commons.credentials.CredentialsProviderFactory.getCredentialsProvider();
        this.credType = Packages.com.snc.automation_common.integration.creds.CredentialType.fromDbString('basic_auth');
    },

    /* ---------------------------------------------------------------- */
    /* Entry point for the custom operation                             */
    /* ---------------------------------------------------------------- */

    /**
     * call:     arrays | array | pools | ports | volumes
     * url:      VSP 360 address (host, host:port or https://host[:port])
     * serial:   array serial number (all calls except "arrays")
     * affinity: sys_id of the credential that worked (all calls except "arrays")
     * alias:    optional credential alias to restrict the credentials tried
     */
    run: function (call, url, serial, affinity, alias) {
        try {
            alias = this.blankIfNull(alias);
            affinity = this.blankIfNull(affinity);
            serial = this.blankIfNull(serial);
            var base = this.normalizeUrl(url);
            if (!base) { return this.error('No VSP 360 address was given'); }
            var client;
            if (call == 'arrays') {
                var found = this.findWorkingCredential(base, alias);
                if (!found.client) {
                    return this.error('No Basic Auth credential could log in to VSP 360 at ' + base +
                        ' (tried ' + found.tried + (alias ? ' with alias ' + alias : '') + ': ' + found.reasons.join('; ') +
                        '). Put the VSP 360 client ID in User name and the client secret in Password.');
                }
                client = found.client;
                var listed = VSP360Discovery.listArrays(client);
                for (var i = 0; i < listed.items.length; i++) {
                    // Handed to phase 2 through the trigger rule: credential to use.
                    listed.items[i].object_id = found.credId;
                }
                this.logErrors(listed.errors);
                return JSON.stringify({ items: listed.items, errors: listed.errors });
            }

            client = this.clientForCredential(base, affinity);
            if (!client) { return this.error('Credential ' + affinity + ' was not found on the MID Server'); }
            if (call == 'array') {
                var a = VSP360Discovery.getArray(client, serial);
                a.object_id = String(affinity);
                return JSON.stringify({ items: [a] });
            }
            if (call == 'pools') { return JSON.stringify({ items: VSP360Discovery.listPoolRows(client, serial) }); }
            if (call == 'ports') { return JSON.stringify({ items: VSP360Discovery.listPortRows(client, serial) }); }
            if (call == 'volumes') { return JSON.stringify({ items: VSP360Discovery.listVolumeRows(client, serial) }); }
            return this.error('Unknown call ' + call);
        } catch (e) {
            return this.error(String(e && e.message ? e.message : e));
        }
    },

    /* ---------------------------------------------------------------- */
    /* Credentials                                                       */
    /* ---------------------------------------------------------------- */

    /* Tries each Basic Auth credential (optionally only those with the alias)
     * against the VSP 360 token endpoint and keeps the first one that works. */
    findWorkingCredential: function (base, alias) {
        var it = this.provider.iterator([this.credType], null, alias ? String(alias) : null, null);
        var tried = 0, reasons = [];
        while (it.hasNext()) {
            tried++;
            var cred = it.next();
            var id = String(this.credId(cred));
            var pair = this.userPass(cred);
            if (!pair) { reasons.push(id + ': no user name or password'); continue; }
            var client = this.newClient(base, pair.user, pair.pass);
            try {
                client.fetchToken();
                return { client: client, credId: id, tried: tried, reasons: reasons };
            } catch (e) {
                // Lengths only, never values, to help spot a pasted space or a swapped field.
                reasons.push(id + ' (user name ' + pair.user.length + ' chars, password ' + pair.pass.length + ' chars): ' +
                    (e && e.message ? e.message : e));
            }
        }
        ms.log('HitachiVSP360Api: no credential worked: ' + reasons.join('; '));
        return { client: null, tried: tried, reasons: reasons };
    },

    clientForCredential: function (base, credId) {
        if (!credId) { return null; }
        var cred = this.provider.getCredentialByID(String(credId));
        if (!cred) { return null; }
        var pair = this.userPass(cred);
        return pair ? this.newClient(base, pair.user, pair.pass) : null;
    },

    credId: function (cred) {
        try { if (cred.getID) { return cred.getID(); } } catch (e) { /* fall through */ }
        return cred.getAttribute('sys_id');
    },

    userPass: function (cred) {
        var user = null, pass = null;
        try { user = cred.getAttribute('user_name'); pass = cred.getAttribute('password'); } catch (e) { /* next */ }
        if ((!user || !pass) && cred.getUsername) {
            try { user = cred.getUsername(); pass = cred.getPassword(); } catch (e2) { /* next */ }
        }
        if (!user || !pass) { return null; }
        return { user: String(user), pass: String(pass) };
    },

    /* ---------------------------------------------------------------- */
    /* HTTP                                                              */
    /* ---------------------------------------------------------------- */

    newClient: function (base, clientId, clientSecret) {
        return new VSP360Discovery.Client({
            url: base,
            clientId: clientId,
            clientSecret: clientSecret,
            http: this.httpAdapter(),
            log: function (m) { ms.log('HitachiVSP360Api: ' + m); }
        });
    },

    /* Uses the MID Server's HTTPRequest, which applies the MID Server proxy and
     * certificate settings. Response headers are not read, so collections are
     * paged by offset until an empty page. */
    httpAdapter: function () {
        return {
            request: function (req) {
                var http = new Packages.com.glide.communications.HTTPRequest(req.url);
                for (var h in req.headers) {
                    if (req.headers.hasOwnProperty(h)) { http.addHeader(h, req.headers[h]); }
                }
                var res = req.method == 'POST' ? http.post(req.body || '') : http.get();
                if (res == null) { throw new Error('No response from ' + req.url + ' (check MID Server connectivity and the VSP 360 certificate)'); }
                return { status: Number(res.getStatusCode()), headers: {}, body: String(res.getBody() || '') };
            }
        };
    },

    /* Pattern attributes that were never set arrive as null or the text "null". */
    blankIfNull: function (v) {
        if (v === null || v === undefined) { return ''; }
        var s = String(v);
        return (s == 'null' || s == 'undefined') ? '' : s;
    },

    normalizeUrl: function (url) {
        var u = String(url || '').replace(/^\s+|\s+$/g, '');
        if (!u) { return ''; }
        if (!/^https?:\/\//i.test(u)) { u = 'https://' + u; }
        return u.replace(/\/+$/, '');
    },

    error: function (msg) {
        ms.log('HitachiVSP360Api: ' + msg);
        return JSON.stringify({ items: [], error: HitachiVSP360Api.ERROR_MARKER + ': ' + msg });
    },

    logErrors: function (errors) {
        for (var i = 0; i < (errors || []).length; i++) { ms.log('HitachiVSP360Api: ' + errors[i]); }
    },

    type: 'HitachiVSP360Api'
};

/*
 * Script include "HitachiVSP360DiskLinker" (sys_script_include, server side,
 * global scope, not client callable).
 *
 * Relates a Hitachi storage volume (LDEV) found through VSP 360 to the host
 * disks that use it, by the volume's SCSI identifier (NAA). The discovery
 * pattern puts the NAA in the volume's Serial number (read from VSP 360
 * Analytics). Host disks found by server or VMware discovery carry the same
 * identifier in Serial number, Device ID or Name, in one of these forms:
 *   naa.60060e80289e1d0050809e1d000000e5   (VMware ESXi)
 *   360060e80289e1d0050809e1d000000e5      (Linux WWID, "3" + NAA)
 *   60060E80289E1D0050809E1D000000E5       (plain)
 * The relationship is Exports to::Imports from, volume to disk, as ServiceNow
 * uses for SAN volumes exported to hosts.
 *
 * Called by the business rules "Hitachi VSP 360 - link volume to host disks"
 * (cmdb_ci_storage_volume) and "Hitachi VSP 360 - link host disk to volume"
 * (cmdb_ci_storage_device).
 * SPDX-License-Identifier: MIT
 */
var HitachiVSP360DiskLinker = Class.create();

HitachiVSP360DiskLinker.REL_TYPE = 'Exports to::Imports from';
HitachiVSP360DiskLinker.DISK_FIELDS = ['serial_number', 'device_id', 'name'];

/* The 32-hex-digit NAA (registered extended, type 6) in a text, lower case, or ''. */
HitachiVSP360DiskLinker.naaOf = function (text) {
    var s = String(text || '').toLowerCase();
    var m = /(?:^|[^0-9a-f])(?:naa\.|0x|3)?(6[0-9a-f]{31})(?:[^0-9a-f]|$)/.exec(s);
    return m ? m[1] : '';
};

HitachiVSP360DiskLinker.prototype = {
    initialize: function () {
        this.relTypeId = this._relTypeId();
    },

    /* Relates a VSP 360 volume record to every host disk that shows its NAA. */
    linkVolume: function (volume) {
        var naa = HitachiVSP360DiskLinker.naaOf(volume.getValue('serial_number'));
        if (!naa || !this.relTypeId) { return 0; }
        var disk = new GlideRecord('cmdb_ci_storage_device');
        var qc = disk.addQuery(HitachiVSP360DiskLinker.DISK_FIELDS[0], 'CONTAINS', naa);
        for (var i = 1; i < HitachiVSP360DiskLinker.DISK_FIELDS.length; i++) {
            qc.addOrCondition(HitachiVSP360DiskLinker.DISK_FIELDS[i], 'CONTAINS', naa);
        }
        disk.addQuery('install_status', '!=', 7); // not retired
        disk.query();
        var n = 0;
        while (disk.next()) {
            if (this._diskNaa(disk) === naa && this._relate(volume.getUniqueValue(), disk.getUniqueValue())) { n++; }
        }
        return n;
    },

    /* Relates a host disk to the VSP 360 volumes that carry its NAA. A
     * global-active device pair has the same NAA on both arrays, so a disk can
     * be related to both volumes of the pair. */
    linkDisk: function (disk) {
        var naa = this._diskNaa(disk);
        if (!naa || !this.relTypeId) { return 0; }
        var vol = new GlideRecord('cmdb_ci_storage_volume');
        vol.addQuery('serial_number', naa);
        vol.addQuery('correlation_id', 'STARTSWITH', 'vsp360:');
        vol.query();
        var n = 0;
        while (vol.next()) {
            if (this._relate(vol.getUniqueValue(), disk.getUniqueValue())) { n++; }
        }
        return n;
    },

    _diskNaa: function (disk) {
        var f, naa;
        for (var i = 0; i < HitachiVSP360DiskLinker.DISK_FIELDS.length; i++) {
            f = HitachiVSP360DiskLinker.DISK_FIELDS[i];
            if (!disk.isValidField(f)) { continue; }
            naa = HitachiVSP360DiskLinker.naaOf(disk.getValue(f));
            if (naa) { return naa; }
        }
        return '';
    },

    /* Creates the relationship unless it exists; true when created. */
    _relate: function (volumeId, diskId) {
        var rel = new GlideRecord('cmdb_rel_ci');
        rel.addQuery('parent', volumeId);
        rel.addQuery('child', diskId);
        rel.addQuery('type', this.relTypeId);
        rel.setLimit(1);
        rel.query();
        if (rel.hasNext()) { return false; }
        rel.initialize();
        rel.setValue('parent', volumeId);
        rel.setValue('child', diskId);
        rel.setValue('type', this.relTypeId);
        return !!rel.insert();
    },

    _relTypeId: function () {
        var t = new GlideRecord('cmdb_rel_type');
        return t.get('name', HitachiVSP360DiskLinker.REL_TYPE) ? t.getUniqueValue() : '';
    },

    type: 'HitachiVSP360DiskLinker'
};

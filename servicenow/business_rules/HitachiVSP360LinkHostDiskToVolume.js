/*
 * Business rule "Hitachi VSP 360 - link host disk to volume" (sys_script).
 * Table: cmdb_ci_storage_device. When: after insert and update. Order: 200.
 * Condition: current.operation() == 'insert' || current.serial_number.changes() || current.device_id.changes() || current.name.changes()
 *
 * Relates a host disk to the Hitachi VSP 360 volume whose NAA it shows. See
 * HitachiVSP360DiskLinker.
 * SPDX-License-Identifier: MIT
 */
(function executeRule(current, previous) {
    if (!HitachiVSP360DiskLinker.naaOf(current.getValue('serial_number')) &&
        !HitachiVSP360DiskLinker.naaOf(current.getValue('device_id')) &&
        !HitachiVSP360DiskLinker.naaOf(current.getValue('name'))) { return; }
    new HitachiVSP360DiskLinker().linkDisk(current);
})(current, previous);

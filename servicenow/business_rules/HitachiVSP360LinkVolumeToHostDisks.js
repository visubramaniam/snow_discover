/*
 * Business rule "Hitachi VSP 360 - link volume to host disks" (sys_script).
 * Table: cmdb_ci_storage_volume. When: after insert and update. Order: 200.
 * Condition: current.correlation_id.toString().indexOf('vsp360:') == 0 && !current.serial_number.nil() && (current.operation() == 'insert' || current.serial_number.changes())
 *
 * Relates the volume to host disks that show its NAA. See HitachiVSP360DiskLinker.
 * SPDX-License-Identifier: MIT
 */
(function executeRule(current, previous) {
    new HitachiVSP360DiskLinker().linkVolume(current);
})(current, previous);

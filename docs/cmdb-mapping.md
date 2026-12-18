# VSP 360 to CMDB field mapping

Capacity fields whose names end in `capacity` are in GB as ServiceNow labels them; the patterns
fill them with GiB (1024³ bytes), the unit Hitachi reports. Fields ending in `_bytes` are bytes.

## Storage server (`cmdb_ci_storage_server`), one per block array

| CMDB field | VSP 360 source |
|---|---|
| name | fleet `storageSystemName` (else registry `deviceName`) |
| serial_number | fleet `deviceNumber` |
| manufacturer, vendor | "Hitachi Vantara", resolved to your existing Hitachi company record (see below) |
| model_id, model_number | fleet `model` (e.g. VSP One B85); `model_id` is resolved to a Hardware Model record |
| category / subcategory | "Storage" / "Block storage" |
| operational_status | Non-Operational when registry `connectivityStatus` is set and not CONNECTED, else Operational |
| os / os_version / firmware_version | "SVOS" / fleet `firmwareVersion` / fleet `firmwareVersion` |
| ip_address | `serviceIpAddress`, else `svpIpAddress`, else `gum1IpAddress`, else registry `host` |
| physical_capacity | `totalUsableCapacity` |
| used_physical_capacity, total_used_capacity | `usedCapacity` |
| free_physical_capacity, total_free_capacity | `availableCapacity` |
| virtual_capacity | `subscribedCapacity` |
| disk_space | `totalUsableCapacity` in GiB |
| ram | `cacheCapacity` in MB |
| short_description | "Hitachi <model> S/N <serial> discovered through VSP 360" |
| correlation_id | `vsp360:` + registry `vsp360DeviceId` |
| comments | VSP 360 base URL (handed to phase 2) |
| object_id | sys_id of the Discovery credential that worked (handed to phase 2) |

## Storage pool (`cmdb_ci_storage_pool`)

| CMDB field | VSP 360 source |
|---|---|
| name | `label` |
| pool_id | `storagePoolId` |
| object_id | `<serial>:pool:<storagePoolId>` |
| size_bytes / free_space_bytes | `capacityInBytes` / `capacityInBytes - usedCapacityInBytes` |
| physical_capacity, size, free_space | the same in GiB |
| disk_space, free_phys_capacity | size and free space in GiB |
| num_vols | number of volumes whose `poolId` is this pool |
| hosted_by | the array (relationship step) |
| correlation_id | `vsp360:<serial>:pool:<storagePoolId>` |
| short_description | "Pool <id> (<label>) on Hitachi array S/N <serial>" |
| vendor | "Hitachi Vantara" |

## Storage port (`cmdb_ci_storage_port`), Fibre Channel only

| CMDB field | VSP 360 source |
|---|---|
| name | `storagePortId` (CL1-B) |
| wwpn | `wwn`, as 50:06:0E:80:… |
| speed | `speed` |
| port_type | `portMode` (SCSI, NVME) |
| port_role | `attributes` (TARGET_PORT, MCU_INITIATOR_PORT, …) |
| attributes | `topology`, `type` and `securitySwitchEnabled`, as `topology=…,type=…,lun_security=…` |
| correlation_id | `vsp360:<serial>:port:<storagePortId>` |
| short_description | "Fibre Channel port <id> on Hitachi array S/N <serial>" |
| vendor | "Hitachi Vantara" |

## Storage volume (`cmdb_ci_storage_volume`), one per LDEV

| CMDB field | VSP 360 source |
|---|---|
| name | `label`, else `LDEV <id>` |
| volume_id | `volumeId` as CU:LDEV hex (300 → 00:01:2C) |
| object_id | `<serial>:ldev:<CU:LDEV>` |
| size_bytes / used_size_bytes / free_space_bytes | `size` / `usedCapacity` / `availableCapacity` |
| state | in_use when `provisioningStatus` is ATTACHED, available when UNATTACHED |
| label | `label` |
| serial_number | the LDEV's SCSI identifier (NAA) from VSP 360 Analytics, e.g. `60060e80289e1d0050809e1d000000e5`; empty when no host monitored by Analytics sees the LDEV |
| provisioning_type | thin when `attributes` has THIN, else thick |
| lun | `luns` |
| pool_id | `<serial>:pool:<poolId>` (joins to the pool's object_id) |
| attributes | `attributes` (THIN, DRS, COMPRESSION, …) |
| correlation_id | `vsp360:<serial>:ldev:<CU:LDEV>` |
| short_description | "LDEV <id> in pool <pool> on Hitachi array S/N <serial> (<provisioning status>, <status>)" |
| vendor | "Hitachi Vantara" |

## Manufacturer, vendor and model references

`manufacturer`, `vendor` and `model_id` are reference fields, and the pattern's *Parse JSON*
step writes the names as plain text. The business rule **Hitachi VSP 360 - resolve make and
model** (`sys_script` on `cmdb_ci`, before insert and update, only for CIs whose
`correlation_id` starts with `vsp360:`) turns them into references with
`MakeAndModelJS.fromNames()`. It reuses an existing Hitachi company record: the first of
*Hitachi* (any case, so *HITACHI* matches), *Hitachi Vantara*, *Hitachi Vantara LLC*,
*Hitachi Data Systems* or *Hitachi, Ltd.* found in `core_company`, and creates *Hitachi Vantara*
only when none exists. The hardware model (e.g. *VSP One B85*) is found or created under that
company. Source:
[`servicenow/business_rules/HitachiVSP360ResolveMakeAndModel.js`](../servicenow/business_rules/HitachiVSP360ResolveMakeAndModel.js).

The rule runs when Discovery writes a change to a CI. CIs that were discovered before the rule
was installed keep the text until they next change; saving them once (for example a list
update that clears `vendor`) resolves them.

## Host disks

The volume's NAA comes from VSP 360 Analytics, which learns it from the host disks it monitors
(vCenter, and hosts with the Analytics agent). The service account needs read access to
Analytics; without it the volumes are still discovered, without NAA, and the MID Server log says
why. LDEVs that no monitored host sees have no NAA.

The script include **HitachiVSP360DiskLinker** and two business rules relate a VSP 360 volume to
each host disk (`cmdb_ci_storage_device` and its subclasses, such as `cmdb_ci_disk`) that shows
the same NAA in *Serial number*, *Device ID* or *Name*, as `naa.6006…` (VMware ESXi),
`36006…` (Linux WWID), `wwn-0x6006…` or the plain 32 hex digits. The relationship is volume
*Exports to::Imports from* disk, the type ServiceNow uses for SAN volumes exported to hosts.

* **Hitachi VSP 360 - link volume to disks** (`cmdb_ci_storage_volume`, after insert and update,
  when a VSP 360 volume's `serial_number` is set or changes) looks for disks already in the CMDB.
* **Hitachi VSP 360 - link disk to volume** (`cmdb_ci_storage_device`, after insert and update,
  when a disk's serial number, device ID or name changes) looks for the volume, so disks found
  after the arrays are linked too. A global-active device pair has the same NAA on both
  arrays, so its disks are related to both volumes.

Relationships are added, not removed: one left by a disk that moved to another volume stays
until the disk or volume is retired.

Host disks must be in the CMDB first. Server discovery finds Linux and Windows disks (Linux
multipath disks carry the `36006…` WWID), and VMware discovery, which needs a vCenter
credential, finds ESXi disks (`naa.6006…`). In testing, 88 volumes were linked to 224 disks on
28 ESXi hosts and two Linux hosts (232 links). Another 226 Hitachi host disks stayed unlinked
because Analytics had no NAA for their volumes: no host that Analytics monitors sees those
LDEVs. To link them, add those hosts, or their vCenter, to VSP 360 Analytics.

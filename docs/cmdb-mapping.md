# VSP 360 to CMDB field mapping

Capacity fields whose names end in `capacity` are in GB as ServiceNow labels them; the patterns
fill them with GiB (1024³ bytes), the unit Hitachi reports. Fields ending in `_bytes` are bytes.

## Storage server (`cmdb_ci_storage_server`), one per block array

| CMDB field | VSP 360 source |
|---|---|
| name | fleet `storageSystemName` (else registry `deviceName`) |
| serial_number | fleet `deviceNumber` |
| manufacturer | "Hitachi Vantara" |
| model_id, model_number | fleet `model` (e.g. VSP One B85) |
| os / os_version / firmware_version | "SVOS" / fleet `firmwareVersion` / fleet `firmwareVersion` |
| ip_address | `serviceIpAddress`, else `svpIpAddress`, else `gum1IpAddress`, else registry `host` |
| physical_capacity | `totalUsableCapacity` |
| used_physical_capacity, total_used_capacity | `usedCapacity` |
| free_physical_capacity, total_free_capacity | `availableCapacity` |
| virtual_capacity | `subscribedCapacity` |
| correlation_id | `vsp360:` + registry `vsp360DeviceId` |
| comments | VSP 360 base URL (handed to phase 2) |
| object_id | sys_id of the Discovery credential that worked (handed to phase 2, as the PowerMax pattern does) |

## Storage pool (`cmdb_ci_storage_pool`)

| CMDB field | VSP 360 source |
|---|---|
| name | `label` |
| pool_id | `storagePoolId` |
| object_id | `<serial>:pool:<storagePoolId>` |
| size_bytes / free_space_bytes | `capacityInBytes` / `capacityInBytes - usedCapacityInBytes` |
| physical_capacity, size, free_space | the same in GiB |

## Storage port (`cmdb_ci_storage_port`), Fibre Channel only

| CMDB field | VSP 360 source |
|---|---|
| name | `storagePortId` (CL1-B) |
| wwpn | `wwn`, as 50:06:0E:80:… |
| speed | `speed` |
| port_type | `portMode` (SCSI, NVME) |
| port_role | `attributes` (TARGET_PORT, MCU_INITIATOR_PORT, …) |

## Storage volume (`cmdb_ci_storage_volume`), one per LDEV

| CMDB field | VSP 360 source |
|---|---|
| name | `label`, else `LDEV <id>` |
| volume_id | `volumeId` as CU:LDEV hex (300 → 00:01:2C) |
| object_id | `<serial>:ldev:<CU:LDEV>` |
| size_bytes / used_size_bytes / free_space_bytes | `size` / `usedCapacity` / `availableCapacity` |
| state | `status` |
| provisioning_type | thin when `attributes` has THIN, else thick |
| lun | `luns` |
| pool_id | `<serial>:pool:<poolId>` (joins to the pool's object_id) |
| attributes | `attributes` (THIN, DRS, COMPRESSION, …) |

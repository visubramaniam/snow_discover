# Review of "Method 1: Custom pattern via the VSP One Block REST API"

The generic write-up of Method 1 is the right direction: REST instead of CIM/SMI-S (which is
being retired for Swordfish, which Hitachi does not support yet), built as a ServiceNow
Discovery pattern. Applied to VSP 360, these points change.

## 1. One VSP 360 endpoint instead of one session per array

Method 1 logs in to each array (or to Ops Center Configuration Manager on port 23451) with
`POST /ConfigurationManager/v1/objects/sessions` and reads `/storages`, `/pools`, `/ldevs`,
`/ports`. With VSP 360 there is one HTTPS endpoint for the whole fleet:

| Purpose | VSP 360 REST call |
|---|---|
| Log in (OAuth2 client credentials) | `POST /api/v1/vsp360/auth/token` (`grant_type=client_credentials`) |
| Which block arrays are registered | `GET /api/v1/vsp360/devices/inventory?type=block` (keep `deviceType == block`) |
| Array details | `GET /api/v1/fleet/storage-systems/{serial}` |
| Pools / ports / volumes | `GET /api/v1/fleet/storage-systems/{serial}/storage-pools`, `/storage-ports`, `/volumes` |

Collections are paged (`limit` ≤ 100, `offset`, RFC 8288 `Link: rel="next"`).
`type=block` also returns SDS clusters, switches, hosts and hypervisors, so the pattern filters
on `deviceType` and on the `sds` flag.

## 2. A management-server pattern, not an IP-classified one

Method 1 classifies the array's management IP and runs the pattern against it. VSP 360 is a
management server in front of many arrays, so this project follows ServiceNow's own EMC
PowerMax (Unisphere) patterns: a **Serverless** discovery schedule runs phase 1 against VSP 360,
which creates one storage server CI per array; a pattern trigger rule then runs phase 2 once per
array for pools, ports and volumes. No classifier or per-array credential is needed.

The pattern's HTTP POST for the token, the paging and the credential lookup run in a MID Server
Script Include called from a custom operation, the same way the out-of-box Pure Storage and
PowerMax patterns do it.

## 3. CMDB classes and relationships

* Storage ports belong in `cmdb_ci_storage_port` (it extends `cmdb_ci_fc_port`), not
  `cmdb_ci_fc_port` itself.
* Pools, volumes and ports are *dependent* CIs: their identification rules (pool `object_id`
  or `name`, volume `object_id` or `volume_id`, port `wwpn`) only work when each one is related
  to its storage server. The patterns use the same relationships as ServiceNow's storage
  patterns: array *Contains* pool (`hosted_by`), array *Contains* volume (`computer`), array
  *Owns* port (`computer`), and volume `provided_by` pool.

## 4. Host-to-array mapping (Method 3) needs volume identifiers

Linking host disks found by server discovery to array volumes needs the volume's SCSI
identifier (NAA / WWN). The VSP 360 volume API does not return it, so phase 1 of this project
does not create those links. Deriving the NAA ID from serial and LDEV number, or reading it
from VSP 360 Analytics, is the next step.

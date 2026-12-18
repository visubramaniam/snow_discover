# snow_discover: Hitachi VSP 360 block storage discovery for ServiceNow

ServiceNow Discovery patterns that add every Hitachi block storage array registered in
**Hitachi VSP 360** to the ServiceNow CMDB, with its storage pools, Fibre Channel ports and
volumes (LDEVs).

You give it three things: the **VSP 360 address**, a VSP 360 **client ID** and its **client
secret**. The patterns run on a ServiceNow MID Server, log in to VSP 360 with OAuth2 client
credentials, and read the arrays through the VSP 360 REST API. No per-array credentials,
SMI-S/CIM providers or Configuration Manager servers are needed.

> CIM/SMI-S is being retired in favour of SNIA Swordfish, which Hitachi does not support yet.
> This project uses the VSP 360 REST API instead (the "custom REST pattern" approach).

## What lands in the CMDB

| VSP 360 object | CMDB class | Key fields | Relationship to the array |
|---|---|---|---|
| Block array (VSP One Block, VSP E/G/F, VSP 5000) | `cmdb_ci_storage_server` | `name`, `serial_number`, `model_id`, `firmware_version`, `ip_address`, capacity fields (GB), `correlation_id = vsp360:<device id>` | Main CI |
| Storage pool | `cmdb_ci_storage_pool` | `name`, `pool_id`, `object_id = <serial>:pool:<id>`, `size_bytes`, `free_space_bytes` | Array *Contains* pool, `hosted_by` |
| Fibre Channel port | `cmdb_ci_storage_port` | `name` (e.g. CL1-B), `wwpn`, `speed`, `port_type`, `port_role` | Array *Owns* port, `computer` |
| Volume (LDEV) | `cmdb_ci_storage_volume` | `name`, `volume_id` (CU:LDEV, e.g. 00:01:2C), `object_id = <serial>:ldev:<id>`, `size_bytes`, `used_size_bytes`, `provisioning_type`, `lun`, `serial_number` = NAA from VSP 360 Analytics | Array *Contains* volume, `computer`; pool `provided_by`; volume *Exports to* host disks with the same NAA |

Software-defined storage clusters (VSP One SDS), switches, hosts and hypervisors that are
also registered in VSP 360 are skipped. iSCSI and NVMe/TCP ports are not mapped yet (they
have no WWPN). Every CI also gets `vendor`, `short_description` and a `correlation_id` that
starts with `vsp360:`; arrays get `category`, `subcategory`, `disk_space`, `ram` and
`operational_status`, pools `num_vols` and `free_phys_capacity`, and volumes `label` and
`state` (in use or available). See [docs/cmdb-mapping.md](docs/cmdb-mapping.md) for every field,
and [Host disks](docs/cmdb-mapping.md#host-disks) for how volumes are linked to the host disks
that server and VMware discovery find.

The relationships and identifiers follow the conventions of ServiceNow's out-of-box storage
patterns, so the CIs reconcile through the standard Identification and Reconciliation
Engine (IRE) rules for these classes.

## How it works

```
Discovery schedule (Serverless, MID Server)
  └─ Pattern 1: "Hitachi VSP 360 - Block Storage Arrays"
       inputs: VSP360_address, CredentialAlias (optional)
       • tries Basic Auth credentials against POST /api/v1/vsp360/auth/token
       • GET /api/v1/vsp360/devices/inventory?type=block   (registered block devices)
       • GET /api/v1/fleet/storage-systems/{serial}         (model, firmware, capacity)
       → one cmdb_ci_storage_server per array
           │  trigger rule, once per array (storageData = comments, object_id, serial_number)
           ▼
     Pattern 2: "Hitachi VSP 360 - Block Storage Array Details"
       • GET /api/v1/fleet/storage-systems/{serial}/storage-pools
       • GET /api/v1/fleet/storage-systems/{serial}/storage-ports
       • GET /api/v1/fleet/storage-systems/{serial}/volumes
       • POST /api/v1/analytics/dbapi.do                    (volume NAA IDs, from VSP 360 Analytics)
       → pools, FC ports, volumes and their relationships
           │  business rules, on save
           ▼
     volume Exports to host disks (server or VMware discovery) with the same NAA
```

The REST calls are made by two MID Server Script Includes:

* [`VSP360Discovery`](servicenow/mid_server/script_includes/VSP360Discovery.js): the VSP 360
  client (token handling, paging, 401 retry) and the mapping to CMDB columns. Plain ES5 with an
  injected HTTP layer, so it is unit-tested under Node.js and reused by the preview tool.
* [`HitachiVSP360Api`](servicenow/mid_server/script_includes/HitachiVSP360Api.js): finds the
  credential, does HTTPS through the MID Server, and returns `{"items": [...]}` to the pattern.

The patterns call them through the custom operation
[`HitachiVSP360Operation`](servicenow/custom_operations/HitachiVSP360Operation.js) and use the
out-of-box *Parse JSON* operation to fill the CMDB tables. Pattern source (NDL) is in
[`servicenow/patterns`](servicenow/patterns).

## Install

Requirements: ServiceNow with ITOM Discovery (tested on the Australia release), a MID Server
that can reach VSP 360 on HTTPS (443), and VSP 360 with a service account.

1. **VSP 360 service account.** In VSP 360 create a service account with view access to the
   block storage devices (an access policy that grants view on the block device type), and note
   its client ID and client secret. Give it read access to VSP 360 Analytics too, so that volumes
   get their NAA IDs for host disk linking.
2. **Import the update set.** In ServiceNow open *System Update Sets > Retrieved Update Sets*,
   import [`update_set/hitachi_vsp360_block_storage_discovery.xml`](update_set), preview and
   commit it. It contains the two patterns, the trigger rule and output configuration that make
   the first pattern start the second for each array, the pattern input parameters, the related
   CI types, the custom operation, its ECC queue authorization policies, the two MID Server
   Script Includes, a business rule that turns the manufacturer, vendor and model names into
   references, and the script include and two business rules that relate volumes to host disks
   by NAA. It does not contain a credential or a schedule.
3. **Credential.** *Discovery > Credentials > New > Basic Auth*: User name = VSP 360 client ID,
   Password = client secret. Optionally give it a credential alias and pass that alias as the
   `CredentialAlias` input below.
4. **Certificate.** If VSP 360 uses a self-signed or private-CA certificate, import it into the
   MID Server's Java truststore (or install a CA-signed certificate on VSP 360).
5. **Schedule.** *Discovery > Discovery Schedules > New*: Discover = **Serverless**, choose the
   MID Server, then add a *Serverless Execution Pattern* = "Hitachi VSP 360 - Block Storage
   Arrays" with `VSP360_address` = your VSP 360 host name or URL (and `CredentialAlias` if you
   used one). Leave *Run child patterns* checked so that the details pattern runs for each array.
   Save and click **Discover now**, or set a run schedule.

Tested on a lab VSP 360 with four registered block arrays: one run created
4 storage servers, 5 storage pools, 48 FC ports, 951 volumes and about 1,000 relationships in
about a minute.

Tested at a second site on VSP 360 1.4 with three arrays and about 2,400 volumes. Across both
sites, after server and VMware discovery had found the hosts, the host disk rules created 232
links from 88 volumes to 224 host disks: disks on 28 ESXi hosts found through vCenter, and Linux
multipath disks.

**Host disk linking needs the hosts discovered too.** Run ServiceNow server discovery for
Linux and Windows hosts, and VMware discovery with a vCenter credential for ESXi hosts. A disk
is linked only when VSP 360 Analytics knows its volume's NAA. Analytics learns NAAs from the
hosts it monitors, so a disk whose volume no monitored host sees stays unlinked (226 Hitachi
disks in the test). Adding those hosts or their vCenter to VSP 360 Analytics closes the gap.

## Check access before you import

`tools/preview.js` runs the same discovery code without ServiceNow and prints what would be
created:

```sh
VSP360_URL=https://vsp360.example.com VSP360_CLIENT_ID=... VSP360_CLIENT_SECRET=... \
  node tools/preview.js            # add --no-volumes, --json, or --insecure for a self-signed cert
```

## Development

```sh
npm test        # unit tests for the VSP 360 client and CMDB mapping (Node.js 20+)
```

If you change the patterns in Pattern Designer, export the update set again and update the NDL
in `servicenow/patterns` so the two stay in step. `tools/build_update_set.py` turns a JSON dump of
the update set's `sys_update_xml` rows into the XML in `update_set/`.

## Background

[docs/method1-review.md](docs/method1-review.md) explains why this uses one VSP 360 endpoint
instead of per-array REST sessions, and how it differs from the generic "Method 1" write-up.

## License

MIT. See [LICENSE](LICENSE). Hitachi, VSP and VSP 360 are trademarks of Hitachi Vantara;
ServiceNow is a trademark of ServiceNow, Inc. This is a community project, not a product of
either company.

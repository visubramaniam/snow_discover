/*
 * Custom operation "HitachiVSP360Operation" (sa_custom_operation), run on the MID Server
 * by the Hitachi VSP 360 discovery patterns. Parameters: call, url, serial, affinity, alias.
 * SPDX-License-Identifier: MIT
 */
var api = new HitachiVSP360Api();
rtrn = api.run($call, $url, $serial, $affinity, $alias);

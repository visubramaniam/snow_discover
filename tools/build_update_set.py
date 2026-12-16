#!/usr/bin/env python3
"""Build a ServiceNow update set XML (unload format) from a JSON dump of
sys_update_set + sys_update_xml rows. Usage: build_update_set.py dump.json out.xml"""
import json, sys, hashlib
from xml.sax.saxutils import escape

d = json.load(open(sys.argv[1]))
s = d['set']
# Stable sys_id for the remote update set record
remote_id = hashlib.md5(('remote:' + s['sys_id']).encode()).hexdigest()

def el(tag, val='', attrs=''):
    val = '' if val is None else str(val)
    return f'<{tag}{attrs}>{escape(val)}</{tag}>' if val != '' else f'<{tag}{attrs}/>'

out = ['<?xml version="1.0" encoding="UTF-8"?>',
       f'<unload unload_date="{s["sys_updated_on"]}">',
       '<sys_remote_update_set action="INSERT_OR_UPDATE">',
       el('application', 'global', ' display_value="Global"'),
       el('application_name', 'Global'), el('application_scope', 'global'),
       el('application_version'), el('collisions'), el('commit_date'), el('deleted'),
       el('description', s['description']), el('inserted'), el('name', s['name']),
       el('origin_sys_id'), el('parent', '', ' display_value=""'), el('release_date'),
       el('remote_base_update_set', '', ' display_value=""'), el('remote_parent_id'),
       el('remote_sys_id', s['sys_id']), el('state', 'loaded'), el('summary'),
       el('sys_class_name', 'sys_remote_update_set'),
       el('sys_created_by', s['sys_created_by']), el('sys_created_on', s['sys_created_on']),
       el('sys_id', remote_id), el('sys_mod_count', '0'),
       el('sys_updated_by', s['sys_updated_by']), el('sys_updated_on', s['sys_updated_on']),
       el('update_set', '', ' display_value=""'), el('update_source', '', ' display_value=""'),
       el('updated'), '</sys_remote_update_set>']
for r in d['rows']:
    out += ['<sys_update_xml action="INSERT_OR_UPDATE">',
            el('action', r['action']),
            el('application', r['application'] or 'global', ' display_value="Global"'),
            el('category', r['category']), el('comments', r['comments']), el('name', r['name']),
            el('payload', r['payload']), el('payload_hash', r['payload_hash']),
            el('remote_update_set', remote_id, f' display_value="{escape(s["name"])}"'),
            el('replace_on_upgrade', r['replace_on_upgrade']),
            el('sys_created_by', r['sys_created_by']), el('sys_created_on', r['sys_created_on']),
            el('sys_id', r['sys_id']), el('sys_mod_count', r['sys_mod_count']),
            el('sys_recorded_at', r['sys_recorded_at']),
            el('sys_updated_by', r['sys_updated_by']), el('sys_updated_on', r['sys_updated_on']),
            el('table', r['table']), el('target_name', r['target_name']), el('type', r['type']),
            el('update_domain', r['update_domain']), el('update_guid', r['update_guid']),
            el('update_guid_history', r['update_guid_history']),
            el('update_set', '', ' display_value=""'), el('view', r['view']),
            '</sys_update_xml>']
out.append('</unload>')
open(sys.argv[2], 'w').write('\n'.join(out) + '\n')
print(len(d['rows']), 'updates written to', sys.argv[2])

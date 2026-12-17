/*
 * Business rule "Hitachi VSP 360 - resolve make and model" (sys_script).
 * Table: cmdb_ci. When: before insert and update. Order: 100.
 * Condition: current.correlation_id.toString().indexOf('vsp360:') == 0
 *
 * The discovery patterns send Manufacturer, Vendor and Model as text. Those are
 * reference fields, so this rule turns the text into references with the
 * platform's MakeAndModelJS (creating the company and model records if needed).
 * An existing Hitachi company record is reused: the first of the names in
 * HITACHI_NAMES found in core_company (matched without regard to case, so
 * "HITACHI" matches "Hitachi") is used before a new one is created.
 * SPDX-License-Identifier: MIT
 */
(function executeRule(current, previous) {
    var HITACHI_NAMES = ['Hitachi', 'Hitachi Vantara', 'Hitachi Vantara LLC', 'Hitachi Data Systems', 'Hitachi, Ltd.'];
    function isSysId(v) { return /^[0-9a-f]{32}$/.test(String(v || '')); }
    function existingMake(name) {
        if (String(name).toLowerCase().indexOf('hitachi') !== 0) { return name; }
        for (var i = 0; i < HITACHI_NAMES.length; i++) {
            var co = new GlideRecord('core_company');
            co.addQuery('name', HITACHI_NAMES[i]);
            co.setLimit(1);
            co.query();
            if (co.next()) { return co.getValue('name'); }
        }
        return name;
    }

    var make = current.getValue('manufacturer');
    var vendor = current.getValue('vendor');
    var model = current.isValidField('model_id') ? current.getValue('model_id') : '';
    var makeName = !isSysId(make) && make ? make : (!isSysId(vendor) && vendor ? vendor : '');
    if (!makeName && !(model && !isSysId(model))) { return; }
    if (!makeName) { makeName = current.manufacturer.getDisplayValue() || 'Hitachi Vantara'; }

    makeName = existingMake(makeName);
    var modelName = model && !isSysId(model) ? model : '';
    var mm = MakeAndModelJS.fromNames(makeName, modelName, 'hardware');
    var makeId = mm.getManufacturerSysID();
    if (makeId) {
        if (!isSysId(make)) { current.setValue('manufacturer', makeId); }
        if (current.isValidField('vendor') && !isSysId(vendor)) { current.setValue('vendor', makeId); }
    }
    if (modelName) {
        var modelId = mm.getModelNameSysID();
        current.setValue('model_id', modelId || '');
    }
})(current, previous);

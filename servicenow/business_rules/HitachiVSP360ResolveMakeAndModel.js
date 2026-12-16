/*
 * Business rule "Hitachi VSP 360 - resolve make and model" (sys_script).
 * Table: cmdb_ci. When: before insert and update. Order: 100.
 * Condition: current.correlation_id.toString().indexOf('vsp360:') == 0
 *
 * The discovery patterns send Manufacturer, Vendor and Model as text. Those are
 * reference fields, so this rule turns the text into references with the
 * platform's MakeAndModelJS (creating the company and model records if needed).
 * SPDX-License-Identifier: MIT
 */
(function executeRule(current, previous) {
    function isSysId(v) { return /^[0-9a-f]{32}$/.test(String(v || '')); }

    var make = current.getValue('manufacturer');
    var vendor = current.getValue('vendor');
    var model = current.isValidField('model_id') ? current.getValue('model_id') : '';
    var makeName = !isSysId(make) && make ? make : (!isSysId(vendor) && vendor ? vendor : '');
    if (!makeName && !(model && !isSysId(model))) { return; }
    if (!makeName) { makeName = current.manufacturer.getDisplayValue() || 'Hitachi Vantara'; }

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

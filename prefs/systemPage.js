// SPDX-License-Identifier: MIT
import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';
import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
    KEY_BATTERY_HIDE_ABOVE_ENABLED,
    KEY_BATTERY_HIDE_ABOVE_THRESHOLD,
    KEY_BATTERY_HIDE_PLUGGED_ENABLED,
    KEY_BATTERY_HIDE_PLUGGED_THRESHOLD,
    KEY_BATTERY_SHOW_LOGO,
    KEY_BATTERY_SHOW_PERCENTAGE,
    KEY_HIDDEN_SYSTEM_ITEMS,
    KEY_SYSTEM_ITEMS_ORDER,
    SYSTEM_ROW_IDS,
    isSystemSpacerId,
} from '../constants.js';
import {
    ReorderController,
    createActionButtonRow,
    createSpinRow,
    createSwitchRow,
    formatElementName,
    reorderArray,
    setStringSetMember,
    stepArrayItem,
} from './rowControls.js';

function systemItemTitle(id) {
    switch (id) {
    case 'PowerToggle':
        return _('Battery Indicator');
    case 'ScreenshotItem':
        return _('Screenshot');
    case 'SettingsItem':
        return _('Settings');
    case 'AirplaneModeItem':
        return _('Airplane Mode');
    case 'DoNotDisturbItem':
        return _('Do Not Disturb');
    case 'LockItem':
        return _('Lock Screen');
    case 'ShutdownItem':
        return _('Power Off Menu');
    default:
        return formatElementName(id);
    }
}

export const SystemPage = GObject.registerClass(
class SystemPage extends Adw.PreferencesPage {
    _init(settings) {
        super._init({
            title: _('System Row'),
            icon_name: 'emblem-system-symbolic',
        });

        this._settings = settings;
        this._signalIds = [];
        this._refreshId = 0;
        this._rows = [];
        this._reorder = new ReorderController();

        this._itemsGroup = new Adw.PreferencesGroup({
            title: _('System Row Items'),
            description: _('Show, hide, and reorder system-row controls. Add flexible spacers to push controls to either side.'),
        });
        this.add(this._itemsGroup);

        this._buildBatteryGroup();
        this._buildResetGroup();

        for (const key of [KEY_SYSTEM_ITEMS_ORDER, KEY_HIDDEN_SYSTEM_ITEMS]) {
            this._signalIds.push(
                this._settings.connect(`changed::${key}`, () => this._scheduleRefresh()));
        }

        this._renderItems();
    }

    _buildBatteryGroup() {
        const batteryGroup = new Adw.PreferencesGroup({
            title: _('Battery Indicator'),
            description: _('Control the battery icon and percentage shown in the system row.'),
        });
        this.add(batteryGroup);

        const showPercentageRow = createSwitchRow(
            this._settings,
            _('Show Percentage'),
            _('Show the battery percentage beside the icon'),
            KEY_BATTERY_SHOW_PERCENTAGE);
        batteryGroup.add(showPercentageRow);

        batteryGroup.add(createSwitchRow(
            this._settings,
            _('Show Battery Logo'),
            _('Show the battery icon'),
            KEY_BATTERY_SHOW_LOGO));

        const hideAboveRow = createSwitchRow(
            this._settings,
            _('Hide Percentage at Battery Level'),
            _('Hide the percentage at or above the selected level'),
            KEY_BATTERY_HIDE_ABOVE_ENABLED);
        batteryGroup.add(hideAboveRow);

        const hideAboveThresholdRow = createSpinRow(
            this._settings,
            _('Battery Level Threshold'),
            _('Percentage (0–100%)'),
            KEY_BATTERY_HIDE_ABOVE_THRESHOLD, 0, 100);
        batteryGroup.add(hideAboveThresholdRow);

        const hidePluggedRow = createSwitchRow(
            this._settings,
            _('Hide Percentage When Plugged In'),
            _('Hide at or above the selected level while charging or fully charged'),
            KEY_BATTERY_HIDE_PLUGGED_ENABLED);
        batteryGroup.add(hidePluggedRow);

        const hidePluggedThresholdRow = createSpinRow(
            this._settings,
            _('Plugged-In Level Threshold'),
            _('Percentage (0–100%)'),
            KEY_BATTERY_HIDE_PLUGGED_THRESHOLD, 0, 100);
        batteryGroup.add(hidePluggedThresholdRow);

        const syncSensitivity = () => {
            const pctOn = showPercentageRow.active;
            hideAboveRow.sensitive = pctOn;
            hideAboveThresholdRow.sensitive = pctOn && hideAboveRow.active;
            hidePluggedRow.sensitive = pctOn;
            hidePluggedThresholdRow.sensitive = pctOn && hidePluggedRow.active;
        };
        showPercentageRow.connect('notify::active', syncSensitivity);
        hideAboveRow.connect('notify::active', syncSensitivity);
        hidePluggedRow.connect('notify::active', syncSensitivity);
        syncSensitivity();
    }

    _buildResetGroup() {
        const resetGroup = new Adw.PreferencesGroup();
        resetGroup.add(createActionButtonRow(
            _('Reset System Row'),
            _('Restore default system-row controls, spacers, and battery indicator options'),
            _('Reset'),
            () => this._reset()));
        this.add(resetGroup);
    }

    _getItemIds() {
        const saved = this._settings.get_strv(KEY_SYSTEM_ITEMS_ORDER);
        const ids = [];
        for (let id of saved) {
            if (id === 'FlexibleSpacer')
                id = 'FlexibleSpacer#1';
            if ((SYSTEM_ROW_IDS.includes(id) || isSystemSpacerId(id)) &&
                !ids.includes(id))
                ids.push(id);
        }
        for (const id of SYSTEM_ROW_IDS) {
            if (!ids.includes(id))
                ids.push(id);
        }
        if (ids.length !== saved.length || ids.some((id, i) => id !== saved[i]))
            this._settings.set_strv(KEY_SYSTEM_ITEMS_ORDER, ids);
        return ids;
    }

    _updateOrder(nextOrder) {
        if (!nextOrder || !this._settings)
            return;
        this._settings.set_strv(KEY_SYSTEM_ITEMS_ORDER, nextOrder);
        this._scheduleRefresh();
    }

    _addSpacer() {
        const ids = this._getItemIds();
        let num = 1;
        while (ids.includes(`FlexibleSpacer#${num}`))
            num++;
        let insertAt = ids.indexOf('LockItem');
        if (insertAt < 0)
            insertAt = ids.length;
        ids.splice(insertAt, 0, `FlexibleSpacer#${num}`);
        this._updateOrder(ids);
    }

    _renderItems() {
        for (const row of this._rows)
            this._itemsGroup.remove(row);
        this._rows = [];

        const ids = this._getItemIds();
        const hidden = new Set(this._settings.get_strv(KEY_HIDDEN_SYSTEM_ITEMS));

        ids.forEach((id, index) => {
            const isSpacer = isSystemSpacerId(id);
            const spacerNum = isSpacer ? id.split('#')[1] : null;
            const row = new Adw.ActionRow({
                title: isSpacer
                    ? `${_('Flexible Spacer')} ${spacerNum}`
                    : systemItemTitle(id),
                subtitle: isSpacer
                    ? _('Moves following controls to the other side')
                    : id,
            });

            this._reorder.attach(
                row,
                id,
                index,
                ids.length,
                (src, dst, after) => this._updateOrder(
                    reorderArray(this._getItemIds(), src, dst, after)),
                (itemId, delta) => this._updateOrder(
                    stepArrayItem(this._getItemIds(), itemId, delta)));

            if (isSpacer) {
                const removeBtn = new Gtk.Button({
                    icon_name: 'list-remove-symbolic',
                    tooltip_text: _('Remove spacer'),
                    valign: Gtk.Align.CENTER,
                    css_classes: ['flat'],
                });
                removeBtn.connect('clicked', () => {
                    const next = this._getItemIds().filter(item => item !== id);
                    this._updateOrder(next);
                });
                row.add_suffix(removeBtn);
            } else {
                const sw = new Gtk.Switch({
                    active: !hidden.has(id),
                    valign: Gtk.Align.CENTER,
                    tooltip_text: _('Show in the system row'),
                });
                sw.connect('notify::active', () => {
                    if (this._settings)
                        setStringSetMember(this._settings, KEY_HIDDEN_SYSTEM_ITEMS, id, !sw.active);
                });
                row.add_suffix(sw);
                row.activatable_widget = sw;
            }

            this._itemsGroup.add(row);
            this._rows.push(row);
        });

        const addRow = createActionButtonRow(
            _('Add Flexible Spacer'),
            _('Add another divider to move controls between sides'),
            _('Add'),
            () => this._addSpacer());
        this._itemsGroup.add(addRow);
        this._rows.push(addRow);

        this._reorder.restoreFocus(this._rows);
    }

    _scheduleRefresh() {
        if (this._refreshId)
            return;
        this._refreshId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._refreshId = 0;
            if (this._settings)
                this._renderItems();
            return GLib.SOURCE_REMOVE;
        });
    }

    _reset() {
        if (!this._settings)
            return;
        for (const key of [
            KEY_SYSTEM_ITEMS_ORDER,
            KEY_HIDDEN_SYSTEM_ITEMS,
            KEY_BATTERY_SHOW_PERCENTAGE,
            KEY_BATTERY_SHOW_LOGO,
            KEY_BATTERY_HIDE_ABOVE_ENABLED,
            KEY_BATTERY_HIDE_ABOVE_THRESHOLD,
            KEY_BATTERY_HIDE_PLUGGED_ENABLED,
            KEY_BATTERY_HIDE_PLUGGED_THRESHOLD,
        ])
            this._settings.reset(key);

        this._scheduleRefresh();
    }

    vfunc_unroot() {
        if (this._refreshId) {
            GLib.Source.remove(this._refreshId);
            this._refreshId = 0;
        }
        if (this._settings) {
            for (const id of this._signalIds)
                this._settings.disconnect(id);
            this._signalIds = [];
            this._settings = null;
        }
        this._reorder?.destroy();
        this._reorder = null;
        this._rows = [];
        super.vfunc_unroot();
    }
});

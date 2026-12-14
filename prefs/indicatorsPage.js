// SPDX-License-Identifier: MIT
import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';
import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
    KEY_AVAILABLE_INDICATORS,
    KEY_DISABLED_INDICATORS,
    KEY_INDICATOR_ORDER,
    KEY_SPLIT_NETWORK_INDICATOR,
} from '../constants.js';
import {
    ReorderController,
    createActionButtonRow,
    createSwitchRow,
    formatElementName,
    reorderArray,
    setStringSetMember,
    stepArrayItem,
} from './rowControls.js';

export const IndicatorsPage = GObject.registerClass(
class IndicatorsPage extends Adw.PreferencesPage {
    _init(settings) {
        super._init({
            title: _('Indicators'),
            icon_name: 'view-more-symbolic',
        });

        this._settings = settings;
        this._signalIds = [];
        this._refreshId = 0;
        this._rows = [];
        this._reorder = new ReorderController();

        this._indicatorsGroup = new Adw.PreferencesGroup({
            title: _('Quick Settings Indicators'),
            description: _('Reorder and enable or disable indicators shown on the ' +
                'top bar quick settings button, including indicators added by extensions.'),
        });
        this.add(this._indicatorsGroup);

        this._buildOptionsGroup();

        for (const key of [KEY_AVAILABLE_INDICATORS, KEY_INDICATOR_ORDER]) {
            this._signalIds.push(
                this._settings.connect(`changed::${key}`, () => this._scheduleRefresh()));
        }

        this._renderIndicators();
    }

    _buildOptionsGroup() {
        const group = new Adw.PreferencesGroup({
            title: _('Options'),
        });
        this.add(group);

        group.add(createSwitchRow(
            this._settings,
            _('Split Network Indicator'),
            _('Separate the primary network icon and VPN icon so they can be reordered or disabled independently'),
            KEY_SPLIT_NETWORK_INDICATOR));
    }

    _getIndicatorIds() {
        const order = this._settings.get_strv(KEY_INDICATOR_ORDER);
        const available = this._settings.get_value(KEY_AVAILABLE_INDICATORS).deep_unpack();
        const availableIds = Object.keys(available);

        const ids = availableIds.length > 0
            ? order.filter(id => id in available)
            : [...order];

        const seen = new Set(ids);
        for (const id of availableIds) {
            if (!seen.has(id))
                ids.push(id);
        }

        return ids;
    }

    _updateOrder(nextOrder) {
        if (!nextOrder || !this._settings)
            return;
        this._settings.set_strv(KEY_INDICATOR_ORDER, nextOrder);
        this._scheduleRefresh();
    }

    _renderIndicators() {
        for (const row of this._rows)
            this._indicatorsGroup.remove(row);
        this._rows = [];

        const ids = this._getIndicatorIds();
        const disabled = new Set(this._settings.get_strv(KEY_DISABLED_INDICATORS));
        const available = this._settings.get_value(KEY_AVAILABLE_INDICATORS).deep_unpack();

        if (ids.length === 0) {
            const emptyRow = new Adw.ActionRow({
                title: _('No indicators detected yet'),
                subtitle: _('Enable the extension to populate available quick settings indicators'),
            });
            this._indicatorsGroup.add(emptyRow);
            this._rows.push(emptyRow);
        }

        ids.forEach((id, index) => {
            const title = available[id] || formatElementName(id);
            const row = new Adw.ActionRow({
                title,
                subtitle: id,
            });

            this._reorder.attach(
                row,
                id,
                index,
                ids.length,
                (src, dst, after) => this._updateOrder(
                    reorderArray(this._getIndicatorIds(), src, dst, after)),
                (itemId, delta) => this._updateOrder(
                    stepArrayItem(this._getIndicatorIds(), itemId, delta)));

            const sw = new Gtk.Switch({
                active: !disabled.has(id),
                valign: Gtk.Align.CENTER,
                tooltip_text: _('Show indicator on the quick settings button'),
            });
            sw.connect('notify::active', () => {
                if (this._settings)
                    setStringSetMember(this._settings, KEY_DISABLED_INDICATORS, id, !sw.active);
            });
            row.add_suffix(sw);
            row.activatable_widget = sw;

            this._indicatorsGroup.add(row);
            this._rows.push(row);
        });

        const resetRow = createActionButtonRow(
            _('Reset to Default'),
            _('Restore default indicator order and visibility'),
            _('Reset'),
            () => this._reset());
        this._indicatorsGroup.add(resetRow);
        this._rows.push(resetRow);

        this._reorder.restoreFocus(this._rows);
    }

    _scheduleRefresh() {
        if (this._refreshId)
            return;
        this._refreshId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._refreshId = 0;
            if (this._settings)
                this._renderIndicators();
            return GLib.SOURCE_REMOVE;
        });
    }

    _reset() {
        if (!this._settings)
            return;
        const available = this._settings.get_value(KEY_AVAILABLE_INDICATORS).deep_unpack();
        const availableIds = Object.keys(available);
        if (availableIds.length > 0)
            this._settings.set_strv(KEY_INDICATOR_ORDER, availableIds);
        else
            this._settings.reset(KEY_INDICATOR_ORDER);

        this._settings.reset(KEY_DISABLED_INDICATORS);
        this._settings.reset(KEY_SPLIT_NETWORK_INDICATOR);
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

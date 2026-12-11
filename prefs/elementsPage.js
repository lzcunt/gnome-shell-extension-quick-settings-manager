// SPDX-License-Identifier: MIT
import Adw from 'gi://Adw';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';
import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
    DEFAULT_ELEMENT_ORDER,
    KEY_AVAILABLE,
    KEY_AVATAR_SIZE,
    KEY_DISABLED,
    KEY_HIDDEN,
    KEY_ORDER,
    KEY_TEXT_SIZE,
    KEY_TYPES,
    KEY_USER_WIDGET_ENABLED,
    KIND_OTHER,
    KIND_SLIDER,
    KIND_TILE,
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

const STATE_VISIBLE = 0;
const STATE_HIDDEN = 1;
const STATE_DISABLED = 2;

export const ElementsPage = GObject.registerClass(
class ElementsPage extends Adw.PreferencesPage {
    _init(settings) {
        super._init({
            title: _('Quick Settings Elements'),
            icon_name: 'view-grid-symbolic',
        });

        this._settings = settings;
        this._signalIds = [];
        this._refreshId = 0;
        this._rows = [];
        this._reorder = new ReorderController();

        this._elementsGroup = new Adw.PreferencesGroup({
            title: _('Quick Settings Elements'),
            description: _('Drag rows or use the arrows to reorder. Tiles can be ' +
                'Visible, Hidden (revealed by the Show more button), or Disabled ' +
                '(never shown). Switches fully hide other elements; the user ' +
                'avatar has a separate visibility toggle.'),
        });
        this.add(this._elementsGroup);

        this._buildUserWidgetGroup();

        for (const key of [KEY_AVAILABLE, KEY_ORDER, KEY_TYPES]) {
            this._signalIds.push(
                this._settings.connect(`changed::${key}`, () => this._scheduleRefresh()));
        }

        this._renderElements();
    }

    _buildUserWidgetGroup() {
        const group = new Adw.PreferencesGroup({
            title: _('User Widget'),
            description: _('Appearance of the avatar row in the quick settings menu'),
        });
        this.add(group);

        group.add(createSwitchRow(
            this._settings,
            _('Show User Widget'),
            _('Show the user avatar and name row'),
            KEY_USER_WIDGET_ENABLED));
        group.add(createSpinRow(
            this._settings,
            _('Profile Picture Size'),
            _('Size of the avatar picture in pixels'),
            KEY_AVATAR_SIZE, 16, 256));
        group.add(createSpinRow(
            this._settings,
            _('Text Size'),
            _('Size of the user name text in pixels'),
            KEY_TEXT_SIZE, 8, 64));
    }

    _kindOf(id, types) {
        const kind = types[id];
        if (kind === KIND_TILE || kind === KIND_SLIDER || kind === KIND_OTHER)
            return kind;
        if (id === 'SystemItem' || id === 'BackgroundAppsToggle' || id === 'UserWidget')
            return KIND_OTHER;
        if (id === 'BrightnessItem' || id.endsWith('Slider'))
            return KIND_SLIDER;
        return KIND_TILE;
    }

    _getElementIds() {
        const order = this._settings.get_strv(KEY_ORDER);
        const available = this._settings.get_value(KEY_AVAILABLE).deep_unpack();
        const availableIds = Object.keys(available);

        const ids = availableIds.length > 0
            ? order.filter(id => id in available)
            : [...order];

        if (!ids.includes('UserWidget'))
            ids.unshift('UserWidget');

        const seen = new Set(ids);
        for (const id of availableIds) {
            if (!seen.has(id))
                ids.push(id);
        }

        if (ids.length === 0)
            ids.push(...DEFAULT_ELEMENT_ORDER);

        return ids;
    }

    _updateOrder(nextOrder) {
        if (!nextOrder || !this._settings)
            return;
        this._settings.set_strv(KEY_ORDER, nextOrder);
        this._scheduleRefresh();
    }

    _setTileState(id, state) {
        if (!this._settings)
            return;
        const hidden = new Set(this._settings.get_strv(KEY_HIDDEN));
        const disabled = new Set(this._settings.get_strv(KEY_DISABLED));
        hidden.delete(id);
        disabled.delete(id);

        if (state === STATE_HIDDEN)
            hidden.add(id);
        else if (state === STATE_DISABLED)
            disabled.add(id);

        this._settings.set_strv(KEY_HIDDEN, [...hidden]);
        this._settings.set_strv(KEY_DISABLED, [...disabled]);
    }

    _renderElements() {
        for (const row of this._rows)
            this._elementsGroup.remove(row);
        this._rows = [];

        const ids = this._getElementIds();
        const hidden = new Set(this._settings.get_strv(KEY_HIDDEN));
        const disabled = new Set(this._settings.get_strv(KEY_DISABLED));
        const available = this._settings.get_value(KEY_AVAILABLE).deep_unpack();
        const types = this._settings.get_value(KEY_TYPES).deep_unpack();

        ids.forEach((id, index) => {
            const title = available[id] || formatElementName(id);
            const kind = this._kindOf(id, types);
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
                    reorderArray(this._getElementIds(), src, dst, after)),
                (itemId, delta) => this._updateOrder(
                    stepArrayItem(this._getElementIds(), itemId, delta)));

            if (kind === KIND_TILE) {
                const state = disabled.has(id) ? STATE_DISABLED
                    : (hidden.has(id) ? STATE_HIDDEN : STATE_VISIBLE);
                const dropDown = new Gtk.DropDown({
                    model: Gtk.StringList.new([
                        _('Visible'),
                        _('Hidden'),
                        _('Disabled'),
                    ]),
                    selected: state,
                    valign: Gtk.Align.CENTER,
                    tooltip_text: _('Visible: always shown. Hidden: revealed by Show more. Disabled: never shown.'),
                });
                dropDown.connect('notify::selected', dd => this._setTileState(id, dd.selected));
                row.add_suffix(dropDown);
                row.activatable_widget = dropDown;
            } else if (id !== 'UserWidget') {
                const sw = new Gtk.Switch({
                    active: !hidden.has(id),
                    valign: Gtk.Align.CENTER,
                    tooltip_text: _('Show in quick settings'),
                });
                sw.connect('notify::active', () => {
                    if (this._settings)
                        setStringSetMember(this._settings, KEY_HIDDEN, id, !sw.active);
                });
                row.add_suffix(sw);
                row.activatable_widget = sw;
            }

            this._elementsGroup.add(row);
            this._rows.push(row);
        });

        const resetRow = createActionButtonRow(
            _('Reset to Default'),
            _('Restore default element order and visibility (keeps User Widget settings)'),
            _('Reset'),
            () => this._reset());
        this._elementsGroup.add(resetRow);
        this._rows.push(resetRow);

        this._reorder.restoreFocus(this._rows);
    }

    // Defer row rebuilds to idle so signal handlers ('drop', 'clicked') finish
    // before their source widgets are removed from the group.
    _scheduleRefresh() {
        if (this._refreshId)
            return;
        this._refreshId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._refreshId = 0;
            if (this._settings)
                this._renderElements();
            return GLib.SOURCE_REMOVE;
        });
    }

    _reset() {
        if (!this._settings)
            return;
        const available = this._settings.get_value(KEY_AVAILABLE).deep_unpack();
        const availableIds = Object.keys(available).filter(id => id !== 'UserWidget');
        const defaultOrder = availableIds.length > 0
            ? ['UserWidget', ...availableIds]
            : [...DEFAULT_ELEMENT_ORDER];

        this._settings.set_strv(KEY_ORDER, defaultOrder);
        this._settings.reset(KEY_HIDDEN);
        this._settings.reset(KEY_DISABLED);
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

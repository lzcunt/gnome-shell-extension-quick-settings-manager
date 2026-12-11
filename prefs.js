// SPDX-License-Identifier: MIT
import {ExtensionPreferences, gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';

const KEY_ORDER = 'element-order';
const KEY_HIDDEN = 'hidden-elements';
const KEY_AVAILABLE = 'available-elements';
const KEY_DISABLED = 'disabled-elements';
const KEY_TYPES = 'element-types';
const KEY_AVATAR_SIZE = 'user-widget-avatar-size';
const KEY_TEXT_SIZE = 'user-widget-text-size';
const KEY_USER_WIDGET_ENABLED = 'user-widget-enabled';
const KEY_SYSTEM_ITEMS_ORDER = 'system-items-order';
const KEY_HIDDEN_SYSTEM_ITEMS = 'hidden-system-items';
const KEY_BATTERY_SHOW_PERCENTAGE = 'battery-show-percentage';
const KEY_BATTERY_SHOW_LOGO = 'battery-show-logo';
const KEY_BATTERY_HIDE_ABOVE_ENABLED = 'battery-hide-above-enabled';
const KEY_BATTERY_HIDE_ABOVE_THRESHOLD = 'battery-hide-above-threshold';
const KEY_BATTERY_HIDE_PLUGGED_ENABLED = 'battery-hide-plugged-enabled';
const KEY_BATTERY_HIDE_PLUGGED_THRESHOLD = 'battery-hide-plugged-threshold';

const SYSTEM_ITEM_IDS = [
    'PowerToggle',
    'ScreenshotItem',
    'SettingsItem',
    'AirplaneModeItem',
    'LockItem',
    'ShutdownItem',
];

const DEFAULT_ELEMENT_ORDER = [
    'UserWidget',
    'NMToggle',
    'BluetoothToggle',
    'BrightnessItem',
    'StreamSlider',
    'NightLightToggle',
    'RotationToggle',
    'RfkillToggle',
    'DarkModeToggle',
    'DoNotDisturbToggle',
    'PowerProfilesToggle',
    'KeyboardBrightnessToggle',
];

const STATE_VISIBLE = 0;
const STATE_HIDDEN = 1;
const STATE_DISABLED = 2;

const KIND_TILE = 'tile';
const KIND_SLIDER = 'slider';
const KIND_OTHER = 'other';

const DROP_CSS = `
    .qsm-drop-target { background-color: rgba(53, 132, 228, 0.25); }
    .qsm-drop-before { box-shadow: inset 0 2px 0 0 #3584e4; }
    .qsm-drop-after { box-shadow: inset 0 -2px 0 0 #3584e4; }
`;

const isSystemSpacerId = id => /^FlexibleSpacer#\d+$/.test(id);

function formatElementName(id) {
    return id
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .replace(/([a-z\d])([A-Z])/g, '$1 $2')
        .replace(/^./, c => c.toUpperCase())
        .trim();
}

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
    case 'LockItem':
        return _('Lock Screen');
    case 'ShutdownItem':
        return _('Power Off Menu');
    default:
        return formatElementName(id);
    }
}

function reorderArray(items, sourceId, targetId, placeAfter) {
    if (sourceId === targetId)
        return null;
    const list = [...items];
    const srcIdx = list.indexOf(sourceId);
    if (srcIdx < 0 || !list.includes(targetId))
        return null;

    list.splice(srcIdx, 1);
    let dstIdx = list.indexOf(targetId);
    if (placeAfter)
        dstIdx++;
    list.splice(dstIdx, 0, sourceId);
    return list;
}

function stepArrayItem(items, id, delta) {
    const list = [...items];
    const index = list.indexOf(id);
    const dest = index + delta;
    if (index < 0 || dest < 0 || dest >= list.length)
        return null;

    list.splice(index, 1);
    list.splice(dest, 0, id);
    return list;
}

export default class QuickSettingsManagerPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        this._settings = this.getSettings();
        this._settingsHandlers = [];
        this._elementsRefreshId = 0;
        this._systemRefreshId = 0;
        this._dragState = null;
        this._pendingFocus = null;
        this._elementRows = [];
        this._systemItemRows = [];

        window.set_default_size(680, 760);
        window.connect('close-request', () => {
            this._cleanup();
            return false;
        });

        this._ensureCss();
        this._buildElementsPage(window);
        this._buildSystemPage(window);

        for (const key of [KEY_AVAILABLE, KEY_ORDER, KEY_TYPES])
            this._connectSetting(key, () => this._scheduleElementsRefresh());

        for (const key of [KEY_SYSTEM_ITEMS_ORDER, KEY_HIDDEN_SYSTEM_ITEMS])
            this._connectSetting(key, () => this._scheduleSystemRefresh());

        this._renderElements();
        this._renderSystemItems();
    }

    _buildElementsPage(window) {
        const page = new Adw.PreferencesPage({
            title: _('Quick Settings Elements'),
            icon_name: 'view-grid-symbolic',
        });
        window.add(page);

        this._elementsGroup = new Adw.PreferencesGroup({
            title: _('Quick Settings Elements'),
            description: _('Drag rows or use the arrows to reorder. Tiles can be ' +
                'Visible, Hidden (revealed by the Show more button), or Disabled ' +
                '(never shown). Switches fully hide other elements; the user ' +
                'avatar has a separate visibility toggle.'),
        });
        page.add(this._elementsGroup);

        const userWidgetGroup = new Adw.PreferencesGroup({
            title: _('User Widget'),
            description: _('Appearance of the avatar row in the quick settings menu'),
        });
        page.add(userWidgetGroup);

        userWidgetGroup.add(this._createSwitchRow(
            _('Show User Widget'),
            _('Show the user avatar and name row'),
            KEY_USER_WIDGET_ENABLED));
        userWidgetGroup.add(this._createSpinRow(
            _('Profile Picture Size'),
            _('Size of the avatar picture in pixels'),
            KEY_AVATAR_SIZE, 16, 256));
        userWidgetGroup.add(this._createSpinRow(
            _('Text Size'),
            _('Size of the user name text in pixels'),
            KEY_TEXT_SIZE, 8, 64));
    }

    _buildSystemPage(window) {
        const page = new Adw.PreferencesPage({
            title: _('System Row Items'),
            icon_name: 'emblem-system-symbolic',
        });
        window.add(page);

        this._systemItemsGroup = new Adw.PreferencesGroup({
            title: _('System Row Items'),
            description: _('Show, hide, and reorder system-row controls. Add flexible spacers to push controls to either side.'),
        });
        page.add(this._systemItemsGroup);

        const batteryGroup = new Adw.PreferencesGroup({
            title: _('Battery Indicator'),
            description: _('Control the battery icon and percentage shown in the system row.'),
        });
        page.add(batteryGroup);

        const showPercentageRow = this._createSwitchRow(
            _('Show Percentage'),
            _('Show the battery percentage beside the icon'),
            KEY_BATTERY_SHOW_PERCENTAGE);
        batteryGroup.add(showPercentageRow);

        batteryGroup.add(this._createSwitchRow(
            _('Show Battery Logo'),
            _('Show the battery icon'),
            KEY_BATTERY_SHOW_LOGO));

        const hideAboveRow = this._createSwitchRow(
            _('Hide Percentage at Battery Level'),
            _('Hide the percentage at or above the selected level'),
            KEY_BATTERY_HIDE_ABOVE_ENABLED);
        batteryGroup.add(hideAboveRow);

        const hideAboveThresholdRow = this._createSpinRow(
            _('Battery Level Threshold'),
            _('Percentage (0–100%)'),
            KEY_BATTERY_HIDE_ABOVE_THRESHOLD, 0, 100);
        batteryGroup.add(hideAboveThresholdRow);

        const hidePluggedRow = this._createSwitchRow(
            _('Hide Percentage When Plugged In'),
            _('Hide at or above the selected level while charging or fully charged'),
            KEY_BATTERY_HIDE_PLUGGED_ENABLED);
        batteryGroup.add(hidePluggedRow);

        const hidePluggedThresholdRow = this._createSpinRow(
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

        const resetGroup = new Adw.PreferencesGroup();
        resetGroup.add(this._createActionButtonRow(
            _('Reset System Row'),
            _('Restore default system-row controls, spacers, and battery indicator options'),
            _('Reset'),
            () => this._resetSystemRow()));
        page.add(resetGroup);
    }

    _createSwitchRow(title, subtitle, key) {
        const row = new Adw.SwitchRow({title, subtitle});
        this._settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    _createSpinRow(title, subtitle, key, lower, upper) {
        const row = new Adw.SpinRow({
            title,
            subtitle,
            digits: 0,
            adjustment: new Gtk.Adjustment({
                lower,
                upper,
                step_increment: 1,
                page_increment: 10,
            }),
        });
        this._settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
        return row;
    }

    _createActionButtonRow(title, subtitle, buttonLabel, onClicked) {
        const row = new Adw.ActionRow({title, subtitle});
        const button = new Gtk.Button({
            label: buttonLabel,
            valign: Gtk.Align.CENTER,
        });
        button.connect('clicked', onClicked);
        row.add_suffix(button);
        row.activatable_widget = button;
        return row;
    }

    _ensureCss() {
        this._cssDisplay = Gdk.Display.get_default();
        if (!this._cssDisplay)
            return;

        const provider = new Gtk.CssProvider();
        provider.load_from_string(DROP_CSS);
        Gtk.StyleContext.add_provider_for_display(
            this._cssDisplay, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
        this._cssProvider = provider;
    }

    _dragHandleIcon() {
        if (!this._handleIcon) {
            const display = Gdk.Display.get_default();
            const theme = display ? Gtk.IconTheme.get_for_display(display) : null;
            this._handleIcon = theme?.has_icon('list-drag-handle-symbolic')
                ? 'list-drag-handle-symbolic'
                : 'open-menu-symbolic';
        }
        return this._handleIcon;
    }

    _unpackDict(key) {
        try {
            return this._settings.get_value(key).deep_unpack() ?? {};
        } catch {
            return {};
        }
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
        const available = this._unpackDict(KEY_AVAILABLE);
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

    _getSystemItemIds() {
        const saved = this._settings.get_strv(KEY_SYSTEM_ITEMS_ORDER);
        const ids = [];
        for (let id of saved) {
            if (id === 'FlexibleSpacer')
                id = 'FlexibleSpacer#1';
            if ((SYSTEM_ITEM_IDS.includes(id) || isSystemSpacerId(id)) &&
                !ids.includes(id))
                ids.push(id);
        }
        for (const id of SYSTEM_ITEM_IDS) {
            if (!ids.includes(id))
                ids.push(id);
        }
        if (ids.length !== saved.length || ids.some((id, i) => id !== saved[i]))
            this._settings.set_strv(KEY_SYSTEM_ITEMS_ORDER, ids);
        return ids;
    }

    _coerceDropValue(value) {
        if (typeof value === 'string')
            return value;
        if (typeof value?.unpack === 'function') {
            const inner = value.unpack();
            return typeof inner === 'string' ? inner : null;
        }
        if (typeof value?.get_string === 'function')
            return value.get_string();
        return null;
    }

    _attachReorderControls(row, scope, id, index, total, onDrop, onMove) {
        row.add_prefix(new Gtk.Image({icon_name: this._dragHandleIcon()}));

        const dragSource = new Gtk.DragSource({actions: Gdk.DragAction.MOVE});
        dragSource.connect('prepare', () => Gdk.ContentProvider.new_for_value(id));
        dragSource.connect('drag-begin', () => {
            this._dragState = {scope, id};
        });
        dragSource.connect('drag-end', () => {
            this._dragState = null;
        });
        dragSource.connect('drag-cancel', () => {
            this._dragState = null;
            return false;
        });
        row.add_controller(dragSource);

        const clearHighlight = () => {
            row.remove_css_class('qsm-drop-target');
            row.remove_css_class('qsm-drop-before');
            row.remove_css_class('qsm-drop-after');
        };
        const isLowerHalf = y => y >= row.get_height() / 2;

        const dropTarget = Gtk.DropTarget.new(GObject.TYPE_STRING, Gdk.DragAction.MOVE);
        dropTarget.connect('accept', (_dt, drop) =>
            Boolean(drop.get_drag()) &&
            this._dragState?.scope === scope &&
            this._dragState.id !== id);
        dropTarget.connect('enter', () => {
            row.add_css_class('qsm-drop-target');
            return Gdk.DragAction.MOVE;
        });
        dropTarget.connect('motion', (_dt, _x, y) => {
            row.remove_css_class('qsm-drop-before');
            row.remove_css_class('qsm-drop-after');
            row.add_css_class(isLowerHalf(y) ? 'qsm-drop-after' : 'qsm-drop-before');
            return Gdk.DragAction.MOVE;
        });
        dropTarget.connect('leave', clearHighlight);
        dropTarget.connect('drop', (_dt, value, _x, y) => {
            clearHighlight();
            const sourceId = this._coerceDropValue(value) ?? this._dragState?.id;
            if (sourceId && sourceId !== id)
                onDrop(sourceId, id, isLowerHalf(y));
            return true;
        });
        row.add_controller(dropTarget);

        const upBtn = new Gtk.Button({
            icon_name: 'pan-up-symbolic',
            tooltip_text: _('Move up'),
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
            sensitive: index > 0,
        });
        upBtn.connect('clicked', () => {
            this._pendingFocus = {scope, id, dir: 'up'};
            onMove(id, -1);
        });
        row.add_suffix(upBtn);

        const downBtn = new Gtk.Button({
            icon_name: 'pan-down-symbolic',
            tooltip_text: _('Move down'),
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
            sensitive: index < total - 1,
        });
        downBtn.connect('clicked', () => {
            this._pendingFocus = {scope, id, dir: 'down'};
            onMove(id, 1);
        });
        row.add_suffix(downBtn);

        row._itemId = id;
        row._upBtn = upBtn;
        row._downBtn = downBtn;
    }

    _restorePendingFocus(scope, rows) {
        if (this._pendingFocus?.scope !== scope)
            return;

        const {id, dir} = this._pendingFocus;
        this._pendingFocus = null;
        const targetRow = rows.find(r => r._itemId === id);
        if (!targetRow)
            return;

        const preferred = dir === 'up' ? targetRow._upBtn : targetRow._downBtn;
        const fallback = dir === 'up' ? targetRow._downBtn : targetRow._upBtn;
        (preferred?.sensitive ? preferred : fallback)?.grab_focus();
    }

    _renderElements() {
        for (const row of this._elementRows)
            this._elementsGroup.remove(row);
        this._elementRows = [];

        const ids = this._getElementIds();
        const hidden = new Set(this._settings.get_strv(KEY_HIDDEN));
        const disabled = new Set(this._settings.get_strv(KEY_DISABLED));
        const available = this._unpackDict(KEY_AVAILABLE);
        const types = this._unpackDict(KEY_TYPES);

        ids.forEach((id, index) => {
            const title = available[id] || formatElementName(id);
            const kind = this._kindOf(id, types);
            const row = new Adw.ActionRow({
                title,
                subtitle: id,
            });

            this._attachReorderControls(
                row,
                'elements',
                id,
                index,
                ids.length,
                (src, dst, after) => this._updateElementOrder(
                    reorderArray(this._getElementIds(), src, dst, after)),
                (itemId, delta) => this._updateElementOrder(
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
                sw.connect('notify::active', () => this._setStringSetMember(KEY_HIDDEN, id, !sw.active));
                row.add_suffix(sw);
                row.activatable_widget = sw;
            }

            this._elementsGroup.add(row);
            this._elementRows.push(row);
        });

        const resetRow = this._createActionButtonRow(
            _('Reset to Default'),
            _('Restore default element order and visibility (keeps User Widget settings)'),
            _('Reset'),
            () => this._resetElements());
        this._elementsGroup.add(resetRow);
        this._elementRows.push(resetRow);

        this._restorePendingFocus('elements', this._elementRows);
    }

    _renderSystemItems() {
        for (const row of this._systemItemRows)
            this._systemItemsGroup.remove(row);
        this._systemItemRows = [];

        const ids = this._getSystemItemIds();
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

            this._attachReorderControls(
                row,
                'system',
                id,
                index,
                ids.length,
                (src, dst, after) => this._updateSystemOrder(
                    reorderArray(this._getSystemItemIds(), src, dst, after)),
                (itemId, delta) => this._updateSystemOrder(
                    stepArrayItem(this._getSystemItemIds(), itemId, delta)));

            if (isSpacer) {
                const removeBtn = new Gtk.Button({
                    icon_name: 'list-remove-symbolic',
                    tooltip_text: _('Remove spacer'),
                    valign: Gtk.Align.CENTER,
                    css_classes: ['flat'],
                });
                removeBtn.connect('clicked', () => {
                    const next = this._getSystemItemIds().filter(item => item !== id);
                    this._updateSystemOrder(next);
                });
                row.add_suffix(removeBtn);
            } else {
                const sw = new Gtk.Switch({
                    active: !hidden.has(id),
                    valign: Gtk.Align.CENTER,
                    tooltip_text: _('Show in the system row'),
                });
                sw.connect('notify::active', () =>
                    this._setStringSetMember(KEY_HIDDEN_SYSTEM_ITEMS, id, !sw.active));
                row.add_suffix(sw);
                row.activatable_widget = sw;
            }

            this._systemItemsGroup.add(row);
            this._systemItemRows.push(row);
        });

        const addRow = this._createActionButtonRow(
            _('Add Flexible Spacer'),
            _('Add another divider to move controls between sides'),
            _('Add'),
            () => this._addSystemSpacer());
        this._systemItemsGroup.add(addRow);
        this._systemItemRows.push(addRow);

        this._restorePendingFocus('system', this._systemItemRows);
    }

    _updateElementOrder(nextOrder) {
        if (!nextOrder)
            return;
        this._settings.set_strv(KEY_ORDER, nextOrder);
        this._scheduleElementsRefresh();
    }

    _updateSystemOrder(nextOrder) {
        if (!nextOrder)
            return;
        this._settings.set_strv(KEY_SYSTEM_ITEMS_ORDER, nextOrder);
        this._scheduleSystemRefresh();
    }

    _addSystemSpacer() {
        const ids = this._getSystemItemIds();
        let num = 1;
        while (ids.includes(`FlexibleSpacer#${num}`))
            num++;
        let insertAt = ids.indexOf('LockItem');
        if (insertAt < 0)
            insertAt = ids.length;
        ids.splice(insertAt, 0, `FlexibleSpacer#${num}`);
        this._updateSystemOrder(ids);
    }

    _setStringSetMember(key, id, present) {
        const set = new Set(this._settings.get_strv(key));
        if (present)
            set.add(id);
        else
            set.delete(id);
        this._settings.set_strv(key, [...set]);
    }

    _setTileState(id, state) {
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

    // Defer row rebuilds to idle so signal handlers ('drop', 'clicked') finish
    // before their source widgets are removed from the group.
    _scheduleElementsRefresh() {
        if (this._elementsRefreshId)
            return;
        this._elementsRefreshId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._elementsRefreshId = 0;
            if (this._settings)
                this._renderElements();
            return GLib.SOURCE_REMOVE;
        });
    }

    _scheduleSystemRefresh() {
        if (this._systemRefreshId)
            return;
        this._systemRefreshId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._systemRefreshId = 0;
            if (this._settings)
                this._renderSystemItems();
            return GLib.SOURCE_REMOVE;
        });
    }

    _resetElements() {
        const availableIds = Object.keys(this._unpackDict(KEY_AVAILABLE))
            .filter(id => id !== 'UserWidget');
        const defaultOrder = availableIds.length > 0
            ? ['UserWidget', ...availableIds]
            : [...DEFAULT_ELEMENT_ORDER];

        this._settings.set_strv(KEY_ORDER, defaultOrder);
        this._settings.reset(KEY_HIDDEN);
        this._settings.reset(KEY_DISABLED);
        this._scheduleElementsRefresh();
    }

    _resetSystemRow() {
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

        this._scheduleSystemRefresh();
    }

    _connectSetting(key, callback) {
        const id = this._settings.connect(`changed::${key}`, callback);
        this._settingsHandlers.push(id);
    }

    _cleanup() {
        for (const id of this._settingsHandlers) {
            try {
                this._settings?.disconnect(id);
            } catch {
                // Already disposed.
            }
        }
        this._settingsHandlers = [];

        if (this._elementsRefreshId) {
            GLib.Source.remove(this._elementsRefreshId);
            this._elementsRefreshId = 0;
        }
        if (this._systemRefreshId) {
            GLib.Source.remove(this._systemRefreshId);
            this._systemRefreshId = 0;
        }

        if (this._cssProvider && this._cssDisplay) {
            Gtk.StyleContext.remove_provider_for_display(
                this._cssDisplay, this._cssProvider);
        }
        this._cssProvider = null;
        this._cssDisplay = null;
        this._dragState = null;
        this._pendingFocus = null;
        this._settings = null;
    }
}

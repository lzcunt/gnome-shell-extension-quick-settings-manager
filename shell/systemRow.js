// SPDX-License-Identifier: MIT
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';
import UPower from 'gi://UPowerGlib';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Rfkill from 'resource:///org/gnome/shell/ui/status/rfkill.js';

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

export class SystemRowController {
    constructor(grid, settings) {
        this._grid = grid;
        this._settings = settings;
        this._systemRow = null;
        this._container = null;
        this._originalChildren = null;
        this._items = new Map();
        this._spacers = new Map();
        this._nativeVisibility = new Map();
        this._airplaneModeItem = null;
        this._rfkillManager = null;
        this._doNotDisturbItem = null;
        this._notificationSettings = null;
        this._batteryOriginalState = null;
        this._systemMenu = null;
        this._originalMenuConstraint = null;
        this._menuHeightBinding = null;
        this._applying = false;

        this._init();
    }

    _init() {
        this._systemRow = this._grid.get_children()
            .find(item => item.constructor?.name === 'SystemItem') ?? null;
        this._container = this._systemRow?.child ?? null;
        if (!this._container)
            return;

        this._fixMenuPosition();

        this._originalChildren = this._container.get_children();
        for (const spacer of [this._systemRow._laptopSpacer, this._systemRow._desktopSpacer]) {
            if (spacer)
                this._container.remove_child(spacer);
        }

        for (const id of SYSTEM_ROW_IDS) {
            let item;
            if (id === 'AirplaneModeItem')
                item = this._createAirplaneModeItem();
            else if (id === 'DoNotDisturbItem')
                item = this._createDoNotDisturbItem();
            else
                item = this._container.get_children()
                    .find(child => child.constructor?.name === id);
            if (!item)
                continue;

            this._items.set(id, item);
            this._nativeVisibility.set(id, item.visible);
            item.connectObject('notify::visible', () => {
                if (this._applying)
                    return;
                this._nativeVisibility.set(id, item.visible);
                this.apply();
            }, this);
        }

        const powerToggle = this._items.get('PowerToggle');
        if (powerToggle) {
            const titleBox = powerToggle._title?.get_parent();
            this._batteryOriginalState = {
                iconVisible: powerToggle._icon?.visible,
                titleVisible: powerToggle._title?.visible,
                titleBoxVisible: titleBox?.visible,
                titleExpand: titleBox?.x_expand,
                boxStyle: powerToggle._box?.style ?? null,
                boxExpand: powerToggle._box?.x_expand,
                actorStyle: powerToggle.style ?? null,
                actorWidth: powerToggle.natural_width_set
                    ? powerToggle.natural_width : -1,
                minWidthSet: powerToggle.min_width_set,
                actorExpand: powerToggle.x_expand,
            };
            powerToggle.connectObject('notify::title', () => this.apply(), this);
            powerToggle._proxy?.connectObject(
                'g-properties-changed', () => this.apply(), this);
        }

        if (this._rfkillManager) {
            this._rfkillManager.connectObject(
                'notify::show-airplane-mode', () => this._syncAirplaneMode(),
                'notify::airplane-mode', () => this._syncAirplaneMode(),
                this);
            this._syncAirplaneMode();
        }

        if (this._notificationSettings) {
            this._notificationSettings.connectObject(
                'changed::show-banners', () => this._syncDoNotDisturb(),
                this);
            this._syncDoNotDisturb();
        }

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
            this._settings.connectObject(`changed::${key}`, () => this.apply(), this);

        this.apply();
    }

    // QuickToggleMenu binds its Y position to its source button's local Y.
    // ShutdownItem lives inside SystemItem.child, so its local Y stays 0 when
    // SystemItem is reordered in the grid. Rebind to SystemItem itself.
    _fixMenuPosition() {
        const menu = this._systemRow?.menu;
        if (!menu || this._systemMenu === menu)
            return;

        const verticalConstraint = menu.actor.get_constraints()
            .find(c => c instanceof Clutter.BindConstraint &&
                c.coordinate === Clutter.BindCoordinate.Y);
        if (!verticalConstraint)
            return;

        this._systemMenu = menu;
        this._originalMenuConstraint = verticalConstraint;
        menu.actor.remove_constraint(verticalConstraint);

        const rowConstraint = new Clutter.BindConstraint({
            name: 'qsm-system-row-y',
            coordinate: Clutter.BindCoordinate.Y,
            source: this._systemRow,
            offset: this._systemRow.height,
        });
        menu.actor.add_constraint(rowConstraint);
        this._menuHeightBinding = this._systemRow.bind_property(
            'height', rowConstraint, 'offset', GObject.BindingFlags.SYNC_CREATE);
    }

    _createAirplaneModeItem() {
        if (this._airplaneModeItem)
            return this._airplaneModeItem;

        const item = new St.Button({
            style_class: 'icon-button',
            can_focus: true,
            checked: false,
            accessible_name: _('Airplane Mode'),
            child: new St.Icon({icon_name: 'airplane-mode-symbolic'}),
        });
        item._qsmId = 'AirplaneModeItem';
        this._rfkillManager = Rfkill.getRfkillManager();
        item.connectObject('clicked', () => {
            if (this._rfkillManager)
                this._rfkillManager.airplane_mode = !this._rfkillManager.airplane_mode;
        }, this);

        this._container.add_child(item);
        this._airplaneModeItem = item;
        return item;
    }

    _setToggleButtonActive(button, active) {
        button.checked = active;
        button.style = active
            ? 'background-color: -st-accent-color; color: -st-accent-fg-color;'
            : null;

        const icon = button.get_child();
        if (icon)
            icon.style = active ? 'color: -st-accent-fg-color;' : null;
    }

    _syncAirplaneMode() {
        if (!this._rfkillManager || !this._airplaneModeItem || !this._settings)
            return;

        this._nativeVisibility.set(
            'AirplaneModeItem', this._rfkillManager.show_airplane_mode);
        this._setToggleButtonActive(
            this._airplaneModeItem, this._rfkillManager.airplane_mode);
        this.apply();
    }

    _createDoNotDisturbItem() {
        if (this._doNotDisturbItem)
            return this._doNotDisturbItem;

        const item = new St.Button({
            style_class: 'icon-button',
            can_focus: true,
            checked: false,
            accessible_name: _('Do Not Disturb'),
            child: new St.Icon({icon_name: 'notifications-disabled-symbolic'}),
        });
        item._qsmId = 'DoNotDisturbItem';
        this._notificationSettings = new Gio.Settings({
            schema_id: 'org.gnome.desktop.notifications',
        });
        item.connectObject('clicked', () => {
            if (this._notificationSettings) {
                const show = this._notificationSettings.get_boolean('show-banners');
                this._notificationSettings.set_boolean('show-banners', !show);
            }
        }, this);

        this._container.add_child(item);
        this._doNotDisturbItem = item;
        return item;
    }

    _syncDoNotDisturb() {
        if (!this._notificationSettings || !this._doNotDisturbItem || !this._settings)
            return;

        this._nativeVisibility.set('DoNotDisturbItem', true);
        this._setToggleButtonActive(
            this._doNotDisturbItem,
            !this._notificationSettings.get_boolean('show-banners'));
        this.apply();
    }

    _isItemAvailable(id, item) {
        if (id === 'AirplaneModeItem')
            return Boolean(this._rfkillManager?.show_airplane_mode);
        if (id === 'DoNotDisturbItem')
            return Boolean(this._notificationSettings);
        if (id === 'PowerToggle' && item?._proxy?.IsPresent !== undefined)
            return Boolean(item._proxy.IsPresent);
        if (id === 'LockItem' && item?._systemActions)
            return Boolean(item._systemActions.can_lock_screen);
        if (id === 'ShutdownItem' && Array.isArray(item?._items))
            return item._items.some(i => i.visible);
        return Boolean(this._nativeVisibility.get(id));
    }

    apply() {
        if (!this._container || this._items.size === 0 || this._applying)
            return;

        this._applying = true;
        try {
            const savedOrder = this._settings.get_strv(KEY_SYSTEM_ITEMS_ORDER);
            const order = [];
            for (let id of savedOrder) {
                if (id === 'FlexibleSpacer')
                    id = 'FlexibleSpacer#1';
                if ((SYSTEM_ROW_IDS.includes(id) || isSystemSpacerId(id)) &&
                    !order.includes(id))
                    order.push(id);
            }
            for (const id of SYSTEM_ROW_IDS) {
                if (!order.includes(id))
                    order.push(id);
            }
            if (order.length !== savedOrder.length ||
                order.some((id, i) => id !== savedOrder[i]))
                this._settings.set_strv(KEY_SYSTEM_ITEMS_ORDER, order);

            const spacerIds = new Set(order.filter(isSystemSpacerId));
            for (const id of spacerIds) {
                if (!this._spacers.has(id))
                    this._spacers.set(id, new Clutter.Actor({x_expand: true}));
            }
            for (const [id, spacer] of this._spacers) {
                if (!spacerIds.has(id)) {
                    spacer.destroy();
                    this._spacers.delete(id);
                } else if (spacer.get_parent() !== this._container) {
                    this._container.add_child(spacer);
                }
            }

            const hidden = new Set(this._settings.get_strv(KEY_HIDDEN_SYSTEM_ITEMS));
            for (const id of SYSTEM_ROW_IDS) {
                const item = this._items.get(id);
                if (!item)
                    continue;
                let show = this._isItemAvailable(id, item) && !hidden.has(id);
                if (id === 'PowerToggle' && show) {
                    show = this._settings.get_boolean(KEY_BATTERY_SHOW_LOGO) ||
                        this._batteryPercentageShouldShow();
                }
                item.visible = show;
            }

            const arranged = [];
            for (const id of order) {
                const actor = isSystemSpacerId(id)
                    ? this._spacers.get(id)
                    : this._items.get(id);
                if (actor)
                    arranged.push(actor);
            }
            const known = new Set(arranged);
            for (const child of this._container.get_children()) {
                if (!known.has(child))
                    arranged.push(child);
            }
            arranged.forEach((child, index) => {
                if (this._container.get_child_at_index(index) !== child)
                    this._container.set_child_at_index(child, index);
            });

            this._applyBatteryAppearance();
        } finally {
            this._applying = false;
        }
    }

    _batteryPercentageShouldShow() {
        if (!this._settings.get_boolean(KEY_BATTERY_SHOW_PERCENTAGE))
            return false;

        const proxy = this._items.get('PowerToggle')?._proxy;
        const percentage = Number(proxy?.Percentage);
        if (!Number.isFinite(percentage))
            return true;

        const hideAbove = this._settings.get_boolean(KEY_BATTERY_HIDE_ABOVE_ENABLED) &&
            percentage >= this._settings.get_int(KEY_BATTERY_HIDE_ABOVE_THRESHOLD);

        const state = proxy?.State;
        const pluggedIn = state === UPower.DeviceState.CHARGING ||
            state === UPower.DeviceState.FULLY_CHARGED ||
            state === UPower.DeviceState.PENDING_CHARGE;
        const hidePlugged = this._settings.get_boolean(KEY_BATTERY_HIDE_PLUGGED_ENABLED) &&
            pluggedIn &&
            percentage >= this._settings.get_int(KEY_BATTERY_HIDE_PLUGGED_THRESHOLD);

        return !hideAbove && !hidePlugged;
    }

    _applyBatteryAppearance() {
        const powerToggle = this._items.get('PowerToggle');
        if (!powerToggle || !this._settings)
            return;

        const showPercentage = this._batteryPercentageShouldShow();
        const showLogo = this._settings.get_boolean(KEY_BATTERY_SHOW_LOGO);

        if (powerToggle._title) {
            powerToggle._title.visible = showPercentage;
            const titleBox = powerToggle._title.get_parent();
            if (titleBox) {
                titleBox.visible = showPercentage;
                titleBox.x_expand = false;
            }
        }
        if (powerToggle._icon)
            powerToggle._icon.visible = showLogo;

        if (powerToggle._box) {
            powerToggle._box.x_expand = false;
            powerToggle.x_expand = false;
            powerToggle.set_width(-1);
            powerToggle.style = null;

            if (showLogo && !showPercentage)
                powerToggle._box.style = 'padding: 10.5px; spacing: 0;';
            else if (!showLogo && showPercentage)
                powerToggle._box.style = 'padding: 0 12px; spacing: 0;';
            else
                powerToggle._box.style = null;

            powerToggle._box.queue_relayout();
        }

        powerToggle.queue_relayout();
        this._container?.queue_relayout();
        this._grid?.queue_relayout();
    }

    destroy() {
        this._settings?.disconnectObject(this);
        this._rfkillManager?.disconnectObject(this);
        this._airplaneModeItem?.disconnectObject(this);
        this._notificationSettings?.disconnectObject(this);
        this._doNotDisturbItem?.disconnectObject(this);

        const powerToggle = this._items.get('PowerToggle');
        powerToggle?._proxy?.disconnectObject(this);
        for (const item of this._items.values())
            item.disconnectObject(this);

        if (this._container) {
            if (powerToggle && this._batteryOriginalState) {
                const orig = this._batteryOriginalState;
                if (powerToggle._icon && orig.iconVisible !== undefined)
                    powerToggle._icon.visible = orig.iconVisible;
                if (powerToggle._title && orig.titleVisible !== undefined)
                    powerToggle._title.visible = orig.titleVisible;
                const titleBox = powerToggle._title?.get_parent();
                if (titleBox) {
                    if (orig.titleBoxVisible !== undefined)
                        titleBox.visible = orig.titleBoxVisible;
                    if (orig.titleExpand !== undefined)
                        titleBox.x_expand = orig.titleExpand;
                }
                if (powerToggle._box) {
                    powerToggle._box.style = orig.boxStyle;
                    powerToggle._box.x_expand = orig.boxExpand;
                }
                powerToggle.style = orig.actorStyle;
                powerToggle.set_width(orig.actorWidth);
                if (!orig.minWidthSet)
                    powerToggle.min_width_set = false;
                powerToggle.x_expand = orig.actorExpand;
            }

            for (const [id, item] of this._items) {
                if (id !== 'AirplaneModeItem' && id !== 'DoNotDisturbItem')
                    item.visible = this._isItemAvailable(id, item);
            }

            for (const spacer of this._spacers.values())
                spacer.destroy();
            this._airplaneModeItem?.get_child()?.destroy();
            this._airplaneModeItem?.destroy();
            this._doNotDisturbItem?.get_child()?.destroy();
            this._doNotDisturbItem?.destroy();

            for (const [index, child] of (this._originalChildren ?? []).entries()) {
                if (child.get_parent() !== this._container)
                    this._container.add_child(child);
                this._container.set_child_at_index(child, index);
            }
        }

        if (this._menuHeightBinding) {
            this._menuHeightBinding.unbind();
            this._menuHeightBinding = null;
        }
        if (this._systemMenu?.actor && this._originalMenuConstraint) {
            this._systemMenu.actor.remove_constraint_by_name('qsm-system-row-y');
            this._systemMenu.actor.add_constraint(this._originalMenuConstraint);
        }

        this._systemMenu = null;
        this._originalMenuConstraint = null;
        this._rfkillManager = null;
        this._notificationSettings = null;
        this._systemRow = null;
        this._container = null;
        this._originalChildren = null;
        this._items.clear();
        this._spacers.clear();
        this._nativeVisibility.clear();
        this._airplaneModeItem = null;
        this._doNotDisturbItem = null;
        this._batteryOriginalState = null;
        this._settings = null;
        this._grid = null;
    }
}

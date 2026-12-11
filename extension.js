// SPDX-License-Identifier: MIT
import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {QuickSettingsItem, QuickSlider} from 'resource:///org/gnome/shell/ui/quickSettings.js';
import * as UserWidget from 'resource:///org/gnome/shell/ui/userWidget.js';
import * as Rfkill from 'resource:///org/gnome/shell/ui/status/rfkill.js';
import AccountsService from 'gi://AccountsService';
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import UPower from 'gi://UPowerGlib';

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

const SYSTEM_ROW_IDS = [
    'PowerToggle',
    'ScreenshotItem',
    'SettingsItem',
    'AirplaneModeItem',
    'LockItem',
    'ShutdownItem',
];

const KIND_TILE = 'tile';
const KIND_SLIDER = 'slider';
const KIND_OTHER = 'other';

const isSystemSpacerId = id => /^FlexibleSpacer#\d+$/.test(id);

export default class QuickSettingsManagerExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._signals = [];
        this._menu = null;
        this._grid = null;
        this._expandBtn = null;
        this._expandLabel = null;
        this._expandIcon = null;
        this._userWidget = null;
        this._initTimeoutId = 0;
        this._userWidgetRetryId = 0;
        this._resizeLaterId = 0;

        this._systemMenu = null;
        this._systemMenuOriginalConstraint = null;
        this._systemMenuHeightBinding = null;
        this._systemRow = null;
        this._systemRowContainer = null;
        this._systemRowOriginalChildren = null;
        this._systemRowItems = new Map();
        this._systemRowSpacers = new Map();
        this._systemRowNativeVisibility = new Map();
        this._airplaneModeItem = null;
        this._rfkillManager = null;
        this._applyingSystemRow = false;
        this._batteryOriginalState = null;

        this._originalOrder = null;
        this._stockIdOf = null;
        this._itemIds = new WeakMap();
        this._hiddenByUs = new Set();
        this._visibilityWatched = new Set();
        this._applying = false;
        this._expanded = false;

        this._initQuickSettings();
    }

    _connect(obj, signal, callback) {
        const id = obj.connect(signal, callback);
        this._signals.push({obj, id});
    }

    _initQuickSettings() {
        const menu = Main.panel.statusArea.quickSettings?.menu;
        if (!menu?._grid) {
            this._initTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
                this._initTimeoutId = 0;
                this._initQuickSettings();
                return GLib.SOURCE_REMOVE;
            });
            return;
        }

        this._menu = menu;
        this._grid = menu._grid;
        this._originalOrder = this._grid.get_children();

        // Create UserWidget before snapshotting stock children so it is always
        // published to available-elements and stays reorderable while hidden.
        this._createUserWidget();
        this._sanitizeUserWidgetSettings();

        const stockItems = this._grid.get_children();
        this._stockIdOf = stockItems.length > 0
            ? this._computeIds(stockItems)
            : {idOf: new Map(), kindOf: new Map()};

        this._createExpandButton();

        this._connect(this._menu, 'open-state-changed', (_m, open) => {
            if (open)
                this._applySettings();
        });
        this._connect(this._grid, 'child-added', () => this._applySettings());
        this._connect(this._grid, 'child-removed', () => this._applySettings());

        for (const key of [KEY_ORDER, KEY_HIDDEN, KEY_DISABLED, KEY_USER_WIDGET_ENABLED])
            this._connect(this._settings, `changed::${key}`, () => this._applySettings());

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
            this._connect(this._settings, `changed::${key}`, () => this._applySystemRowSettings());

        for (const key of [KEY_AVATAR_SIZE, KEY_TEXT_SIZE])
            this._connect(this._settings, `changed::${key}`, () => this._applyUserWidgetStyle());

        this._fixSystemMenuPosition();
        this._initSystemRowItems();
        this._applyUserWidgetStyle();
        this._applySettings();
    }

    _sanitizeUserWidgetSettings() {
        const savedOrder = this._settings.get_strv(KEY_ORDER);
        if (!savedOrder.includes('UserWidget')) {
            savedOrder.unshift('UserWidget');
            this._settings.set_strv(KEY_ORDER, savedOrder);
        }

        for (const key of [KEY_HIDDEN, KEY_DISABLED]) {
            const ids = this._settings.get_strv(key);
            if (ids.includes('UserWidget'))
                this._settings.set_strv(key, ids.filter(id => id !== 'UserWidget'));
        }
    }

    _createExpandButton() {
        this._expandBtn = new St.Button({
            style_class: 'quick-toggle button background-apps-quick-toggle',
            x_expand: true,
            can_focus: true,
            accessible_name: _('Show hidden quick settings'),
        });

        const box = new St.BoxLayout({
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._expandLabel = new St.Label({
            style_class: 'quick-toggle-title',
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.START,
            x_expand: true,
            text: _('Show more'),
        });
        this._expandIcon = new St.Icon({
            style_class: 'quick-toggle-icon',
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: false,
            icon_name: 'pan-down-symbolic',
        });
        box.add_child(this._expandLabel);
        box.add_child(this._expandIcon);
        this._expandBtn.set_child(box);

        this._connect(this._expandBtn, 'clicked', () => {
            const prevHeight = this._menu?.box?.get_height();
            this._expanded = !this._expanded;
            this._applySettings();
            this._animateMenuResize(prevHeight);
        });

        this._grid.add_child(this._expandBtn);
        // QuickSettingsLayout clamps column-span to the active column count.
        this._grid.layout_manager.child_set_property(
            this._grid, this._expandBtn, 'column-span', 999);
    }

    _animateMenuResize(startHeight) {
        const menu = this._menu;
        const content = menu?.box;
        if (!content || !menu.isOpen || !Number.isFinite(startHeight) || startHeight <= 0)
            return;

        // Lock the old height until QuickSettingsLayout finishes relayout on
        // the next frame; querying preferred height immediately returns stale bounds.
        this._grid?.layout_manager.layout_changed();
        this._grid?.queue_relayout();
        content.remove_transition('height');
        content.set_height(startHeight);

        const laters = global.compositor.get_laters();
        if (this._resizeLaterId) {
            laters.remove(this._resizeLaterId);
            this._resizeLaterId = 0;
        }

        this._resizeLaterId = laters.add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._resizeLaterId = 0;
            if (this._menu !== menu || !menu.isOpen || !this._grid) {
                content.set_height(-1);
                return GLib.SOURCE_REMOVE;
            }

            content.set_height(-1);
            const [, targetHeight] = content.get_preferred_height(-1);
            if (!Number.isFinite(targetHeight) || targetHeight <= 0 ||
                Math.abs(targetHeight - startHeight) < 1) {
                content.set_height(-1);
                return GLib.SOURCE_REMOVE;
            }

            content.set_height(startHeight);
            content.ease({
                height: targetHeight,
                duration: 240,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => content.set_height(-1),
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    // QuickToggleMenu binds its Y position to its source button's local Y.
    // ShutdownItem lives inside SystemItem.child, so its local Y stays 0 when
    // SystemItem is moved up or down in the grid. Rebind to SystemItem itself.
    _fixSystemMenuPosition() {
        const systemItem = this._getItems()
            .find(item => item.constructor?.name === 'SystemItem');
        const menu = systemItem?.menu;
        if (!menu || this._systemMenu === menu)
            return;

        const verticalConstraint = menu.actor.get_constraints()
            .find(c => c instanceof Clutter.BindConstraint &&
                c.coordinate === Clutter.BindCoordinate.Y);
        if (!verticalConstraint)
            return;

        this._systemMenu = menu;
        this._systemMenuOriginalConstraint = verticalConstraint;
        menu.actor.remove_constraint(verticalConstraint);

        const rowConstraint = new Clutter.BindConstraint({
            name: 'qsm-system-row-y',
            coordinate: Clutter.BindCoordinate.Y,
            source: systemItem,
            offset: systemItem.height,
        });
        menu.actor.add_constraint(rowConstraint);
        this._systemMenuHeightBinding = systemItem.bind_property(
            'height', rowConstraint, 'offset', GObject.BindingFlags.SYNC_CREATE);
    }

    _initSystemRowItems() {
        this._systemRow = this._getItems()
            .find(item => item.constructor?.name === 'SystemItem');
        this._systemRowContainer = this._systemRow?.child ?? null;
        if (!this._systemRowContainer)
            return;

        this._systemRowOriginalChildren = this._systemRowContainer.get_children();
        for (const spacer of [this._systemRow._laptopSpacer, this._systemRow._desktopSpacer]) {
            if (spacer)
                this._systemRowContainer.remove_child(spacer);
        }

        for (const id of SYSTEM_ROW_IDS) {
            const item = id === 'AirplaneModeItem'
                ? this._createAirplaneModeItem()
                : this._systemRowContainer.get_children()
                    .find(child => child.constructor?.name === id);
            if (!item)
                continue;

            this._systemRowItems.set(id, item);
            this._systemRowNativeVisibility.set(id, item.visible);
            this._connect(item, 'notify::visible', () => {
                if (this._applyingSystemRow)
                    return;
                this._systemRowNativeVisibility.set(id, item.visible);
                this._applySystemRowSettings();
            });
        }

        const powerToggle = this._systemRowItems.get('PowerToggle');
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
            this._connect(powerToggle, 'notify::title',
                () => this._applySystemRowSettings());
            if (powerToggle._proxy) {
                this._connect(powerToggle._proxy, 'g-properties-changed',
                    () => this._applySystemRowSettings());
            }
        }

        if (this._rfkillManager) {
            this._connect(this._rfkillManager, 'notify::show-airplane-mode',
                () => this._syncAirplaneMode());
            this._connect(this._rfkillManager, 'notify::airplane-mode',
                () => this._syncAirplaneMode());
            this._syncAirplaneMode();
        }

        this._applySystemRowSettings();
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
        item.connect('clicked', () => {
            if (this._rfkillManager)
                this._rfkillManager.airplane_mode = !this._rfkillManager.airplane_mode;
        });

        this._systemRowContainer.add_child(item);
        this._airplaneModeItem = item;
        return item;
    }

    _syncAirplaneMode() {
        if (!this._rfkillManager || !this._airplaneModeItem || !this._settings)
            return;

        this._systemRowNativeVisibility.set(
            'AirplaneModeItem', this._rfkillManager.show_airplane_mode);

        const active = this._rfkillManager.airplane_mode;
        this._airplaneModeItem.checked = active;
        this._airplaneModeItem.style = active
            ? 'background-color: -st-accent-color; color: -st-accent-fg-color;'
            : null;

        const icon = this._airplaneModeItem.get_child();
        if (icon)
            icon.style = active ? 'color: -st-accent-fg-color;' : null;

        this._applySystemRowSettings();
    }

    _isSystemRowItemAvailable(id, item) {
        if (id === 'AirplaneModeItem')
            return Boolean(this._rfkillManager?.show_airplane_mode);
        if (id === 'PowerToggle' && item?._proxy?.IsPresent !== undefined)
            return Boolean(item._proxy.IsPresent);
        if (id === 'LockItem' && item?._systemActions)
            return Boolean(item._systemActions.can_lock_screen);
        if (id === 'ShutdownItem' && Array.isArray(item?._items))
            return item._items.some(i => i.visible);
        return Boolean(this._systemRowNativeVisibility.get(id));
    }

    _applySystemRowSettings() {
        if (!this._systemRowContainer || this._systemRowItems.size === 0 ||
            this._applyingSystemRow)
            return;

        this._applyingSystemRow = true;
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
                if (!this._systemRowSpacers.has(id))
                    this._systemRowSpacers.set(id, new Clutter.Actor({x_expand: true}));
            }
            for (const [id, spacer] of this._systemRowSpacers) {
                if (!spacerIds.has(id)) {
                    spacer.destroy();
                    this._systemRowSpacers.delete(id);
                } else if (spacer.get_parent() !== this._systemRowContainer) {
                    this._systemRowContainer.add_child(spacer);
                }
            }

            const hidden = new Set(this._settings.get_strv(KEY_HIDDEN_SYSTEM_ITEMS));
            for (const id of SYSTEM_ROW_IDS) {
                const item = this._systemRowItems.get(id);
                if (!item)
                    continue;
                let show = this._isSystemRowItemAvailable(id, item) && !hidden.has(id);
                if (id === 'PowerToggle' && show) {
                    show = this._settings.get_boolean(KEY_BATTERY_SHOW_LOGO) ||
                        this._batteryPercentageShouldShow();
                }
                item.visible = show;
            }

            const arranged = [];
            for (const id of order) {
                const actor = isSystemSpacerId(id)
                    ? this._systemRowSpacers.get(id)
                    : this._systemRowItems.get(id);
                if (actor)
                    arranged.push(actor);
            }
            const known = new Set(arranged);
            for (const child of this._systemRowContainer.get_children()) {
                if (!known.has(child))
                    arranged.push(child);
            }
            arranged.forEach((child, index) => {
                if (this._systemRowContainer.get_child_at_index(index) !== child)
                    this._systemRowContainer.set_child_at_index(child, index);
            });

            this._applyBatteryIndicatorAppearance();
        } finally {
            this._applyingSystemRow = false;
        }
    }

    _batteryPercentageShouldShow() {
        if (!this._settings.get_boolean(KEY_BATTERY_SHOW_PERCENTAGE))
            return false;

        const proxy = this._systemRowItems.get('PowerToggle')?._proxy;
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

    _applyBatteryIndicatorAppearance() {
        const powerToggle = this._systemRowItems.get('PowerToggle');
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
        this._systemRowContainer?.queue_relayout();
        this._grid?.queue_relayout();
    }

    _createUserWidget() {
        if (this._userWidget || !this._grid)
            return;

        try {
            const user = AccountsService.UserManager.get_default()
                .get_user(GLib.get_user_name());
            if (!user) {
                if (!this._userWidgetRetryId) {
                    this._userWidgetRetryId = GLib.timeout_add_seconds(
                        GLib.PRIORITY_DEFAULT, 1, () => {
                            this._userWidgetRetryId = 0;
                            this._createUserWidget();
                            return GLib.SOURCE_REMOVE;
                        });
                }
                return;
            }

            this._userWidget = new UserWidget.UserWidget(user);
            this._userWidget._qsmId = 'UserWidget';

            const prevApplying = this._applying;
            this._applying = true;
            try {
                this._grid.insert_child_at_index(this._userWidget, 0);
                this._grid.layout_manager.child_set_property(
                    this._grid, this._userWidget, 'column-span', 999);
            } finally {
                this._applying = prevApplying;
            }

            this._connect(user, 'changed', () => this._applyUserWidgetStyle());
            this._connect(user, 'notify::is-loaded', () => this._applyUserWidgetStyle());
            this._applyUserWidgetStyle();

            if (!this._applying && this._expandBtn)
                this._applySettings();
        } catch (e) {
            console.error('Quick Settings Manager: failed to create user widget', e);
            this._userWidget = null;
        }
    }

    _applyUserWidgetStyle() {
        const widget = this._userWidget;
        if (!widget)
            return;

        try {
            const avatarSize = this._settings.get_int(KEY_AVATAR_SIZE);
            const avatar = widget._avatar ?? widget.get_children()
                .find(c => c.constructor?.name === 'Avatar');

            if (avatar && avatar._qsmAvatarSize !== avatarSize) {
                // Skip GNOME's .user-icon class, which pins the avatar to 64px.
                const replacement = new UserWidget.Avatar(widget._user, {
                    iconSize: avatarSize,
                    styleClass: 'qsm-user-avatar',
                });
                replacement._qsmAvatarSize = avatarSize;

                const index = Math.max(0, widget.get_children().indexOf(avatar));
                avatar.destroy();
                widget.insert_child_at_index(replacement, index);
                replacement.update();
                widget._avatar = replacement;
                widget.queue_relayout();
                this._grid?.queue_relayout();
            }

            const textStyle = `font-size: ${this._settings.get_int(KEY_TEXT_SIZE)}px;`;
            const labels = [];
            this._collectUserWidgetLabels(widget, labels);
            for (const label of labels) {
                if (label.style !== textStyle)
                    label.style = textStyle;
            }
        } catch (e) {
            console.error('Quick Settings Manager: failed to style user widget', e);
        }
    }

    _collectUserWidgetLabels(actor, out) {
        if (actor instanceof St.Label && actor.has_style_class_name('user-widget-label'))
            out.push(actor);
        for (const child of actor.get_children())
            this._collectUserWidgetLabels(child, out);
    }

    _getItems() {
        if (!this._grid)
            return [];
        return this._grid.get_children().filter(
            child => child instanceof QuickSettingsItem || child === this._userWidget);
    }

    _kindOfItem(item) {
        if (item instanceof QuickSlider)
            return KIND_SLIDER;
        const name = item.constructor.name;
        if (name === 'SystemItem' || name === 'BackgroundAppsToggle' || name === 'UserWidget')
            return KIND_OTHER;
        return KIND_TILE;
    }

    // Cache assigned ids per actor so reordering duplicate-class toggles or
    // runtime title changes (e.g. connected Wi-Fi SSID) never alter their ids.
    _computeIds(items) {
        const used = new Set();
        const idOf = new Map();
        const kindOf = new Map();

        for (const item of items) {
            kindOf.set(item, this._kindOfItem(item));
            const cached = item._qsmId || this._itemIds?.get(item);
            if (cached && !used.has(cached)) {
                used.add(cached);
                idOf.set(item, cached);
            }
        }

        for (const item of items) {
            if (idOf.has(item))
                continue;

            let id = item._qsmId || item.constructor.name;
            if (used.has(id)) {
                const hint = item.accessible_name?.trim() || item.icon_name?.trim() || '';
                let alt = hint ? `${id}|${hint}` : id;
                if (used.has(alt)) {
                    let n = 2;
                    while (used.has(`${alt}#${n}`))
                        n++;
                    alt = `${alt}#${n}`;
                }
                id = alt;
            }
            used.add(id);
            idOf.set(item, id);
            if (!item._qsmId)
                this._itemIds?.set(item, id);
        }

        return {idOf, kindOf};
    }

    _setStringDict(key, dict) {
        // unpack() on a{ss} leaves inner strings wrapped as GVariants; deep_unpack() unwraps them.
        const current = this._settings.get_value(key).deep_unpack();
        const curKeys = Object.keys(current);
        const nextKeys = Object.keys(dict);
        const changed = curKeys.length !== nextKeys.length ||
            nextKeys.some(k => !(k in current) || current[k] !== dict[k]);

        if (changed)
            this._settings.set_value(key, new GLib.Variant('a{ss}', dict));
    }

    _publishAvailable(idOf, stockIdOf) {
        const available = {};
        const published = new Set();

        const record = (item, id) => {
            try {
                let title = typeof item.title === 'string' ? item.title : '';
                if (!title && item.constructor?.name === 'UserWidget')
                    title = _('User Avatar');
                available[id] = title;
                published.add(item);
            } catch {
                // Actor was finalized mid-iteration.
            }
        };

        for (const [item] of stockIdOf?.idOf ?? []) {
            const liveId = idOf.get(item);
            if (liveId !== undefined)
                record(item, liveId);
        }
        for (const [item, id] of idOf) {
            if (!published.has(item))
                record(item, id);
        }
        available.UserWidget = _('User Avatar');
        this._setStringDict(KEY_AVAILABLE, available);
    }

    _publishTypes(idOf, kindOf) {
        const types = {};
        for (const [item, id] of idOf)
            types[id] = kindOf.get(item);
        types.UserWidget = KIND_OTHER;
        this._setStringDict(KEY_TYPES, types);
    }

    _applyOrder(idOf, order) {
        const byId = new Map();
        for (const [item, id] of idOf)
            byId.set(id, item);

        let last = null;
        for (const id of order) {
            const item = byId.get(id);
            if (!item)
                continue;
            if (!last) {
                const first = this._grid.get_first_child();
                if (first && first !== item)
                    this._grid.set_child_below_sibling(item, first);
            } else if (last.get_next_sibling() !== item) {
                this._grid.set_child_above_sibling(item, last);
            }
            last = item;
        }
    }

    _shouldShowItem(id, kind, hidden, disabled) {
        if (id === 'UserWidget')
            return this._settings.get_boolean(KEY_USER_WIDGET_ENABLED);
        if (disabled.has(id))
            return false;
        if (hidden.has(id))
            return kind === KIND_TILE ? this._expanded : false;
        return true;
    }

    _restoreNativeVisibility(item) {
        if (item === this._userWidget) {
            item.visible = true;
            return;
        }
        const name = item.constructor?.name;
        if (name === 'NightLightToggle' &&
            global.backend.get_monitor_manager()?.night_light_supported === false)
            return;
        if (name === 'RotationToggle' &&
            item._systemActions && !item._systemActions.can_lock_orientation)
            return;
        if (name === 'RfkillToggle' &&
            item._manager && !item._manager.show_airplane_mode)
            return;
        if (name === 'InputStreamSlider' && typeof item._maybeShowInput === 'function') {
            item._maybeShowInput();
            return;
        }
        if ((name === 'BackgroundAppsToggle' || name === 'BrightnessItem') &&
            typeof item._sync === 'function') {
            item._sync();
            return;
        }
        item.visible = true;
    }

    _applyVisibility(idOf, kindOf, hidden, disabled) {
        for (const [item, id] of idOf) {
            const show = this._shouldShowItem(id, kindOf.get(item), hidden, disabled);
            if (!show) {
                if (item.visible) {
                    item.visible = false;
                    this._hiddenByUs.add(item);
                }
            } else if (this._hiddenByUs.has(item)) {
                this._hiddenByUs.delete(item);
                this._restoreNativeVisibility(item);
            }
        }
    }

    _watchItemVisibility(idOf) {
        for (const [item] of idOf) {
            if (this._visibilityWatched.has(item))
                continue;
            this._visibilityWatched.add(item);
            this._connect(item, 'notify::visible', () => {
                if (this._applying || !this._settings || !item.visible)
                    return;

                const id = item._qsmId || this._itemIds?.get(item);
                if (!id)
                    return;

                const kind = this._kindOfItem(item);
                const hidden = new Set(this._settings.get_strv(KEY_HIDDEN));
                const disabled = new Set(this._settings.get_strv(KEY_DISABLED));
                if (!this._shouldShowItem(id, kind, hidden, disabled)) {
                    this._hiddenByUs.add(item);
                    item.visible = false;
                }
            });
        }
    }

    _positionExpandButton(idOf, kindOf) {
        const btn = this._expandBtn;
        if (!btn)
            return;

        let lastTile = null;
        let bgApps = null;
        for (const [item] of idOf) {
            if (kindOf.get(item) === KIND_TILE)
                lastTile = item;
            if (item.constructor.name === 'BackgroundAppsToggle')
                bgApps = item;
        }

        const children = this._grid.get_children();
        const tileIdx = lastTile ? children.indexOf(lastTile) : -1;
        const bgIdx = bgApps ? children.indexOf(bgApps) : -1;
        if (bgApps && (tileIdx < 0 || bgIdx < tileIdx)) {
            if (children[bgIdx - 1] !== btn)
                this._grid.set_child_below_sibling(btn, bgApps);
        } else if (lastTile && lastTile.get_next_sibling() !== btn) {
            this._grid.set_child_above_sibling(btn, lastTile);
        }
    }

    _updateExpandButton(idOf, kindOf, hidden, disabled) {
        if (!this._expandBtn)
            return;

        let revealable = 0;
        for (const [item, id] of idOf) {
            if (kindOf.get(item) === KIND_TILE && hidden.has(id) && !disabled.has(id))
                revealable++;
        }
        if (revealable === 0)
            this._expanded = false;

        this._expandBtn.visible = revealable > 0;
        if (this._expandLabel)
            this._expandLabel.text = this._expanded ? _('Show less') : _('Show more');
        if (this._expandIcon) {
            this._expandIcon.icon_name = this._expanded
                ? 'pan-up-symbolic' : 'pan-down-symbolic';
        }
    }

    _applySettings() {
        if (!this._grid || this._applying)
            return;

        this._applying = true;
        try {
            const items = this._getItems();
            const {idOf, kindOf} = this._computeIds(items);
            this._watchItemVisibility(idOf);
            this._publishAvailable(idOf, this._stockIdOf);
            this._publishTypes(idOf, kindOf);

            const order = this._settings.get_strv(KEY_ORDER);
            const orderedIds = new Set(order);
            let orderChanged = false;
            for (const [, id] of idOf) {
                if (orderedIds.has(id))
                    continue;
                let insertAt = order.indexOf('BackgroundAppsToggle');
                if (insertAt < 0)
                    insertAt = order.length;
                order.splice(insertAt, 0, id);
                orderedIds.add(id);
                orderChanged = true;
            }
            if (orderChanged)
                this._settings.set_strv(KEY_ORDER, order);

            const hidden = new Set(this._settings.get_strv(KEY_HIDDEN));
            const disabled = new Set(this._settings.get_strv(KEY_DISABLED));

            this._applyOrder(idOf, order);
            this._applyVisibility(idOf, kindOf, hidden, disabled);
            this._positionExpandButton(idOf, kindOf);
            this._updateExpandButton(idOf, kindOf, hidden, disabled);
        } finally {
            this._applying = false;
        }
    }

    disable() {
        if (this._initTimeoutId) {
            GLib.Source.remove(this._initTimeoutId);
            this._initTimeoutId = 0;
        }
        if (this._userWidgetRetryId) {
            GLib.Source.remove(this._userWidgetRetryId);
            this._userWidgetRetryId = 0;
        }
        if (this._resizeLaterId) {
            global.compositor.get_laters().remove(this._resizeLaterId);
            this._resizeLaterId = 0;
        }
        if (this._menu?.box) {
            this._menu.box.remove_transition('height');
            this._menu.box.set_height(-1);
        }

        for (const {obj, id} of this._signals) {
            try {
                obj?.disconnect(id);
            } catch {
                // Object already disposed.
            }
        }
        this._signals = [];

        if (this._systemRowContainer) {
            const powerToggle = this._systemRowItems.get('PowerToggle');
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

            for (const [id, item] of this._systemRowItems) {
                if (id !== 'AirplaneModeItem')
                    item.visible = this._isSystemRowItemAvailable(id, item);
            }
            for (const spacer of this._systemRowSpacers.values())
                spacer.destroy();
            this._airplaneModeItem?.destroy();

            for (const [index, child] of (this._systemRowOriginalChildren ?? []).entries()) {
                if (child.get_parent() !== this._systemRowContainer)
                    this._systemRowContainer.add_child(child);
                this._systemRowContainer.set_child_at_index(child, index);
            }
        }

        this._rfkillManager = null;
        this._systemRow = null;
        this._systemRowContainer = null;
        this._systemRowOriginalChildren = null;
        this._systemRowItems.clear();
        this._systemRowSpacers.clear();
        this._systemRowNativeVisibility.clear();
        this._airplaneModeItem = null;
        this._batteryOriginalState = null;

        this._expandBtn?.destroy();
        this._expandBtn = null;
        this._expandLabel = null;
        this._expandIcon = null;

        if (this._grid && this._originalOrder) {
            let last = null;
            for (const item of this._originalOrder) {
                try {
                    if (item.get_parent() !== this._grid)
                        continue;
                    if (!last) {
                        const first = this._grid.get_first_child();
                        if (first && first !== item)
                            this._grid.set_child_below_sibling(item, first);
                    } else if (last.get_next_sibling() !== item) {
                        this._grid.set_child_above_sibling(item, last);
                    }
                    last = item;
                } catch {
                    // Actor was finalized since enable().
                }
            }
        }

        for (const item of this._hiddenByUs) {
            try {
                this._restoreNativeVisibility(item);
            } catch {
                // Actor was finalized.
            }
        }
        this._hiddenByUs.clear();
        this._visibilityWatched.clear();
        this._itemIds = null;

        if (this._systemMenuHeightBinding) {
            this._systemMenuHeightBinding.unbind();
            this._systemMenuHeightBinding = null;
        }
        if (this._systemMenu?.actor && this._systemMenuOriginalConstraint) {
            this._systemMenu.actor.remove_constraint_by_name('qsm-system-row-y');
            this._systemMenu.actor.add_constraint(this._systemMenuOriginalConstraint);
        }
        this._systemMenu = null;
        this._systemMenuOriginalConstraint = null;

        this._userWidget?.destroy();
        this._userWidget = null;

        this._expanded = false;
        this._originalOrder = null;
        this._stockIdOf = null;
        this._settings = null;
        this._menu = null;
        this._grid = null;
    }
}

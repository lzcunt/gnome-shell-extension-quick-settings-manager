// SPDX-License-Identifier: MIT
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {QuickSettingsItem, QuickSlider} from 'resource:///org/gnome/shell/ui/quickSettings.js';

import {
    KEY_AVAILABLE,
    KEY_DISABLED,
    KEY_HIDDEN,
    KEY_ORDER,
    KEY_TYPES,
    KEY_USER_WIDGET_ENABLED,
    KIND_OTHER,
    KIND_SLIDER,
    KIND_TILE,
} from './constants.js';
import {IndicatorsController} from './shell/indicators.js';
import {SystemRowController} from './shell/systemRow.js';
import {UserWidgetController} from './shell/userWidget.js';

const MAX_INIT_RETRIES = 50;

export default class QuickSettingsManagerExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._menu = null;
        this._grid = null;
        this._expandBtn = null;
        this._expandLabel = null;
        this._expandIcon = null;
        this._userWidgetController = null;
        this._systemRowController = null;
        this._indicatorsController = null;
        this._initTimeoutId = 0;
        this._initRetries = 0;
        this._resizeLaterId = 0;

        this._originalOrder = null;
        this._stockIdOf = null;
        this._itemIds = new WeakMap();
        this._visibilityWatched = new WeakSet();
        this._hiddenByUs = new Set();
        this._applying = false;
        this._expanded = false;

        this._initQuickSettings();
    }

    _initQuickSettings() {
        const menu = Main.panel.statusArea.quickSettings?.menu;
        if (!menu?._grid) {
            if (this._initRetries >= MAX_INIT_RETRIES)
                return;
            this._initRetries++;
            if (this._initTimeoutId) {
                GLib.Source.remove(this._initTimeoutId);
                this._initTimeoutId = 0;
            }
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
        // published to available-elements and remains reorderable while hidden.
        this._userWidgetController = new UserWidgetController(
            this._grid, this._settings, () => {
                if (!this._applying && this._expandBtn)
                    this._applySettings();
            });
        this._sanitizeUserWidgetSettings();

        const stockItems = this._grid.get_children();
        this._stockIdOf = stockItems.length > 0
            ? this._computeIds(stockItems)
            : {idOf: new Map(), kindOf: new Map()};

        this._createExpandButton();

        this._menu.connectObject('open-state-changed', (_m, open) => {
            if (open)
                this._applySettings();
        }, this);
        this._grid.connectObject(
            'child-added', (_grid, actor) => {
                if (actor !== this._userWidgetController?.widget)
                    this._applySettings();
            },
            'child-removed', () => this._applySettings(),
            this);

        for (const key of [KEY_ORDER, KEY_HIDDEN, KEY_DISABLED, KEY_USER_WIDGET_ENABLED])
            this._settings.connectObject(`changed::${key}`, () => this._applySettings(), this);

        this._systemRowController = new SystemRowController(this._grid, this._settings);
        this._indicatorsController = new IndicatorsController(
            Main.panel.statusArea.quickSettings, this._settings);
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

        this._expandBtn.connectObject('clicked', () => {
            const prevHeight = this._menu?.box?.get_height();
            this._expanded = !this._expanded;
            this._applySettings();
            this._animateMenuResize(prevHeight);
        }, this);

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

        // Hold the current height until QuickSettingsLayout finishes relayout on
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

    _getItems() {
        if (!this._grid)
            return [];
        const userWidget = this._userWidgetController?.widget;
        return this._grid.get_children().filter(
            child => child instanceof QuickSettingsItem || (userWidget && child === userWidget));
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
            let title = typeof item.title === 'string' ? item.title : '';
            if (!title && item.constructor?.name === 'UserWidget')
                title = _('User Avatar');
            available[id] = title;
            published.add(item);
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
        if (item === this._userWidgetController?.widget) {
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
            item.connectObject(
                'notify::visible', () => {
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
                },
                'destroy', () => {
                    this._hiddenByUs?.delete(item);
                },
                this);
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
        if (this._resizeLaterId) {
            global.compositor.get_laters().remove(this._resizeLaterId);
            this._resizeLaterId = 0;
        }
        if (this._menu?.box) {
            this._menu.box.remove_transition('height');
            this._menu.box.set_height(-1);
        }

        this._settings?.disconnectObject(this);
        this._menu?.disconnectObject(this);
        if (this._grid) {
            this._grid.disconnectObject(this);
            for (const child of this._grid.get_children())
                child.disconnectObject(this);
        }

        this._systemRowController?.destroy();
        this._systemRowController = null;

        this._indicatorsController?.destroy();
        this._indicatorsController = null;

        this._expandBtn?.disconnectObject(this);
        this._expandLabel?.destroy();
        this._expandIcon?.destroy();
        this._expandBtn?.destroy();
        this._expandBtn = null;
        this._expandLabel = null;
        this._expandIcon = null;

        if (this._grid && this._originalOrder) {
            const liveChildren = new Set(this._grid.get_children());
            let last = null;
            for (const item of this._originalOrder) {
                if (!liveChildren.has(item))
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

        for (const item of this._hiddenByUs)
            this._restoreNativeVisibility(item);
        this._hiddenByUs.clear();

        this._userWidgetController?.destroy();
        this._userWidgetController = null;

        this._visibilityWatched = null;
        this._itemIds = null;
        this._expanded = false;
        this._originalOrder = null;
        this._stockIdOf = null;
        this._settings = null;
        this._menu = null;
        this._grid = null;
    }
}

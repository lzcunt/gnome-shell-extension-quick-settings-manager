// SPDX-License-Identifier: MIT
import GLib from 'gi://GLib';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';

import {
    KEY_AVAILABLE_INDICATORS,
    KEY_DISABLED_INDICATORS,
    KEY_INDICATOR_ORDER,
} from '../constants.js';

const BUILTIN_TITLES = {
    SystemIndicator: () => _('Battery'),
    VolumeOutputIndicator: () => _('Volume'),
    VolumeInputIndicator: () => _('Microphone'),
    BrightnessIndicator: () => _('Brightness'),
    RemoteAccessIndicator: () => _('Remote Access'),
    LocationIndicator: () => _('Location'),
    ThunderboltIndicator: () => _('Thunderbolt'),
    NightLightIndicator: () => _('Night Light'),
    DarkModeIndicator: () => _('Dark Style'),
    PowerProfilesIndicator: () => _('Power Mode'),
    NetworkIndicator: () => _('Network'),
    BluetoothIndicator: () => _('Bluetooth'),
    RfkillIndicator: () => _('Airplane Mode'),
    AutoRotateIndicator: () => _('Auto-Rotate'),
    UnsafeModeIndicator: () => _('Unsafe Mode'),
    BackgroundAppsIndicator: () => _('Background Apps'),
    DwellClickIndicator: () => _('Dwell Click'),
    CameraIndicator: () => _('Camera'),
    PrivacyIndicator: () => _('Privacy'),
};

function propToIndicatorId(prop) {
    const base = prop.replace(/^_/, '');
    const pascal = base.charAt(0).toUpperCase() + base.slice(1);
    return pascal.endsWith('Indicator') ? pascal : `${pascal}Indicator`;
}

export class IndicatorsController {
    constructor(quickSettings, settings) {
        this._quickSettings = quickSettings;
        this._settings = settings;
        this._indicators = quickSettings?._indicators ?? null;
        this._originalOrder = null;
        this._stockActors = [];
        this._itemIds = new WeakMap();
        this._visibilityWatched = new WeakSet();
        this._hiddenByUs = new Set();
        this._applying = false;

        this._init();
    }

    _init() {
        if (!this._indicators)
            return;

        this._originalOrder = this._indicators.get_children();
        this._stockActors = [...this._originalOrder];

        this._indicators.connectObject(
            'child-added', () => this.apply(),
            'child-removed', () => this.apply(),
            this);

        for (const key of [KEY_INDICATOR_ORDER, KEY_DISABLED_INDICATORS])
            this._settings.connectObject(`changed::${key}`, () => this.apply(), this);

        this.apply();
    }

    _builtinPropMap() {
        const map = new Map();
        if (!this._quickSettings)
            return map;

        for (const [prop, val] of Object.entries(this._quickSettings)) {
            if (!prop.startsWith('_') || prop === '_indicators' || prop === '_menu')
                continue;
            if (val && typeof val === 'object' && val.get_parent?.() === this._indicators)
                map.set(val, propToIndicatorId(prop));
        }
        return map;
    }

    _computeIds(items) {
        const propIds = this._builtinPropMap();
        const used = new Set();
        const idOf = new Map();

        for (const item of items) {
            const cached = item._qsmId || this._itemIds?.get(item);
            if (cached && !used.has(cached)) {
                used.add(cached);
                idOf.set(item, cached);
            }
        }

        for (const item of items) {
            if (idOf.has(item))
                continue;

            let id = item._qsmId || propIds.get(item) || item.constructor?.name || 'Indicator';
            if (used.has(id) || id === 'Indicator') {
                const qsItem = item.quickSettingsItems?.[0];
                const qsName = qsItem?.constructor?.name;
                const hint = (qsName && !qsName.startsWith('Quick') ? qsName : null) ||
                    item.accessible_name?.trim() ||
                    qsItem?.title?.trim() ||
                    item.get_children?.().find(c => c.icon_name)?.icon_name?.trim() ||
                    '';

                let alt = hint
                    ? (id === 'Indicator' ? `${hint}Indicator` : `${id}|${hint}`)
                    : id;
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

        return idOf;
    }

    _titleFor(item, id) {
        if (id in BUILTIN_TITLES)
            return BUILTIN_TITLES[id]();

        const qsTitle = item.quickSettingsItems?.find(
            i => typeof i.title === 'string' && i.title.trim())?.title.trim();
        if (qsTitle)
            return qsTitle;

        const accessible = item.accessible_name?.trim();
        return accessible || '';
    }

    _publishAvailable(idOf) {
        const available = {};
        const published = new Set();

        for (const item of this._stockActors) {
            const id = idOf.get(item);
            if (id !== undefined) {
                available[id] = this._titleFor(item, id);
                published.add(item);
            }
        }
        for (const [item, id] of idOf) {
            if (!published.has(item))
                available[id] = this._titleFor(item, id);
        }

        const current = this._settings.get_value(KEY_AVAILABLE_INDICATORS).deep_unpack();
        const curKeys = Object.keys(current);
        const nextKeys = Object.keys(available);
        const changed = curKeys.length !== nextKeys.length ||
            nextKeys.some(k => !(k in current) || current[k] !== available[k]);

        if (changed)
            this._settings.set_value(KEY_AVAILABLE_INDICATORS, new GLib.Variant('a{ss}', available));
    }

    _applyOrder(idOf, order) {
        const byId = new Map();
        for (const [item, id] of idOf)
            byId.set(id, item);

        const arranged = [];
        for (const id of order) {
            const item = byId.get(id);
            if (item)
                arranged.push(item);
        }
        const known = new Set(arranged);
        for (const child of this._indicators.get_children()) {
            if (!known.has(child))
                arranged.push(child);
        }

        arranged.forEach((child, index) => {
            if (this._indicators.get_child_at_index(index) !== child)
                this._indicators.set_child_at_index(child, index);
        });
    }

    _restoreNativeVisibility(item) {
        if (typeof item._syncIndicatorsVisible === 'function')
            item._syncIndicatorsVisible();
        else if (typeof item._sync === 'function')
            item._sync();
        else
            item.visible = true;
    }

    _applyVisibility(idOf, disabled) {
        for (const [item, id] of idOf) {
            if (disabled.has(id)) {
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

    _watchVisibility(idOf) {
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

                    const disabled = new Set(this._settings.get_strv(KEY_DISABLED_INDICATORS));
                    if (disabled.has(id)) {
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

    apply() {
        if (!this._indicators || this._applying)
            return;

        this._applying = true;
        try {
            const items = this._indicators.get_children();
            const idOf = this._computeIds(items);
            this._watchVisibility(idOf);
            this._publishAvailable(idOf);

            const order = this._settings.get_strv(KEY_INDICATOR_ORDER);
            const orderedIds = new Set(order);
            let orderChanged = false;
            for (const [, id] of idOf) {
                if (!orderedIds.has(id)) {
                    order.push(id);
                    orderedIds.add(id);
                    orderChanged = true;
                }
            }
            if (orderChanged)
                this._settings.set_strv(KEY_INDICATOR_ORDER, order);

            const disabled = new Set(this._settings.get_strv(KEY_DISABLED_INDICATORS));
            this._applyOrder(idOf, order);
            this._applyVisibility(idOf, disabled);
        } finally {
            this._applying = false;
        }
    }

    destroy() {
        this._settings?.disconnectObject(this);
        if (this._indicators) {
            this._indicators.disconnectObject(this);
            for (const child of this._indicators.get_children())
                child.disconnectObject(this);

            if (this._originalOrder) {
                const live = new Set(this._indicators.get_children());
                let index = 0;
                for (const item of this._originalOrder) {
                    if (!live.has(item))
                        continue;
                    if (this._indicators.get_child_at_index(index) !== item)
                        this._indicators.set_child_at_index(item, index);
                    index++;
                }
            }
        }

        for (const item of this._hiddenByUs)
            this._restoreNativeVisibility(item);
        this._hiddenByUs.clear();

        this._visibilityWatched = null;
        this._itemIds = null;
        this._stockActors = [];
        this._originalOrder = null;
        this._indicators = null;
        this._quickSettings = null;
        this._settings = null;
    }
}

// SPDX-License-Identifier: MIT
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';
import {gettext as _} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export const DROP_CSS = `
    .qsm-drop-target { background-color: rgba(53, 132, 228, 0.25); }
    .qsm-drop-before { box-shadow: inset 0 2px 0 0 #3584e4; }
    .qsm-drop-after { box-shadow: inset 0 -2px 0 0 #3584e4; }
`;

export function formatElementName(id) {
    return id
        .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
        .replace(/([a-z\d])([A-Z])/g, '$1 $2')
        .replace(/^./, c => c.toUpperCase())
        .trim();
}

export function reorderArray(items, sourceId, targetId, placeAfter) {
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

export function stepArrayItem(items, id, delta) {
    const list = [...items];
    const index = list.indexOf(id);
    const dest = index + delta;
    if (index < 0 || dest < 0 || dest >= list.length)
        return null;

    list.splice(index, 1);
    list.splice(dest, 0, id);
    return list;
}

export function setStringSetMember(settings, key, id, present) {
    const set = new Set(settings.get_strv(key));
    if (present)
        set.add(id);
    else
        set.delete(id);
    settings.set_strv(key, [...set]);
}

export function createSwitchRow(settings, title, subtitle, key) {
    const row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

export function createSpinRow(settings, title, subtitle, key, lower, upper) {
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
    settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

export function createActionButtonRow(title, subtitle, buttonLabel, onClicked) {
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

function dragHandleIconName(widget) {
    const display = widget.get_display() ?? Gdk.Display.get_default();
    const theme = display ? Gtk.IconTheme.get_for_display(display) : null;
    return theme?.has_icon('list-drag-handle-symbolic')
        ? 'list-drag-handle-symbolic'
        : 'open-menu-symbolic';
}

function coerceDropValue(value) {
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

export class ReorderController {
    constructor() {
        this._activeDragId = null;
        this._pendingFocus = null;
        this._handleIcon = null;
    }

    attach(row, id, index, total, onDrop, onMove) {
        this._handleIcon ??= dragHandleIconName(row);
        row.add_prefix(new Gtk.Image({icon_name: this._handleIcon}));

        const dragSource = new Gtk.DragSource({actions: Gdk.DragAction.MOVE});
        dragSource.connect('prepare', () => Gdk.ContentProvider.new_for_value(id));
        dragSource.connect('drag-begin', () => {
            this._activeDragId = id;
        });
        dragSource.connect('drag-end', () => {
            this._activeDragId = null;
        });
        dragSource.connect('drag-cancel', () => {
            this._activeDragId = null;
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
            this._activeDragId !== null &&
            this._activeDragId !== id);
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
            const sourceId = coerceDropValue(value) ?? this._activeDragId;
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
            this._pendingFocus = {id, dir: 'up'};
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
            this._pendingFocus = {id, dir: 'down'};
            onMove(id, 1);
        });
        row.add_suffix(downBtn);

        row._itemId = id;
        row._upBtn = upBtn;
        row._downBtn = downBtn;
    }

    restoreFocus(rows) {
        if (!this._pendingFocus)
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

    destroy() {
        this._activeDragId = null;
        this._pendingFocus = null;
    }
}

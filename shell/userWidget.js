// SPDX-License-Identifier: MIT
import AccountsService from 'gi://AccountsService';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as UserWidget from 'resource:///org/gnome/shell/ui/userWidget.js';

import {KEY_AVATAR_SIZE, KEY_TEXT_SIZE} from '../constants.js';

const MAX_USER_LOAD_RETRIES = 10;

export class UserWidgetController {
    constructor(grid, settings, onReady) {
        this._grid = grid;
        this._settings = settings;
        this._onReady = onReady;
        this._user = null;
        this._widget = null;
        this._retryId = 0;
        this._retryCount = 0;

        this._settings.connectObject(
            `changed::${KEY_AVATAR_SIZE}`, () => this.applyStyle(),
            `changed::${KEY_TEXT_SIZE}`, () => this.applyStyle(),
            this);

        this._ensureWidget();
    }

    get widget() {
        return this._widget;
    }

    _ensureWidget() {
        if (this._widget || !this._grid)
            return;

        try {
            const user = AccountsService.UserManager.get_default()
                .get_user(GLib.get_user_name());
            if (!user) {
                if (this._retryCount >= MAX_USER_LOAD_RETRIES)
                    return;
                this._retryCount++;
                if (this._retryId) {
                    GLib.Source.remove(this._retryId);
                    this._retryId = 0;
                }
                this._retryId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
                    this._retryId = 0;
                    this._ensureWidget();
                    return GLib.SOURCE_REMOVE;
                });
                return;
            }

            this._user = user;
            this._widget = new UserWidget.UserWidget(user);
            this._widget.add_style_class_name('qsm-user-widget');
            this._widget._qsmId = 'UserWidget';

            this._grid.insert_child_at_index(this._widget, 0);
            this._grid.layout_manager.child_set_property(
                this._grid, this._widget, 'column-span', 999);

            user.connectObject(
                'changed', () => this.applyStyle(),
                'notify::is-loaded', () => this.applyStyle(),
                this);

            this.applyStyle();
            this._onReady?.();
        } catch (e) {
            console.error('Quick Settings Manager: failed to create user widget', e);
            this._widget = null;
        }
    }

    applyStyle() {
        const widget = this._widget;
        if (!widget || !this._settings)
            return;

        try {
            const avatarSize = this._settings.get_int(KEY_AVATAR_SIZE);
            const avatar = widget._avatar ?? widget.get_children()
                .find(c => c.constructor?.name === 'Avatar');

            if (avatar && avatar._qsmAvatarSize !== avatarSize) {
                // Use our own styleClass instead of .user-icon, which pins size to 64px.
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
            this._collectLabels(widget, labels);
            for (const label of labels) {
                if (label.style !== textStyle)
                    label.style = textStyle;
            }
        } catch (e) {
            console.error('Quick Settings Manager: failed to style user widget', e);
        }
    }

    _collectLabels(actor, out) {
        if (actor instanceof St.Label && actor.has_style_class_name('user-widget-label'))
            out.push(actor);
        for (const child of actor.get_children())
            this._collectLabels(child, out);
    }

    destroy() {
        if (this._retryId) {
            GLib.Source.remove(this._retryId);
            this._retryId = 0;
        }

        this._settings?.disconnectObject(this);
        this._user?.disconnectObject(this);
        this._widget?.destroy();

        this._widget = null;
        this._user = null;
        this._settings = null;
        this._grid = null;
        this._onReady = null;
    }
}

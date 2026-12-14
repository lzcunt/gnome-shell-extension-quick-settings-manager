// SPDX-License-Identifier: MIT
import Gdk from 'gi://Gdk';
import Gtk from 'gi://Gtk';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {ElementsPage} from './prefs/elementsPage.js';
import {IndicatorsPage} from './prefs/indicatorsPage.js';
import {DROP_CSS} from './prefs/rowControls.js';
import {SystemPage} from './prefs/systemPage.js';

export default class QuickSettingsManagerPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;
        window.set_default_size(680, 760);

        const display = window.get_display() ?? Gdk.Display.get_default();
        let provider = null;
        if (display) {
            provider = new Gtk.CssProvider();
            provider.load_from_string(DROP_CSS);
            Gtk.StyleContext.add_provider_for_display(
                display, provider, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION);
        }

        window.connect('close-request', () => {
            if (provider && display) {
                Gtk.StyleContext.remove_provider_for_display(display, provider);
                provider = null;
            }
            window._settings = null;
            return false;
        });

        window.add(new ElementsPage(settings));
        window.add(new SystemPage(settings));
        window.add(new IndicatorsPage(settings));
    }
}

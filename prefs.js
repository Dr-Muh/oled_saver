// SPDX-License-Identifier: GPL-3.0-or-later
// Preferences window, opened from the Extensions app or with
// `gnome-extensions prefs oled_saver@Dr-Muh.github.com`.
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

function listDir(path) {
    let names = [];
    try {
        let enumerator = Gio.File.new_for_path(path).enumerate_children(
            'standard::name', Gio.FileQueryInfoFlags.NONE, null);
        let info;
        while ((info = enumerator.next_file(null)) !== null)
            names.push(info.get_name());
    } catch {
        // Not there: offer only the configured value.
    }
    return names.sort();
}

function backlightDevices() {
    return listDir('/sys/class/backlight');
}

// Built-in panels show up as e.g. card1-eDP-1; the shell knows them as eDP-1.
function builtinConnectors() {
    return listDir('/sys/class/drm')
        .map(name => name.match(/^card\d+-((?:eDP|LVDS|DSI)-.+)$/)?.[1])
        .filter(Boolean);
}

// A drop-down of `choices` that edits the string setting `key`. The first
// entry, "Automatic", stores an empty string. The current value is always
// offered, even when it isn't found on this machine.
function stringChoiceRow(settings, key, title, subtitle, choices) {
    let current = settings.get_string(key);
    let values = ['', ...new Set([current, ...choices].filter(Boolean))];
    let labels = values.map(value => value || 'Automatic');
    let row = new Adw.ComboRow({
        title,
        subtitle,
        model: Gtk.StringList.new(labels),
        selected: Math.max(0, values.indexOf(current)),
    });
    row.connect('notify::selected', () => {
        let value = values[row.selected];
        if (value !== undefined && value !== settings.get_string(key))
            settings.set_string(key, value);
    });
    return row;
}

function switchRow(settings, key, title, subtitle) {
    let row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

// Grey out a group while its feature is switched off.
function followsFeature(settings, enabledKey, group) {
    settings.bind(enabledKey, group, 'sensitive', Gio.SettingsBindFlags.GET);
    return group;
}

export default class OledSaverPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        let settings = this.getSettings();
        window._settings = settings; // keep alive with the window

        let page = new Adw.PreferencesPage({
            title: this.metadata.name,
            icon_name: 'display-brightness-symbolic',
        });
        window.add(page);

        let features = new Adw.PreferencesGroup({
            title: 'Features',
            description: 'Changes apply immediately.',
        });
        features.add(switchRow(settings, 'auto-dim-enabled', 'Auto-dim',
            'Turn off the built-in panel when an external display is connected ' +
            'and no window, pointer or overview is on it'));
        features.add(switchRow(settings, 'panel-blackout-enabled', 'Panel blackout',
            'Hide the top bar and dock on the built-in panel while it is dimmed'));
        features.add(switchRow(settings, 'panel-autohide-enabled', 'Panel autohide on all monitors',
            'Let Hide Top Bar also hide the panels Multi Monitor Bar adds to other monitors'));
        page.add(features);

        let dim = followsFeature(settings, 'auto-dim-enabled', new Adw.PreferencesGroup({
            title: 'Auto-dim',
        }));
        dim.add(stringChoiceRow(settings, 'backlight-device', 'Backlight device',
            'Name in /sys/class/backlight',
            backlightDevices()));
        dim.add(stringChoiceRow(settings, 'panel-connector', 'Built-in panel',
            'Display connector of the panel to dim', builtinConnectors()));
        let delay = new Adw.SpinRow({
            title: 'Delay',
            subtitle: 'Milliseconds the panel must be idle before it turns off',
            adjustment: new Gtk.Adjustment({lower: 0, upper: 60000, step_increment: 100, page_increment: 1000}),
            value: settings.get_int('dim-delay'),
        });
        delay.connect('notify::value', () => {
            let value = Math.round(delay.value);
            if (value !== settings.get_int('dim-delay'))
                settings.set_int('dim-delay', value);
        });
        dim.add(delay);
        page.add(dim);

        let blackout = followsFeature(settings, 'panel-blackout-enabled', new Adw.PreferencesGroup({
            title: 'Panel blackout',
            description: 'Takes effect while auto-dim has turned the built-in panel off.',
        }));
        blackout.add(switchRow(settings, 'blackout-top-bar', 'Hide top bar', null));
        blackout.add(switchRow(settings, 'blackout-dock', 'Hide dock',
            'Ubuntu Dock or Dash to Dock'));
        page.add(blackout);

        let autohide = followsFeature(settings, 'panel-autohide-enabled', new Adw.PreferencesGroup({
            title: 'Panel autohide',
            description: 'Runs only while Multi Monitor Bar and Hide Top Bar are both enabled. ' +
                'It follows Hide Top Bar’s settings (intellihide, active window, show in overview, ' +
                'mouse sensitive, animation times), so all panels behave the same: ' +
                'change them in Hide Top Bar’s preferences.',
        }));
        page.add(autohide);
    }
}

// SPDX-License-Identifier: GPL-3.0-or-later
// Hide Top Bar only hides the panel on the primary monitor. Multi Monitor Bar
// adds a panel (with app search in the overview) to every other monitor, and
// those panels always stay and keep windows away from their space.
//
// This feature gives the Multi Monitor Bar panels Hide Top Bar's behaviour:
// they hide when a window takes their space ("intellihide"), show in the
// overview, and can be revealed at the screen edge. It runs only while both
// extensions are enabled and follows Hide Top Bar's own settings, so all
// panels behave the same. Neither extension is modified.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

import {AutohidePanel} from './autohidePanel.js';
import {windowOverlapsRect} from './overlap.js';

const MULTI_MONITOR_BAR_UUID = 'multi-monitors-bar@frederykabryan';
const HIDE_TOP_BAR_UUID = 'hidetopbar@mathieu.bidon.ca';
const HIDE_TOP_BAR_SCHEMA = 'org.gnome.shell.extensions.hidetopbar';

// Hide Top Bar's defaults, used if its settings can't be read.
const DEFAULTS = {
    'enable-intellihide': true,
    'enable-active-window': true,
    'show-in-overview': true,
    'mouse-sensitive': false,
    'animation-time-autohide': 0.2,
    'animation-time-overview': 0.4,
};

function isActive(uuid) {
    return Main.extensionManager.lookup(uuid)?.state === ExtensionState.ACTIVE;
}

function loadHideTopBarSettings() {
    try {
        let extension = Main.extensionManager.lookup(HIDE_TOP_BAR_UUID);
        let schemaDir = extension.dir.get_child('schemas');
        let source = Gio.SettingsSchemaSource.new_from_directory(
            schemaDir.get_path(), Gio.SettingsSchemaSource.get_default(), false);
        let schema = source.lookup(HIDE_TOP_BAR_SCHEMA, false);
        return schema ? new Gio.Settings({settings_schema: schema}) : null;
    } catch (error) {
        logError(error, 'OLED Saver: panel autohide uses default Hide Top Bar settings');
        return null;
    }
}

// Multi Monitor Bar names its boxes like the main one; the main one is
// Hide Top Bar's job.
function isSecondaryPanelBox(actor) {
    return actor.name === 'panelBox' && actor !== Main.layoutManager.panelBox;
}

export class PanelAutohide {
    // Configured through Hide Top Bar's settings, not this extension's.
    constructor(_settings) {
        this._running = false;
        this._settings = null;
        this._panels = new Map(); // panel box -> AutohidePanel
        this._windows = new Set();
        this._held = new Set(); // boxes kept shown by the pointer
        this._menu = null;
        this._inOverview = false;
        this._checkSource = null;
        this._pendingAnimation = 'autohide';
    }

    enable() {
        Main.extensionManager.connectObject('extension-state-changed', (_manager, extension) => {
            if (extension.uuid === MULTI_MONITOR_BAR_UUID || extension.uuid === HIDE_TOP_BAR_UUID)
                this._sync();
        }, this);
        this._sync();
    }

    disable() {
        Main.extensionManager.disconnectObject(this);
        this._stop();
    }

    _sync() {
        let wanted = isActive(MULTI_MONITOR_BAR_UUID) && isActive(HIDE_TOP_BAR_UUID);
        if (wanted && !this._running)
            this._start();
        else if (!wanted && this._running)
            this._stop();
    }

    _start() {
        this._running = true;
        this._settings = loadHideTopBarSettings();
        this._inOverview = Main.overview.visible;
        let check = () => this._requestCheck();

        this._settings?.connectObject('changed', check, this);
        Main.overview.connectObject(
            'showing', () => this._onOverview(true),
            'hiding', () => this._onOverview(false), this);
        Main.uiGroup.connectObject(
            'child-added', (_group, actor) => this._addPanel(actor),
            'child-removed', (_group, actor) => this._removePanel(actor), this);
        global.window_group.connectObject(
            'child-added', (_group, actor) => this._watchWindow(actor), this);
        global.display.connectObject(
            'restacked', check,
            'notify::focus-window', check,
            'in-fullscreen-changed', check, this);
        global.workspace_manager.connectObject('active-workspace-changed', check, this);
        Main.layoutManager.connectObject('monitors-changed', check, this);
        Shell.WindowTracker.get_default().connectObject('notify::focus-app', check, this);
        // On Wayland, motion over windows bypasses the stage; the cursor
        // tracker sees all of it.
        global.backend.get_cursor_tracker().connectObject(
            'position-invalidated', () => this._onPointerMoved(), this);

        for (let actor of global.window_group.get_children())
            this._watchWindow(actor);
        for (let actor of Main.uiGroup.get_children())
            this._addPanel(actor);
        this._check();
    }

    _stop() {
        if (!this._running)
            return;
        this._running = false;
        if (this._checkSource !== null)
            GLib.Source.remove(this._checkSource);
        this._checkSource = null;

        for (let object of [
            this._settings, Main.overview, Main.uiGroup, global.window_group,
            global.display, global.workspace_manager, Main.layoutManager,
            Shell.WindowTracker.get_default(), global.backend.get_cursor_tracker(),
        ])
            object?.disconnectObject(this);
        for (let actor of this._windows)
            actor.disconnectObject(this);
        this._windows.clear();
        this._watchMenu(null);

        for (let box of [...this._panels.keys()])
            this._removePanel(box);
        this._held.clear();
        this._settings = null;
    }

    _pref(key) {
        let fallback = DEFAULTS[key];
        if (!this._settings)
            return fallback;
        return typeof fallback === 'boolean'
            ? this._settings.get_boolean(key)
            : this._settings.get_double(key);
    }

    _addPanel(actor) {
        if (!isSecondaryPanelBox(actor) || this._panels.has(actor))
            return;
        this._panels.set(actor, new AutohidePanel(actor));
        actor.connectObject(
            'notify::allocation', () => this._requestCheck(),
            'destroy', () => this._removePanel(actor), this);
        this._requestCheck();
    }

    _removePanel(actor) {
        let panel = this._panels.get(actor);
        if (!panel)
            return;
        this._panels.delete(actor);
        this._held.delete(actor);
        actor.disconnectObject(this);
        panel.destroy();
    }

    _watchWindow(actor) {
        if (!(actor instanceof Meta.WindowActor) || this._windows.has(actor))
            return;
        this._windows.add(actor);
        let check = () => this._requestCheck();
        actor.connectObject(
            'notify::allocation', check,
            'notify::visible', check,
            'destroy', () => {
                this._windows.delete(actor);
                this._requestCheck();
            }, this);
    }

    // Keep an open panel menu's panel shown, and re-check once it closes.
    _watchMenu(menu) {
        if (menu === this._menu)
            return;
        this._menu?.disconnectObject(this);
        this._menu = menu;
        menu?.connectObject('open-state-changed', (_menu, open) => {
            if (!open)
                this._requestCheck();
        }, this);
    }

    _onOverview(showing) {
        this._inOverview = showing;
        this._requestCheck('overview');
    }

    _isHeld(panel, x, y) {
        if (panel.isShown && panel.containsPoint(x, y))
            return true;
        return this._pref('mouse-sensitive') && panel.isPointerAtEdge(x, y);
    }

    _onPointerMoved() {
        if (this._panels.size === 0)
            return;
        let [x, y] = global.get_pointer();
        let changed = false;
        for (let [box, panel] of this._panels) {
            let held = this._isHeld(panel, x, y);
            if (held !== this._held.has(box)) {
                if (held)
                    this._held.add(box);
                else
                    this._held.delete(box);
                changed = true;
            }
        }
        if (changed)
            this._requestCheck();
    }

    _requestCheck(animation = 'autohide') {
        if (animation === 'overview')
            this._pendingAnimation = 'overview';
        if (this._checkSource !== null)
            return;
        this._checkSource = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._checkSource = null;
            this._check();
            return GLib.SOURCE_REMOVE;
        });
    }

    _check() {
        if (!this._running)
            return;
        let animation = this._pendingAnimation;
        this._pendingAnimation = 'autohide';
        let duration = Math.round(1000 * this._pref(`animation-time-${animation}`));
        let intellihide = this._pref('enable-intellihide');
        let activeAppOnly = this._pref('enable-active-window');
        let [x, y] = global.get_pointer();
        let openMenu = null;

        for (let [box, panel] of this._panels) {
            panel.releaseSpace();
            if (!panel.isAllocated)
                continue;
            let monitorIndex = panel.monitorIndex;
            let covered = monitorIndex >= 0 &&
                windowOverlapsRect(monitorIndex, panel.rect, activeAppOnly);
            let menu = panel.activeMenu;
            let held = this._isHeld(panel, x, y);
            if (held)
                this._held.add(box);
            else
                this._held.delete(box);

            let shown;
            if (this._inOverview)
                shown = this._pref('show-in-overview');
            else if (menu || held)
                shown = true;
            else
                shown = intellihide && !covered;

            openMenu ??= menu;
            panel.setShown(shown, duration, shown && covered && !this._inOverview);
        }
        this._watchMenu(openMenu);
    }
}

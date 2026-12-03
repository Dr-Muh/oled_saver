// SPDX-License-Identifier: GPL-3.0-or-later
// Makes the panels and the dock on one monitor invisible, e.g. while the
// OLED panel is dimmed, so they don't keep lighting the same pixels on a dark
// screen.
//
// Covers the main top bar (when that monitor is the primary one), the panels
// Multi Monitor Bar adds to the other monitors, and the Ubuntu Dock / Dash to
// Dock. Only the opacity of an inner actor changes, one the owners never
// animate: everything keeps its place and size, so the work area and the
// windows don't move, and Hide Top Bar, the dock's own autohide and the
// autohide feature (which all move or hide the outer actors) keep working.
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// For a top-level chrome actor, the monitor it is on and the inner actor to
// fade, or null if it isn't a panel or dock (or that kind is switched off).
function blackoutTarget(actor, {topBar, dock}) {
    let layout = Main.layoutManager;
    switch (actor.name) {
    case 'panelBox':
        if (!topBar)
            return null;
        // Main.panel for the main box, Multi Monitor Bar's panel for its
        // boxes (which it names like the main one).
        if (actor === layout.panelBox)
            return {monitorIndex: layout.primaryIndex, target: Main.panel};
        return {monitorIndex: layout.findIndexForActor(actor), target: actor.get_first_child()};
    case 'dashtodockContainer':
        if (!dock)
            return null;
        // The dock animates its container and the dash inside it, but not
        // the box between them ('dashtodockBox').
        return {
            monitorIndex: actor.monitorIndex ?? layout.findIndexForActor(actor),
            target: actor._box ?? null,
        };
    default:
        return null;
    }
}

function targetsOnMonitor(monitorIndex, kinds) {
    let targets = [];
    for (let actor of Main.uiGroup.get_children()) {
        let found = blackoutTarget(actor, kinds);
        if (found?.target && found.monitorIndex === monitorIndex)
            targets.push(found.target);
    }
    return targets;
}

export class PanelBlackout {
    constructor(settings) {
        this._kinds = {
            topBar: settings.get_boolean('blackout-top-bar'),
            dock: settings.get_boolean('blackout-dock'),
        };
        this._connector = null;
        this._hidden = new Set(); // actors we made invisible
        this._syncSource = null;
    }

    enable() {
        // Multi Monitor Bar and the dock rebuild their actors when monitors
        // or their settings change.
        let sync = () => this._requestSync();
        Main.layoutManager.connectObject('monitors-changed', sync, this);
        Main.uiGroup.connectObject('child-added', sync, 'child-removed', sync, this);
    }

    disable() {
        Main.layoutManager.disconnectObject(this);
        Main.uiGroup.disconnectObject(this);
        if (this._syncSource !== null)
            GLib.Source.remove(this._syncSource);
        this._syncSource = null;
        this._connector = null;
        this._sync();
    }

    /**
     * Hide the panels on the monitor at `connector` (e.g. 'eDP-1'), or pass
     * null to show them again.
     */
    setDarkConnector(connector) {
        if (connector === this._connector)
            return;
        this._connector = connector;
        this._sync();
    }

    _requestSync() {
        if (this._syncSource !== null)
            return;
        this._syncSource = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._syncSource = null;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _sync() {
        let wanted = new Set();
        if (this._connector !== null) {
            // Looked up each time: unplugging a monitor renumbers the rest.
            let index = global.backend.get_monitor_manager()
                .get_monitor_for_connector(this._connector);
            if (typeof index === 'number' && index >= 0)
                wanted = new Set(targetsOnMonitor(index, this._kinds));
        }

        for (let panel of this._hidden) {
            if (!wanted.has(panel))
                this._show(panel);
        }
        for (let panel of wanted) {
            if (!this._hidden.has(panel))
                this._hide(panel);
        }
    }

    _hide(panel) {
        // Nobody sees this happen: the screen is going dark.
        panel.opacity = 0;
        panel.connectObject('destroy', () => this._hidden.delete(panel), this);
        this._hidden.add(panel);
    }

    _show(panel) {
        panel.disconnectObject(this);
        panel.opacity = 255;
        this._hidden.delete(panel);
    }
}

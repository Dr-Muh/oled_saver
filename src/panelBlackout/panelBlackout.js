// Makes the panels on one monitor invisible, e.g. while the OLED panel is
// dimmed, so they don't keep lighting the same pixels on a dark screen.
//
// Covers the main top bar (when that monitor is the primary one) and the
// panels Multi Monitor Bar adds to the other monitors. Only the panel's
// opacity changes: the box around it keeps its place and size, so the work
// area and the windows don't move, and Hide Top Bar (which moves and hides
// the box) and the autohide feature (which slides the panel) keep working.
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

// The panel inside a panel box: Main.panel for the main box, Multi Monitor
// Bar's panel for its boxes (which it names like the main one).
function panelsOnMonitor(monitorIndex) {
    let panels = [];
    for (let box of Main.uiGroup.get_children()) {
        if (box.name !== 'panelBox')
            continue;
        let panel = box === Main.layoutManager.panelBox ? Main.panel : box.get_first_child();
        let boxMonitor = box === Main.layoutManager.panelBox
            ? Main.layoutManager.primaryIndex
            : Main.layoutManager.findIndexForActor(box);
        if (panel && boxMonitor === monitorIndex)
            panels.push(panel);
    }
    return panels;
}

export class PanelBlackout {
    constructor() {
        this._connector = null;
        this._hidden = new Set(); // panels we made invisible
        this._syncSource = null;
    }

    enable() {
        // Multi Monitor Bar rebuilds its panels when monitors change.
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
                wanted = new Set(panelsOnMonitor(index));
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

// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SwitcherPopup from 'resource:///org/gnome/shell/ui/switcherPopup.js';
import {EventEmitter} from 'resource:///org/gnome/shell/misc/signals.js';

// The backlight is set through systemd-logind, which lets the user of the
// active session change it without root, udev rules or helper tools, and
// read back from sysfs, which anyone may read.
const BACKLIGHT_SYSFS = '/sys/class/backlight';

// Settings are user input; keep the name from escaping the sysfs directory.
function checkDeviceName(device) {
    if (!/^[A-Za-z0-9_.:-]+$/.test(device) || device.startsWith('.'))
        throw new Error(`Invalid backlight device name: '${device}'`);
}

function readBacklight(device, attribute = 'brightness') {
    checkDeviceName(device);
    let file = Gio.File.new_for_path(`${BACKLIGHT_SYSFS}/${device}/${attribute}`);
    return new Promise((resolve, reject) => {
        file.load_contents_async(null, (_file, result) => {
            try {
                let [, contents] = file.load_contents_finish(result);
                let value = Number.parseInt(new TextDecoder().decode(contents).trim(), 10);
                if (Number.isNaN(value))
                    throw new Error(`Unreadable ${attribute} for ${device}`);
                resolve(value);
            } catch (error) {
                reject(error);
            }
        });
    });
}

function writeBacklight(device, value) {
    checkDeviceName(device);
    return new Promise((resolve, reject) => {
        // "auto" is the caller's session or, as for GNOME Shell (which runs
        // as a user service), the user's graphical session.
        Gio.DBus.system.call(
            'org.freedesktop.login1',
            '/org/freedesktop/login1/session/auto',
            'org.freedesktop.login1.Session',
            'SetBrightness',
            new GLib.Variant('(ssu)', ['backlight', device, value]),
            null, Gio.DBusCallFlags.NONE, -1, null,
            (connection, result) => {
                try {
                    connection.call_finish(result);
                    resolve();
                } catch (error) {
                    reject(error);
                }
            });
    });
}

// The backlight GNOME Settings Daemon would pick: firmware interfaces are
// the most reliable, raw driver interfaces the last resort.
const BACKLIGHT_TYPE_ORDER = ['firmware', 'platform', 'raw'];

function detectBacklightDevice() {
    let devices = [];
    try {
        let enumerator = Gio.File.new_for_path(BACKLIGHT_SYSFS).enumerate_children(
            'standard::name', Gio.FileQueryInfoFlags.NONE, null);
        let info;
        while ((info = enumerator.next_file(null)) !== null) {
            let name = info.get_name();
            let type = '';
            try {
                let [, contents] = Gio.File.new_for_path(`${BACKLIGHT_SYSFS}/${name}/type`)
                    .load_contents(null);
                type = new TextDecoder().decode(contents).trim();
            } catch {
                // No type: rank it last.
            }
            let rank = BACKLIGHT_TYPE_ORDER.indexOf(type);
            devices.push({name, rank: rank < 0 ? BACKLIGHT_TYPE_ORDER.length : rank});
        }
    } catch (error) {
        logError(error, 'OLED Saver: no backlight found');
    }
    devices.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
    return devices[0]?.name ?? null;
}

// The connector Mutter marks as the built-in panel, e.g. 'eDP-1'.
function detectBuiltinConnector() {
    let monitorManager = global.backend.get_monitor_manager();
    return monitorManager.get_monitors().find(monitor => monitor.is_builtin())
        ?.get_connector() ?? null;
}

function getBuiltinMonitorIndex(connector) {
    if (connector === null)
        return -1;
    let monitorManager = global.backend.get_monitor_manager();
    let index = monitorManager.get_monitor_for_connector(connector);
    return typeof index === 'number' ? index : -1;
}

function hasVisibleWindowOnMonitor(monitorIndex) {
    let workspace = global.workspace_manager.get_active_workspace();
    for (let actor of global.get_window_actors()) {
        let window = actor.meta_window;
        if (window.get_window_type() === Meta.WindowType.NORMAL &&
            !window.minimized && !window.skip_taskbar &&
            window.get_monitor() === monitorIndex &&
            window.located_on_workspace(workspace))
            return true;
    }
    return false;
}

function isPointerOnMonitor(monitorIndex) {
    let [pointerX, pointerY] = global.get_pointer();
    let geometry = global.display.get_monitor_geometry(monitorIndex);
    return pointerX >= geometry.x &&
        pointerX < geometry.x + geometry.width &&
        pointerY >= geometry.y &&
        pointerY < geometry.y + geometry.height;
}

function isOverviewVisible() {
    return Main.overview.visible || Main.overview.visibleTarget === true;
}

function isWindowSwitcherVisible() {
    return Main.uiGroup.get_children().some(actor =>
        actor instanceof SwitcherPopup.SwitcherPopup && actor.visible);
}

// Emits 'dimmed-changed' (dimmed: boolean) when it decides to turn the
// built-in panel off or back on, before the backlight changes.
// Shared by all instances: when the settings change, the feature is
// restarted, and the new instance must not read the brightness before the
// old one has restored it.
let backlightQueue = Promise.resolve();

export class InternalDim extends EventEmitter {
    constructor(settings) {
        super();
        this._settings = settings;
        this._dimDelay = 0;
        this._signalIds = [];
        this._checkSource = null;
        this._dimSource = null;
        this._lastPointerMonitor = null;
        this._connectorSetting = null;
        this._device = null;
        this._originalValue = null;
        this._dimmed = false;
        this._wantDimmed = false;
    }

    enable() {
        // Empty settings mean "detect automatically".
        this._connectorSetting = this._settings.get_string('panel-connector');
        this._device = this._settings.get_string('backlight-device') || detectBacklightDevice();
        this._dimDelay = this._settings.get_int('dim-delay');
        this._connect(global.display, 'window-created');
        this._connect(global.display, 'window-entered-monitor');
        this._connect(global.display, 'window-left-monitor');
        this._connect(global.display, 'grab-op-begin');
        this._connect(global.display, 'grab-op-end');
        this._connect(global.display, 'notify::focus-window');
        this._connect(global.workspace_manager, 'active-workspace-changed');
        this._connect(global.backend.get_monitor_manager(), 'monitors-changed');
        this._connect(Main.overview, 'showing');
        this._connect(Main.overview, 'hidden');
        // On Wayland, motion over client windows bypasses the stage, so watch
        // the cursor tracker and only check when the pointer changes monitor.
        this._connect(global.backend.get_cursor_tracker(), 'position-invalidated', () => {
            let monitor = global.display.get_current_monitor();
            if (monitor !== this._lastPointerMonitor) {
                this._lastPointerMonitor = monitor;
                this._requestCheck();
            }
        });
        this._connect(global.stage, 'captured-event', (_actor, event) => {
            let type = event.type();
            if (type === Clutter.EventType.KEY_PRESS ||
                type === Clutter.EventType.KEY_RELEASE)
                this._requestCheck();
            return Clutter.EVENT_PROPAGATE;
        });
        this._check();
    }

    disable() {
        if (this._checkSource !== null)
            GLib.Source.remove(this._checkSource);
        this._checkSource = null;
        this._cancelPendingDim();

        for (let [object, id] of this._signalIds)
            object.disconnect(id);
        this._signalIds = [];

        // Always queue: a _dim() may still be in flight, and _restore()
        // is a no-op when nothing was dimmed.
        this._setWantDimmed(false);
        this._queue(() => this._restore());
    }

    // Connector of the built-in panel, e.g. 'eDP-1', or null when there is
    // none (e.g. the lid is closed and the panel is off).
    get connector() {
        return this._connectorSetting || detectBuiltinConnector();
    }

    get isDimmed() {
        return this._wantDimmed;
    }

    _setWantDimmed(dimmed) {
        if (dimmed === this._wantDimmed)
            return;
        this._wantDimmed = dimmed;
        this.emit('dimmed-changed', dimmed);
    }

    _connect(object, signal, callback = () => this._requestCheck()) {
        this._signalIds.push([object, object.connect(signal, callback)]);
    }

    _requestCheck() {
        if (this._checkSource !== null)
            return;
        this._checkSource = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._checkSource = null;
            this._check();
            return GLib.SOURCE_REMOVE;
        });
    }

    _isDocked() {
        return global.display.get_n_monitors() > 1;
    }

    _check() {
        if (this._connectorSetting === null || this._device === null)
            return;
        // A missing panel (e.g. lid closed) is never dimmed, so the
        // backlight is restored before it comes back.
        let monitorIndex = getBuiltinMonitorIndex(this.connector);
        let shouldDim = monitorIndex >= 0 && this._isDocked() &&
            !hasVisibleWindowOnMonitor(monitorIndex) &&
            !isPointerOnMonitor(monitorIndex) &&
            !isOverviewVisible() && !isWindowSwitcherVisible();
        if (!shouldDim)
            this._cancelPendingDim();
        if (shouldDim === this._wantDimmed)
            return;
        if (shouldDim) {
            // Delay dimming so brushing the pointer across the panel
            // doesn't make it flicker.
            if (this._dimSource !== null)
                return;
            this._dimSource = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._dimDelay, () => {
                this._dimSource = null;
                this._setWantDimmed(true);
                this._queue(() => this._dim());
                return GLib.SOURCE_REMOVE;
            });
        } else {
            this._setWantDimmed(false);
            this._queue(() => this._restore());
        }
    }

    _cancelPendingDim() {
        if (this._dimSource !== null)
            GLib.Source.remove(this._dimSource);
        this._dimSource = null;
    }

    _queue(operation) {
        backlightQueue = backlightQueue
            .then(operation)
            .catch(error => logError(error, 'OLED Saver: auto-dim'));
    }

    async _dim() {
        if (this._dimmed || !this._wantDimmed || !this._isDocked())
            return;
        let value = await readBacklight(this._device);
        // Already off: GNOME Shell restarted while the panel was dimmed.
        // Restoring 0 would leave it dark for good.
        if (value === 0)
            value = await readBacklight(this._device, 'max_brightness');
        this._originalValue = value;
        await writeBacklight(this._device, 0);
        this._dimmed = true;
    }

    async _restore() {
        if (!this._dimmed || this._wantDimmed || this._originalValue === null)
            return;
        let value = this._originalValue;
        this._originalValue = null;
        await writeBacklight(this._device, value);
        this._dimmed = false;
    }
}

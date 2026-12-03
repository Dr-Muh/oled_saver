import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SwitcherPopup from 'resource:///org/gnome/shell/ui/switcherPopup.js';
import {EventEmitter} from 'resource:///org/gnome/shell/misc/signals.js';

const BRIGHTNESSCTL = '/usr/bin/brightnessctl';

function runBrightnessctl(args) {
    return new Promise((resolve, reject) => {
        let process;
        try {
            process = Gio.Subprocess.new(
                [BRIGHTNESSCTL, ...args],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
            );
        } catch (error) {
            reject(error);
            return;
        }

        process.communicate_utf8_async(null, null, (subprocess, result) => {
            try {
                let [, stdout, stderr] = subprocess.communicate_utf8_finish(result);
                if (!subprocess.get_successful())
                    reject(new Error(stderr.trim() || 'brightnessctl failed'));
                else
                    resolve(stdout.trim());
            } catch (error) {
                reject(error);
            }
        });
    });
}

function getBuiltinMonitorIndex(connector) {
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
// built-in panel off or back on, before brightnessctl runs.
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
        this._connector = null;
        this._device = null;
        this._originalValue = null;
        this._dimmed = false;
        this._wantDimmed = false;
    }

    enable() {
        this._connector = this._settings.get_string('panel-connector');
        this._device = this._settings.get_string('backlight-device');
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

    // Connector of the built-in panel, e.g. 'eDP-1'.
    get connector() {
        return this._connector;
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
        if (this._connector === null)
            return;
        // A missing panel (e.g. lid closed) is never dimmed, so the
        // backlight is restored before it comes back.
        let monitorIndex = getBuiltinMonitorIndex(this._connector);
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
            .catch(error => logError(error, 'Internal Display Auto-Dim: auto-dim'));
    }

    async _dim() {
        if (this._dimmed || !this._wantDimmed || !this._isDocked())
            return;
        this._originalValue = await runBrightnessctl(['-d', this._device, 'get']);
        await runBrightnessctl(['-d', this._device, 'set', '0']);
        this._dimmed = true;
    }

    async _restore() {
        if (!this._dimmed || this._wantDimmed || this._originalValue === null)
            return;
        let value = this._originalValue;
        this._originalValue = null;
        await runBrightnessctl(['-d', this._device, 'set', value]);
        this._dimmed = false;
    }
}

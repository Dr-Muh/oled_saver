import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const BRIGHTNESSCTL = '/usr/bin/brightnessctl';
const BACKLIGHT_DEVICE = 'amdgpu_bl1';
const CHECK_INTERVAL_MS = 1500;

let extension = null;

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
    if (typeof index === 'number' && index >= 0)
        return index;
    return global.display.get_n_monitors() - 1;
}

function hasVisibleWindowOnMonitor(monitorIndex) {
    for (let actor of global.get_window_actors()) {
        let window = actor.meta_window;
        if (window.get_window_type() === Meta.WindowType.NORMAL &&
            !window.minimized && !window.skip_taskbar &&
            window.get_monitor() === monitorIndex)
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
    return Main.wm._switcherPopup?.visible === true;
}

class InternalDim {
    constructor() {
        this._signalIds = [];
        this._timer = null;
        this._connector = null;
        this._device = null;
        this._originalValue = null;
        this._dimmed = false;
        this._operation = Promise.resolve();
    }

    enable() {
        this._connector = 'eDP-1';
        this._device = BACKLIGHT_DEVICE;
        this._timer = setInterval(() => this._check(), CHECK_INTERVAL_MS);
        this._check();
    }

    disable() {
        if (this._timer !== null)
            clearInterval(this._timer);
        this._timer = null;

        for (let [object, id] of this._signalIds)
            object.disconnect(id);
        this._signalIds = [];

        if (this._dimmed)
            this._queue(() => this._restore());
    }

    _connect(object, signal) {
        this._signalIds.push([object, object.connect(signal, () => this._check())]);
    }

    _isDocked() {
        return global.display.get_n_monitors() > 1;
    }

    _check() {
        if (this._connector === null)
            return;
        let monitorIndex = getBuiltinMonitorIndex(this._connector);
        if (monitorIndex < 0)
            return;
        let docked = this._isDocked();
        let occupied = hasVisibleWindowOnMonitor(monitorIndex);
        let pointerOnInternal = isPointerOnMonitor(monitorIndex);
        let overviewVisible = isOverviewVisible();
        let switcherVisible = isWindowSwitcherVisible();
        let shouldDim = docked && !occupied && !pointerOnInternal &&
            !overviewVisible && !switcherVisible;
        if (shouldDim && !this._dimmed)
            this._queue(() => this._dim());
        else if (!shouldDim && this._dimmed)
            this._queue(() => this._restore());
    }

    _queue(operation) {
        this._operation = this._operation
            .then(operation)
            .catch(error => logError(error, 'Internal Display Auto-Dim'));
    }

    async _dim() {
        if (this._dimmed || !this._isDocked())
            return;
        this._originalValue = await runBrightnessctl(['-d', this._device, 'get']);
        await runBrightnessctl(['-d', this._device, 'set', '0']);
        this._dimmed = true;
    }

    async _restore() {
        if (!this._dimmed || this._originalValue === null)
            return;
        let value = this._originalValue;
        this._originalValue = null;
        await runBrightnessctl(['-d', this._device, 'set', value]);
        this._dimmed = false;
    }
}

export default class Extension {
    enable() {
        extension = new InternalDim();
        extension.enable();
    }

    disable() {
        extension?.disable();
        extension = null;
    }
}
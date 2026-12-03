// SPDX-License-Identifier: GPL-3.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as SwitcherPopup from 'resource:///org/gnome/shell/ui/switcherPopup.js';
import {EndSessionDialog} from 'resource:///org/gnome/shell/ui/endSessionDialog.js';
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

function readText(path, cancellable = null) {
    let file = Gio.File.new_for_path(path);
    return new Promise((resolve, reject) => {
        file.load_contents_async(cancellable, (_file, result) => {
            try {
                let [, contents] = file.load_contents_finish(result);
                resolve(new TextDecoder().decode(contents).trim());
            } catch (error) {
                reject(error);
            }
        });
    });
}

function listDirectory(path, cancellable) {
    let dir = Gio.File.new_for_path(path);
    return new Promise((resolve, reject) => {
        dir.enumerate_children_async('standard::name', Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, cancellable, (_dir, result) => {
                let enumerator;
                try {
                    enumerator = dir.enumerate_children_finish(result);
                } catch (error) {
                    reject(error);
                    return;
                }
                let names = [];
                let next = () => enumerator.next_files_async(16, GLib.PRIORITY_DEFAULT,
                    cancellable, (_enumerator, nextResult) => {
                        try {
                            let infos = enumerator.next_files_finish(nextResult);
                            if (infos.length === 0) {
                                resolve(names);
                                return;
                            }
                            names.push(...infos.map(info => info.get_name()));
                            next();
                        } catch (error) {
                            reject(error);
                        }
                    });
                next();
            });
    });
}

async function readBacklight(device, attribute = 'brightness') {
    checkDeviceName(device);
    let text = await readText(`${BACKLIGHT_SYSFS}/${device}/${attribute}`);
    let value = Number.parseInt(text, 10);
    if (Number.isNaN(value))
        throw new Error(`Unreadable ${attribute} for ${device}`);
    return value;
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

async function detectBacklightDevice(cancellable) {
    let devices = [];
    for (let name of await listDirectory(BACKLIGHT_SYSFS, cancellable)) {
        let type = '';
        try {
            type = await readText(`${BACKLIGHT_SYSFS}/${name}/type`, cancellable);
        } catch (error) {
            if (error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                throw error;
            // No type: rank it last.
        }
        let rank = BACKLIGHT_TYPE_ORDER.indexOf(type);
        devices.push({name, rank: rank < 0 ? BACKLIGHT_TYPE_ORDER.length : rank});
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

// How long logging out or shutting down may wait for the backlight.
const SESSION_END_TIMEOUT_MS = 2000;
// If the session goes on after all (an app blocked the logout and it was
// cancelled), dimming resumes after this.
const SESSION_END_GRACE_S = 60;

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
export class InternalDim extends EventEmitter {
    /**
     * @param {Gio.Settings} settings
     * @param {object} shared state that outlives a restart of the feature
     *   (see extension.js): when the settings change, the feature restarts,
     *   and the new instance must not read the brightness before the old one
     *   has restored it, so all instances queue on the same promise.
     */
    constructor(settings, shared) {
        super();
        this._settings = settings;
        this._shared = shared;
        this._shared.backlightQueue ??= Promise.resolve();
        this._sessionEndWait = null;
        this._cancellable = null;
        this._dimDelay = 0;
        this._signalIds = [];
        this._checkSource = null;
        this._dimSource = null;
        this._sessionEndSource = null;
        this._sessionEnding = false;
        this._originalConfirm = null;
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
        this._dimDelay = this._settings.get_int('dim-delay');
        this._cancellable = new Gio.Cancellable();
        let device = this._settings.get_string('backlight-device');
        if (device) {
            this._setDevice(device);
        } else {
            detectBacklightDevice(this._cancellable)
                .then(detected => this._setDevice(detected))
                .catch(error => {
                    if (!error.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                        logError(error, 'OLED Saver: detecting the backlight');
                });
        }

        this._hookSessionEnd();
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
        this._cancellable?.cancel();
        this._cancellable = null;
        if (this._checkSource !== null)
            GLib.Source.remove(this._checkSource);
        this._checkSource = null;
        this._cancelPendingDim();
        if (this._sessionEndSource !== null)
            GLib.Source.remove(this._sessionEndSource);
        this._sessionEndSource = null;
        this._stopWaitingForSessionEnd();
        this._unhookSessionEnd();

        for (let [object, id] of this._signalIds)
            object.disconnect(id);
        this._signalIds = [];

        // Always queue: a _dim() may still be in flight, and _restore()
        // is a no-op when nothing was dimmed.
        this._setWantDimmed(false);
        this._queue(() => this._restore());
    }

    // Nothing dims until the backlight device is known.
    _setDevice(device) {
        if (this._cancellable === null) // disabled meanwhile
            return;
        if (device === null) {
            log('OLED Saver: no backlight device found, auto-dim stays off');
            return;
        }
        this._device = device;

        // GNOME Shell exits on reboot and logout without disabling
        // extensions, so the panel can still be off from the last session.
        // systemd then saved 0 and raised it to a dim minimum at boot: put
        // back the brightness saved before turning the panel off instead.
        let saved = this._settings.get_int('saved-brightness');
        if (saved >= 0) {
            this._originalValue = saved;
            this._dimmed = true;
            this._queue(() => this._restore());
        }
        this._requestCheck();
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
        let shouldDim = !this._sessionEnding && monitorIndex >= 0 && this._isDocked() &&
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

    // GNOME Shell exits on logout, reboot and shutdown without disabling
    // extensions, which would leave the panel off on the login screen (and
    // systemd would save 0 as its brightness on shutdown). The end-session
    // dialog runs _confirm() for its buttons and when its countdown ends,
    // before telling the session manager: restore the backlight first.
    _hookSessionEnd() {
        let feature = this;
        let originalConfirm = EndSessionDialog.prototype._confirm;
        this._originalConfirm = originalConfirm;
        EndSessionDialog.prototype._confirm = async function (...args) {
            try {
                await feature._prepareForSessionEnd();
            } catch (error) {
                logError(error, 'OLED Saver: restoring backlight before session end');
            }
            return originalConfirm.apply(this, args);
        };
    }

    _unhookSessionEnd() {
        if (this._originalConfirm === null)
            return;
        EndSessionDialog.prototype._confirm = this._originalConfirm;
        this._originalConfirm = null;
    }

    async _prepareForSessionEnd() {
        this._sessionEnding = true;
        this._cancelPendingDim();
        if (this._sessionEndSource !== null)
            GLib.Source.remove(this._sessionEndSource);
        this._sessionEndSource = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT,
            SESSION_END_GRACE_S, () => {
                this._sessionEndSource = null;
                this._sessionEnding = false;
                this._requestCheck();
                return GLib.SOURCE_REMOVE;
            });

        this._setWantDimmed(false);
        this._queue(() => this._restore());
        let restored = this._shared.backlightQueue;
        // Never hold up the logout for long if logind doesn't answer.
        this._stopWaitingForSessionEnd();
        let timeout = new Promise(resolve => {
            let id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SESSION_END_TIMEOUT_MS, () => {
                this._sessionEndWait = null;
                resolve();
                return GLib.SOURCE_REMOVE;
            });
            this._sessionEndWait = {id, resolve};
        });
        await Promise.race([restored, timeout]);
        this._stopWaitingForSessionEnd();
    }

    // Removes the timeout and lets a waiting logout go ahead.
    _stopWaitingForSessionEnd() {
        if (this._sessionEndWait === null)
            return;
        let {id, resolve} = this._sessionEndWait;
        this._sessionEndWait = null;
        GLib.Source.remove(id);
        resolve();
    }

    _cancelPendingDim() {
        if (this._dimSource !== null)
            GLib.Source.remove(this._dimSource);
        this._dimSource = null;
    }

    _queue(operation) {
        this._shared.backlightQueue = this._shared.backlightQueue
            .then(operation)
            .catch(error => logError(error, 'OLED Saver: auto-dim'));
    }

    async _dim() {
        if (this._dimmed || !this._wantDimmed || !this._isDocked())
            return;
        let value = await readBacklight(this._device);
        // Already off with nothing saved (e.g. set to 0 by hand): restoring 0
        // would leave the panel dark for good.
        if (value === 0)
            value = await readBacklight(this._device, 'max_brightness');
        this._originalValue = value;
        // Saved first: if the session ends before _restore(), the next
        // enable() restores it.
        this._settings.set_int('saved-brightness', value);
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
        this._settings.set_int('saved-brightness', -1);
    }
}

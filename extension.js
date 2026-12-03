// SPDX-License-Identifier: GPL-3.0-or-later
// Entry point. Each feature lives in its own module under src/ and exposes
// enable()/disable(); this file only starts and stops them, following the
// settings (see prefs.js and schemas/).
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {InternalDim} from './src/autoDim/internalDim.js';
import {PanelAutohide} from './src/panelAutohide/panelAutohide.js';
import {PanelBlackout} from './src/panelBlackout/panelBlackout.js';

// `enabledKey` switches a feature on and off; a change to any of `keys`
// restarts it, so features only read their settings in enable().
const FEATURES = [
    {
        // Turn off the built-in OLED panel when docked and idle
        Feature: InternalDim,
        enabledKey: 'auto-dim-enabled',
        keys: ['backlight-device', 'panel-connector', 'dim-delay'],
    },
    {
        // Hide Top Bar behaviour for Multi Monitor Bar's panels
        Feature: PanelAutohide,
        enabledKey: 'panel-autohide-enabled',
        keys: [],
    },
    {
        // Make the panels and dock on a dark monitor invisible
        Feature: PanelBlackout,
        enabledKey: 'panel-blackout-enabled',
        keys: ['blackout-top-bar', 'blackout-dock'],
    },
];

const LOG_PREFIX = 'OLED Saver';

export default class OledSaverExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._running = new Map(); // feature spec -> running instance
        // State a feature keeps across its own restarts.
        this._shared = new Map(); // feature spec -> object

        for (let spec of FEATURES) {
            let restart = () => {
                this._stopFeature(spec);
                this._syncFeature(spec);
            };
            this._settings.connectObject(
                `changed::${spec.enabledKey}`, () => this._syncFeature(spec), this);
            for (let key of spec.keys)
                this._settings.connectObject(`changed::${key}`, restart, this);
            this._syncFeature(spec);
        }
    }

    disable() {
        this._settings.disconnectObject(this);
        for (let spec of [...FEATURES].reverse())
            this._stopFeature(spec);
        this._running = null;
        this._shared = null;
        this._settings = null;
    }

    _syncFeature(spec) {
        let wanted = this._settings.get_boolean(spec.enabledKey);
        if (wanted && !this._running.has(spec))
            this._startFeature(spec);
        else if (!wanted && this._running.has(spec))
            this._stopFeature(spec);
    }

    _startFeature(spec) {
        if (!this._shared.has(spec))
            this._shared.set(spec, {});
        let feature = new spec.Feature(this._settings, this._shared.get(spec));
        try {
            feature.enable();
        } catch (error) {
            // One broken feature must not take the others down.
            logError(error, `${LOG_PREFIX}: ${spec.Feature.name}`);
            try {
                feature.disable();
            } catch (cleanupError) {
                logError(cleanupError, `${LOG_PREFIX}: ${spec.Feature.name}`);
            }
            return;
        }
        this._running.set(spec, feature);
        this._connectFeatures();
    }

    _stopFeature(spec) {
        let feature = this._running.get(spec);
        if (!feature)
            return;
        this._running.delete(spec);
        feature.disconnectObject?.(this);
        this._connectFeatures();
        try {
            feature.disable();
        } catch (error) {
            logError(error, `${LOG_PREFIX}: ${spec.Feature.name}`);
        }
    }

    _get(Feature) {
        for (let [spec, feature] of this._running) {
            if (spec.Feature === Feature)
                return feature;
        }
        return null;
    }

    // The features don't know each other; links between them live here.
    // Called whenever a feature starts or stops.
    _connectFeatures() {
        for (let feature of this._running.values())
            feature.disconnectObject?.(this);

        let dim = this._get(InternalDim);
        let blackout = this._get(PanelBlackout);

        // While the OLED panel is dimmed, its top bar and dock go invisible too.
        if (blackout) {
            let sync = () => blackout.setDarkConnector(dim?.isDimmed ? dim.connector : null);
            dim?.connectObject('dimmed-changed', sync, this);
            sync();
        }
    }
}

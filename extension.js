// Entry point. Each feature lives in its own module under src/ and exposes
// enable()/disable(); this file only starts and stops them.
import {InternalDim} from './src/autoDim/internalDim.js';
import {PanelAutohide} from './src/panelAutohide/panelAutohide.js';
import {PanelBlackout} from './src/panelBlackout/panelBlackout.js';

const FEATURES = [
    InternalDim,   // Turn off the built-in OLED panel when docked and idle
    PanelAutohide, // Hide Top Bar behaviour for Multi Monitor Bar's panels
    PanelBlackout, // Make the panels and dock on a dark monitor invisible
];

export default class Extension {
    enable() {
        this._features = [];
        for (let Feature of FEATURES) {
            let feature = new Feature();
            try {
                feature.enable();
                this._features.push(feature);
            } catch (error) {
                // One broken feature must not take the others down.
                logError(error, `Internal Display Auto-Dim: ${Feature.name}`);
                try {
                    feature.disable();
                } catch (cleanupError) {
                    logError(cleanupError, `Internal Display Auto-Dim: ${Feature.name}`);
                }
            }
        }
        this._connectFeatures();
    }

    // The features don't know each other; links between them live here.
    _connectFeatures() {
        let dim = this._features.find(feature => feature instanceof InternalDim);
        let blackout = this._features.find(feature => feature instanceof PanelBlackout);

        // While the OLED panel is dimmed, its top bar and dock go invisible too.
        if (dim && blackout) {
            let sync = () => blackout.setDarkConnector(dim.isDimmed ? dim.connector : null);
            dim.connectObject('dimmed-changed', sync, this);
            sync();
        }
    }

    disable() {
        for (let feature of this._features)
            feature.disconnectObject?.(this);
        for (let feature of this._features.reverse()) {
            try {
                feature.disable();
            } catch (error) {
                logError(error, `Internal Display Auto-Dim: ${feature.constructor.name}`);
            }
        }
        this._features = [];
    }
}

// Entry point. Each feature lives in its own module under src/ and exposes
// enable()/disable(); this file only starts and stops them.
import {InternalDim} from './src/autoDim/internalDim.js';
import {PanelAutohide} from './src/panelAutohide/panelAutohide.js';

const FEATURES = [
    InternalDim,   // Turn off the built-in OLED panel when docked and idle
    PanelAutohide, // Hide Top Bar behaviour for Multi Monitor Bar's panels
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
    }

    disable() {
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

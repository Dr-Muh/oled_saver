// SPDX-License-Identifier: GPL-3.0-or-later
// The show/hide behaviour and the unredirect handling follow Hide Top Bar's
// panelVisibilityManager.js (https://gitlab.gnome.org/tuxor1337/hidetopbar,
// GPL-3.0-or-later).
//
// Shows and hides one secondary panel box created by Multi Monitor Bar.
//
// Multi Monitor Bar keeps its box at a fixed position and size (it re-applies
// the geometry when anything else moves it), but the box clips its children.
// So the box stays put and only the panel inside it slides out of view, the
// same way Hide Top Bar slides the main panel off the screen.
import Clutter from 'gi://Clutter';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export class AutohidePanel {
    constructor(box) {
        this._box = box;
        this._shown = true;
        this._unredirectDisabled = false;
        this._originalStruts = null;
        this.releaseSpace();
    }

    // Let windows use the space under the panel; hiding the panel when they
    // do is the point of this feature. The box is only tracked as chrome
    // after Main.uiGroup reports it as added, so callers retry this.
    releaseSpace() {
        if (this._originalStruts !== null)
            return;
        let data = this._trackedData();
        if (!data)
            return;
        this._originalStruts = data.affectsStruts;
        this._setStruts(false);
    }

    get box() {
        return this._box;
    }

    get panel() {
        return this._box.get_first_child();
    }

    get monitorIndex() {
        return Main.layoutManager.findIndexForActor(this._box);
    }

    // The area the panel occupies when shown, in stage coordinates.
    get rect() {
        return {
            x: Math.round(this._box.x),
            y: Math.round(this._box.y),
            width: Math.round(this._box.width),
            height: Math.round(this._box.height),
        };
    }

    get isAllocated() {
        return this._box.has_allocation() && this._box.width > 0 && this._box.height > 0;
    }

    get isShown() {
        return this._shown;
    }

    get activeMenu() {
        return this.panel?.menuManager?.activeMenu ?? null;
    }

    // Which screen edge the panel is attached to.
    get edge() {
        let monitor = Main.layoutManager.monitors[this.monitorIndex];
        let rect = this.rect;
        if (!monitor)
            return 'top';
        if (rect.width >= rect.height) {
            let gapTop = rect.y - monitor.y;
            let gapBottom = monitor.y + monitor.height - (rect.y + rect.height);
            return gapTop <= gapBottom ? 'top' : 'bottom';
        }
        let gapLeft = rect.x - monitor.x;
        let gapRight = monitor.x + monitor.width - (rect.x + rect.width);
        return gapLeft <= gapRight ? 'left' : 'right';
    }

    containsPoint(x, y) {
        let rect = this.rect;
        return x >= rect.x && x < rect.x + rect.width &&
            y >= rect.y && y < rect.y + rect.height;
    }

    // Whether the pointer touches the screen edge the hidden panel sits at.
    isPointerAtEdge(x, y) {
        let monitor = Main.layoutManager.monitors[this.monitorIndex];
        if (!monitor)
            return false;
        let rect = this.rect;
        let alongX = x >= rect.x && x < rect.x + rect.width;
        let alongY = y >= rect.y && y < rect.y + rect.height;
        switch (this.edge) {
        case 'bottom':
            return alongX && y >= monitor.y + monitor.height - 1;
        case 'left':
            return alongY && x <= monitor.x;
        case 'right':
            return alongY && x >= monitor.x + monitor.width - 1;
        default:
            return alongX && y <= monitor.y;
        }
    }

    /**
     * @param {boolean} shown
     * @param {number} duration animation time in milliseconds
     * @param {boolean} overWindow the shown panel covers a window, which
     *   must then not be put on a direct-scanout plane (the compositor
     *   would skip painting the panel)
     */
    setShown(shown, duration, overWindow = false) {
        this._setUnredirectDisabled(shown && overWindow);
        let panel = this.panel;
        if (!panel)
            return;
        let [x, y] = shown ? [0, 0] : this._hiddenOffset();
        let animating = panel.get_transition('translation-x') !== null ||
            panel.get_transition('translation-y') !== null;
        let atTarget = panel.translation_x === x && panel.translation_y === y;
        // Already there or on the way; the target is re-checked so a
        // changed panel size or edge still moves a hidden panel.
        if (shown === this._shown && (animating || atTarget))
            return;
        this._shown = shown;

        panel.remove_all_transitions();
        if (duration <= 0) {
            panel.set_translation(x, y, 0);
            return;
        }
        panel.ease({
            translation_x: x,
            translation_y: y,
            duration,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    destroy() {
        this._setUnredirectDisabled(false);
        let panel = this.panel;
        if (panel) {
            panel.remove_all_transitions();
            panel.set_translation(0, 0, 0);
        }
        if (this._originalStruts !== null)
            this._setStruts(this._originalStruts);
        this._box = null;
    }

    _hiddenOffset() {
        let {width, height} = this.rect;
        switch (this.edge) {
        case 'bottom':
            return [0, height];
        case 'left':
            return [-width, 0];
        case 'right':
            return [width, 0];
        default:
            return [0, -height];
        }
    }

    // LayoutManager has no public API to change the parameters a chrome
    // actor was added with, and removing and re-adding the box would break
    // Multi Monitor Bar's own cleanup. Change the tracked entry in place.
    _trackedData() {
        return Main.layoutManager._trackedActors?.find(data => data.actor === this._box) ?? null;
    }

    _setStruts(affectsStruts) {
        let data = this._trackedData();
        if (!data || data.affectsStruts === affectsStruts)
            return;
        data.affectsStruts = affectsStruts;
        Main.layoutManager._queueUpdateRegions();
    }

    // As in Hide Top Bar: while the panel is shown over a window covering
    // the monitor, that window must not be unredirected or put on a direct
    // scanout plane, or the panel isn't painted. Mutter counts these calls,
    // so keep them paired.
    _setUnredirectDisabled(disabled) {
        if (disabled === this._unredirectDisabled)
            return;
        if (disabled)
            global.compositor.disable_unredirect();
        else
            global.compositor.enable_unredirect();
        this._unredirectDisabled = disabled;
    }
}

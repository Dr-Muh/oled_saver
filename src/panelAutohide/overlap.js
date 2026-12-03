// SPDX-License-Identifier: GPL-3.0-or-later
// The overlap rules follow Hide Top Bar's intellihide.js
// (https://gitlab.gnome.org/tuxor1337/hidetopbar, GPL-3.0-or-later), which
// in turn is based on Dash to Dock.
//
// Window overlap test for one panel, following Hide Top Bar's "intellihide"
// rules, but for any monitor instead of only the primary one.
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

const HANDLED_WINDOW_TYPES = new Set([
    Meta.WindowType.NORMAL,
    Meta.WindowType.DOCK,
    Meta.WindowType.DIALOG,
    Meta.WindowType.MODAL_DIALOG,
    Meta.WindowType.TOOLBAR,
    Meta.WindowType.MENU,
    Meta.WindowType.UTILITY,
    Meta.WindowType.SPLASHSCREEN,
]);

// Desktop icon extensions draw the desktop as a window; it never counts.
const IGNORED_APP_IDS = new Set(['com.rastersoft.ding', 'com.desktop.ding']);

export function isHandledWindow(window) {
    if (!window)
        return false;
    if (IGNORED_APP_IDS.has(window.get_gtk_application_id()) && window.is_skip_taskbar())
        return false;
    if (window.get_wm_class() === 'DropDownTerminalWindow')
        return true;
    return HANDLED_WINDOW_TYPES.has(window.get_window_type());
}

function intersects(frame, rect) {
    return frame.x < rect.x + rect.width &&
        frame.x + frame.width > rect.x &&
        frame.y < rect.y + rect.height &&
        frame.y + frame.height > rect.y;
}

function isSideBySide(window, focusWindow) {
    return focusWindow &&
        focusWindow.maximized_vertically && !focusWindow.maximized_horizontally &&
        window.maximized_vertically && !window.maximized_horizontally &&
        window.get_monitor() === focusWindow.get_monitor();
}

/**
 * Whether a window that matters covers `rect` on `monitorIndex`.
 *
 * With `activeAppOnly`, only windows of the focused app, of the app on top
 * of this monitor, or always-on-top windows count (Hide Top Bar's
 * "enable-active-window" setting).
 */
export function windowOverlapsRect(monitorIndex, rect, activeAppOnly) {
    let workspace = global.workspace_manager.get_active_workspace();
    // Window actors are in stacking order, bottom first.
    let windows = global.get_window_actors()
        .map(actor => actor.meta_window)
        .filter(window => isHandledWindow(window) &&
            window.located_on_workspace(workspace) &&
            window.showing_on_its_workspace());

    let topWindow = windows.findLast(window => window.get_monitor() === monitorIndex);
    if (!topWindow)
        return false;

    let tracker = Shell.WindowTracker.get_default();
    let topApp = tracker.get_window_app(topWindow);
    let focusApp = tracker.focus_app ?? topApp;
    let focusWindow = global.display.get_focus_window();

    return windows.some(window => {
        if (activeAppOnly && window.get_wm_class() !== 'DropDownTerminalWindow') {
            let app = tracker.get_window_app(window);
            if (app !== focusApp && app !== topApp &&
                !window.is_above() && !isSideBySide(window, focusWindow))
                return false;
        }
        return intersects(window.get_frame_rect(), rect);
    });
}

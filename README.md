# OLED Saver

A GNOME Shell 50 extension for laptops with an OLED panel. When an external
display is connected and no non-minimized window, the pointer or the overview
is on the built-in panel, it turns the panel's backlight off. It restores the
exact previous value when a window or the pointer returns, the external
display is removed, or the extension is disabled.

While the built-in panel is off, its top bar and dock (Ubuntu Dock or Dash to
Dock) are made invisible too, so they don't keep lighting the same pixels.
This works whether the built-in panel is the primary monitor (the main top
bar) or not (a Multi Monitor Bar panel), and doesn't need either of the
extensions below.

It also contains an optional add-on for multi-monitor setups, see
[Panel autohide on all monitors](#panel-autohide-on-all-monitors).

## Layout

```
extension.js                      entry point, starts and stops the features
prefs.js                          preferences window
schemas/                          settings
src/autoDim/internalDim.js        dims the built-in OLED panel when docked
src/panelAutohide/panelAutohide.js   finds Multi Monitor Bar panels, decides
src/panelAutohide/autohidePanel.js   slides one panel in and out
src/panelAutohide/overlap.js         Hide Top Bar's window overlap rules
src/panelBlackout/panelBlackout.js   hides top bar and dock on the dimmed OLED panel
```

Each feature exposes `enable()`/`disable()`, gets the settings in its
constructor and is listed in `FEATURES` in `extension.js`, with the key that
switches it on and the keys that restart it when they change.

## Settings

Open them from the Extensions app, or with:

```bash
gnome-extensions prefs oled_saver@Dr-Muh.github.com
```

Each feature can be switched on and off there, and changes apply without
logging out. Auto-dim's backlight device, panel connector and delay, and
which panels the blackout hides, are configurable too. Panel autohide uses
Hide Top Bar's settings.

## Requirements

- GNOME Shell 50 on Wayland
- systemd-logind (the backlight is set through it, so no root, udev rule or
  `video` group is needed)

The backlight device and the built-in panel are detected automatically; both
can be chosen by hand in the settings.

## Install

From [extensions.gnome.org](https://extensions.gnome.org) once published, or
from this checkout:

```bash
./install.sh
```

It builds the same zip that is uploaded to extensions.gnome.org (see
`pack.sh`) and installs it for your user. On Wayland, log out and back in to
load a new version, then enable it from **Extensions** or with:

```bash
gnome-extensions enable oled_saver@Dr-Muh.github.com
```

Versions before the switch to logind installed a udev rule and added you to
the `video` group. Neither is needed any more; remove the rule with
`sudo rm /etc/udev/rules.d/99-internal-dim-backlight.rules` if you like.

To inspect extension errors:

```bash
journalctl -f -o cat /usr/bin/gnome-shell
```

## Publish

```bash
./pack.sh
```

builds `dist/oled_saver@Dr-Muh.github.com.shell-extension.zip`. Upload it at
<https://extensions.gnome.org/upload/>. Raise `version-name` in
`metadata.json` for each release; extensions.gnome.org sets `version` itself.

## Panel autohide on all monitors

[Multi Monitor Bar](https://github.com/FrederykAbryan/multi-monitors-bar_fapv2)
adds a top bar and app search to every monitor.
[Hide Top Bar](https://gitlab.gnome.org/tuxor1337/hidetopbar) hides the top
bar when a window takes its space, but only the bar on the primary monitor.
On their own, the extra bars always stay and keep windows below them.

With both extensions enabled, this extension gives the extra bars the same
behaviour as the main one:

- the bar hides when a window overlaps it, and comes back when the space is
  free (Hide Top Bar's *intellihide*, including its *only the active window*
  option)
- windows can use the space under the bar
- the bar shows in the overview, while one of its menus is open, and while
  the pointer is on it
- with Hide Top Bar's *mouse sensitive* option, touching the screen edge
  shows it

It reads Hide Top Bar's settings (intellihide, active window, show in
overview, mouse sensitive, animation times), so configure everything in Hide
Top Bar's preferences. Neither extension is modified. The feature switches
itself on and off when either of them is enabled or disabled.

The extra bars appear as soon as the pointer touches the screen edge. Hide
Top Bar's own bar (on the primary monitor) only appears after the pointer has
pushed past the edge (*Pressure threshold*, 100 px by default). To make all
bars react the same way, set the threshold to 0 in Hide Top Bar's preferences,
or run:

```bash
gsettings --schemadir ~/.local/share/gnome-shell/extensions/hidetopbar@mathieu.bidon.ca/schemas \
    set org.gnome.shell.extensions.hidetopbar pressure-threshold 0
```

```bash
gnome-extensions enable multi-monitors-bar@frederykabryan
gnome-extensions enable hidetopbar@mathieu.bidon.ca
```

The add-on relies on Multi Monitor Bar's internals (boxes named `panelBox` on
`Main.uiGroup`) and on GNOME Shell's private chrome tracking. An update of
either can break it; the dimming feature keeps working when it does.

## License

GPL-3.0-or-later, see [LICENSE](LICENSE). The window overlap rules in
`src/panelAutohide/overlap.js` follow Hide Top Bar (GPL-3.0-or-later).

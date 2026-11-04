# Internal Display Auto-Dim

A GNOME Shell 50 extension for laptops with an OLED panel. When an external
display is connected and no non-minimized window is on the built-in display,
the extension sets the kernel backlight value to zero with `brightnessctl`.
It restores the exact previous raw value when a window returns, the dock is
removed, or the extension is disabled.

## Requirements

- GNOME Shell 50 on Wayland
- `brightnessctl`
- Membership in the `video` group so `brightnessctl` can control the backlight

Check the available devices with:

```bash
brightnessctl -l
```

The backlight device (`amdgpu_bl1`) and panel connector (`eDP-1`) are
hard-coded. If yours differ, change `BACKLIGHT_DEVICE` and the connector in
`enable()` in `extension.js`, and the `KERNEL==` match in
`99-internal-dim-backlight.rules`.

## Install

From this directory:

```bash
sudo apt install brightnessctl
chmod +x install.sh
./install.sh
gnome-extensions enable internal-dim@you
```

The installer adds your user to the `video` group when necessary. Reboot after
that change so GNOME Shell receives the new group membership.

Restart GNOME Shell only if the extension does not appear immediately. On
Wayland, log out and back in, then enable it from **Extensions** or with the
command above.

To inspect extension errors:

```bash
journalctl -f -o cat /usr/bin/gnome-shell
```
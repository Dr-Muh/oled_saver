#!/usr/bin/env bash
set -euo pipefail

extension_dir="$HOME/.local/share/gnome-shell/extensions/internal-dim@you"
mkdir -p "$extension_dir"
install -m 0644 metadata.json extension.js "$extension_dir/"
sudo install -m 0644 99-internal-dim-backlight.rules \
	/etc/udev/rules.d/99-internal-dim-backlight.rules
sudo udevadm control --reload-rules
sudo udevadm trigger --subsystem-match=backlight

if ! id -nG "$USER" | tr ' ' '\n' | grep -qx video; then
	sudo usermod -aG video "$USER"
	echo "Added $USER to the video group. Reboot before enabling the extension."
fi

echo "Installed to $extension_dir"
echo "Enable with: gnome-extensions enable internal-dim@you"
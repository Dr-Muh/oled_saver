#!/usr/bin/env bash
set -euo pipefail

extensions_root="$HOME/.local/share/gnome-shell/extensions"
extension_dir="$extensions_root/oled_saver@Dr-Muh.github.com"

# This extension used to be installed as internal-dim@you. Remove that copy so
# both don't run at the same time.
old_uuid="internal-dim@you"
if [ -d "$extensions_root/$old_uuid" ]; then
	gnome-extensions disable "$old_uuid" 2>/dev/null || true
	rm -rf "${extensions_root:?}/$old_uuid"
	echo "Removed the old $old_uuid install."
fi
mkdir -p "$extension_dir"
install -m 0644 metadata.json extension.js prefs.js "$extension_dir/"
mkdir -p "$extension_dir/schemas"
install -m 0644 schemas/*.gschema.xml "$extension_dir/schemas/"
glib-compile-schemas "$extension_dir/schemas"
# Feature modules; drop files of modules that were removed or renamed.
rm -rf "$extension_dir/src"
cp -r src "$extension_dir/src"
sudo install -m 0644 99-internal-dim-backlight.rules \
	/etc/udev/rules.d/99-internal-dim-backlight.rules
sudo udevadm control --reload-rules
sudo udevadm trigger --subsystem-match=backlight

if ! id -nG "$USER" | tr ' ' '\n' | grep -qx video; then
	sudo usermod -aG video "$USER"
	echo "Added $USER to the video group. Reboot before enabling the extension."
fi

echo "Installed to $extension_dir"
echo "Enable with: gnome-extensions enable oled_saver@Dr-Muh.github.com"
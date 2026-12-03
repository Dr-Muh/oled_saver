#!/usr/bin/env bash
# Installs the extension for the current user from this checkout, the same
# way extensions.gnome.org would. No root needed.
set -euo pipefail
cd "$(dirname "$0")"

uuid="oled_saver@Dr-Muh.github.com"
extensions_root="$HOME/.local/share/gnome-shell/extensions"

# This extension used to be installed as internal-dim@you. Remove that copy so
# both don't run at the same time.
old_uuid="internal-dim@you"
if [ -d "$extensions_root/$old_uuid" ]; then
	gnome-extensions disable "$old_uuid" 2>/dev/null || true
	rm -rf "${extensions_root:?}/$old_uuid"
	echo "Removed the old $old_uuid install."
fi

zip="$(./pack.sh | tail -n 1)"
gnome-extensions install --force "$zip"
# GNOME Shell reads only the compiled schema.
glib-compile-schemas "$extensions_root/$uuid/schemas"

echo "Installed $uuid. Log out and back in to load the new version, then:"
echo "  gnome-extensions enable $uuid"

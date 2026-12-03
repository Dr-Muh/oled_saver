#!/usr/bin/env bash
# Builds the zip to upload to extensions.gnome.org (and that install.sh
# installs), in dist/.
set -euo pipefail
cd "$(dirname "$0")"

uuid="oled_saver@Dr-Muh.github.com"
mkdir -p dist
gnome-extensions pack --force \
	--extra-source=src \
	--extra-source=LICENSE \
	--schema=schemas/org.gnome.shell.extensions.oled-saver.gschema.xml \
	--out-dir=dist \
	.
echo "dist/$uuid.shell-extension.zip"

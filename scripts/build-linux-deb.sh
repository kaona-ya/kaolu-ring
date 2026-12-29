#!/bin/bash
# Builds a native Debian / Ubuntu package (.deb) for Kaolu Ring (X11 + Wayland + Logitech MX Master 3 HID++ 2.0)
#   bash scripts/build-linux-deb.sh            -> builds release/linux/kaolu-ring_<version>_<arch>.deb
#   bash scripts/build-linux-deb.sh --install  -> builds and installs via sudo dpkg -i + udev reload
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
VERSION="$(node -p "require('./package.json').version")"
RAW_ARCH="$(uname -m)"
if [ "$RAW_ARCH" = "aarch64" ] || [ "$RAW_ARCH" = "arm64" ]; then
  DEB_ARCH="arm64"
else
  DEB_ARCH="amd64"
fi

OUT_DIR="$ROOT/release/linux"
PKGROOT="$OUT_DIR/kaolu-ring_${VERSION}_${DEB_ARCH}"
INSTALL_DIR="$PKGROOT/opt/kaolu-ring"
DEB_FILE="$OUT_DIR/kaolu-ring_${VERSION}_${DEB_ARCH}.deb"

# File dates of the package: the commit's, so that two builds of the same sources match.
if [ -z "${SOURCE_DATE_EPOCH:-}" ]; then
  SOURCE_DATE_EPOCH="$(git log -1 --format=%ct 2>/dev/null || true)"
fi
[ -n "$SOURCE_DATE_EPOCH" ] && export SOURCE_DATE_EPOCH || unset SOURCE_DATE_EPOCH

# Service addresses (environment, then .env.local): the build stops here when one is missing.
node scripts/services-config.mjs write

echo "1. Installation des dépendances & build frontend Kaolu Ring…"
npm ci --no-audit --no-fund
# Electron 45 no longer downloads its binary at install time: fetch it now.
[ -d node_modules/electron/dist ] || node node_modules/electron/install.js
npm run build

echo "2. Préparation de l’arborescence Debian (${DEB_ARCH})…"
rm -rf "$PKGROOT"
mkdir -p "$INSTALL_DIR"
mkdir -p "$PKGROOT/DEBIAN"
mkdir -p "$PKGROOT/usr/bin"
mkdir -p "$PKGROOT/usr/share/applications"
mkdir -p "$PKGROOT/usr/share/icons/hicolor/512x512/apps"
mkdir -p "$PKGROOT/usr/share/icons/hicolor/256x256/apps"
mkdir -p "$PKGROOT/etc/udev/rules.d"

# Copy Electron runtime + app resources
cp -R node_modules/electron/dist/* "$INSTALL_DIR/"
mv "$INSTALL_DIR/electron" "$INSTALL_DIR/kaolu-ring-bin"
chmod 755 "$INSTALL_DIR/kaolu-ring-bin"
if [ -f "$INSTALL_DIR/chrome-sandbox" ]; then
  chmod 4755 "$INSTALL_DIR/chrome-sandbox" || true
fi
rm -f "$INSTALL_DIR/resources/default_app.asar"

APP_STAGE="$OUT_DIR/app-stage"
rm -rf "$APP_STAGE"
mkdir -p "$APP_STAGE/native"
cp package.json "$APP_STAGE/"
cp -R electron dist build "$APP_STAGE/"
cp "$ROOT/native/wheel-hook-linux.py" "$APP_STAGE/native/wheel-hook-linux.py"
chmod 755 "$APP_STAGE/native/wheel-hook-linux.py"
node "$ROOT/scripts/pack-asar.mjs" "$APP_STAGE" "$INSTALL_DIR/resources/app.asar" --unpack native,build
rm -rf "$APP_STAGE"
# Read back from the package itself: a .deb without its service addresses is never built.
node "$ROOT/scripts/services-config.mjs" check "$INSTALL_DIR/resources/app.asar"

# Electron fuses (no Node.js mode, app.asar only). Electron has no asar
# integrity check on Linux (macOS and Windows only): see scripts/apply-fuses.mjs.
# app.asar is protected by its root-owned install folder instead.
node "$ROOT/scripts/apply-fuses.mjs" linux "$INSTALL_DIR/kaolu-ring-bin"

# Launcher wrapper /usr/bin/kaolu-ring
cat > "$PKGROOT/usr/bin/kaolu-ring" << 'EOF'
#!/bin/bash
exec /opt/kaolu-ring/kaolu-ring-bin "$@"
EOF
chmod 755 "$PKGROOT/usr/bin/kaolu-ring"
# The commands of the earlier names still work.
ln -s kaolu-ring "$PKGROOT/usr/bin/kaolu-wheel"
ln -s kaolu-ring "$PKGROOT/usr/bin/kao-wheel"
ln -s kaolu-ring "$PKGROOT/usr/bin/kaona-wheel"

# Icon (512x512 normalized Kaolu Orb + 256x256 fallback) & Desktop Entry
if [ -f "$ROOT/build/icon.png" ]; then
  cp "$ROOT/build/icon.png" "$PKGROOT/usr/share/icons/hicolor/512x512/apps/kaolu-ring.png"
  cp "$ROOT/build/icon.png" "$PKGROOT/usr/share/icons/hicolor/256x256/apps/kaolu-ring.png"
fi

cat > "$PKGROOT/usr/share/applications/kaolu-ring.desktop" << EOF
[Desktop Entry]
Name=Kaolu Ring
Comment=Customizable radial menu, mouse button driver & Macro Studio
Comment[fr]=Menu radial personnalisable, pilote de boutons de souris & Studio de Macros
Exec=/usr/bin/kaolu-ring
Icon=kaolu-ring
Terminal=false
Type=Application
Categories=Utility;Accessibility;
StartupWMClass=Kaolu Ring
MimeType=x-scheme-handler/kaoluring;
EOF

# udev rule for non-root Logitech HID++ 2.0 (MX Master 3 Thumb Button + DPI) & evdev access on Wayland/X11
cat > "$PKGROOT/etc/udev/rules.d/99-kaolu-ring.rules" << 'EOF'
# Logitech HID++ receivers & Bluetooth mice (MX Master 3 / 3S) — grant active desktop user rw access.
# Logitech devices only (USB vendor id, then Bluetooth/uhid input id): never every
# input device, which would let any program of the session read all keyboards.
KERNEL=="hidraw*", ATTRS{idVendor}=="046d", MODE="0660", TAG+="uaccess"
SUBSYSTEM=="input", KERNEL=="event*", ATTRS{idVendor}=="046d", MODE="0660", GROUP="input", TAG+="uaccess"
SUBSYSTEM=="input", KERNEL=="event*", ATTRS{id/vendor}=="046d", MODE="0660", GROUP="input", TAG+="uaccess"
EOF

cat > "$PKGROOT/DEBIAN/control" << EOF
Package: kaolu-ring
Version: ${VERSION}
Section: utils
Priority: optional
Architecture: ${DEB_ARCH}
Depends: python3, python3-evdev, xdotool, wmctrl, pulseaudio-utils, playerctl, libgtk-3-0, libnss3, libasound2t64 | libasound2, libgbm1
Recommends: brightnessctl, xclip, wl-clipboard, x11-utils, x11-xserver-utils, zip, lsof, pavucontrol, imagemagick, grim, wtype, libayatana-appindicator3-1 | libappindicator3-1
Provides: kaolu-wheel, kao-wheel, kaona-wheel
Conflicts: kaolu-wheel, kao-wheel, kaona-wheel
Replaces: kaolu-wheel, kao-wheel, kaona-wheel
Maintainer: ${KAONA_MAINTAINER:-Kaonaya <noreply@example.com>}
Description: Kaolu Ring — Menu radial, pilote de boutons de souris & Studio de Macros
 Menu radial personnalisable et rapide, avec interception matérielle du bouton
 de pouce de la souris, contrôle de la résolution (DPI), changement de sortie
 audio et intégrations avec vos outils de création et de développement.
EOF

cat > "$PKGROOT/DEBIAN/postinst" << 'EOF'
#!/bin/bash
set -e
# Chromium's sandbox helper must be root-owned and setuid: the launcher no
# longer passes --no-sandbox.
if [ -f /opt/kaolu-ring/chrome-sandbox ]; then
  chown root:root /opt/kaolu-ring/chrome-sandbox || true
  chmod 4755 /opt/kaolu-ring/chrome-sandbox || true
fi
if command -v udevadm >/dev/null 2>&1; then
  udevadm control --reload-rules || true
  udevadm trigger || true
fi
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database /usr/share/applications || true
fi
exit 0
EOF
chmod 755 "$PKGROOT/DEBIAN/postinst"

cat > "$PKGROOT/DEBIAN/postrm" << 'EOF'
#!/bin/bash
set -e
if [ "${1:-}" = "remove" ] || [ "${1:-}" = "purge" ]; then
  if command -v udevadm >/dev/null 2>&1; then
    udevadm control --reload-rules || true
    udevadm trigger || true
  fi
  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database /usr/share/applications || true
  fi
fi
exit 0
EOF
chmod 755 "$PKGROOT/DEBIAN/postrm"

echo "3. Construction du paquet .deb : ${DEB_FILE}…"
dpkg-deb --build --root-owner-group "$PKGROOT" "$DEB_FILE"
rm -rf "$PKGROOT"
echo "✅ Paquet Ubuntu prêt : $DEB_FILE"

if [ "${1:-}" = "--install" ]; then
  echo "4. Installation sur Ubuntu…"
  sudo apt-get update -qq || true
  sudo apt-get install -y "$DEB_FILE"
  echo "✅ Kaolu Ring installé ! Lancez 'kaolu-ring' depuis le menu Applications ou le terminal."
fi

#!/bin/bash
# Installs (or reinstalls) the latest Agentalach release into /Applications and launches it.
#   curl -fsSL https://raw.githubusercontent.com/IBLabs/agentalach-desktop-pet/main/install.sh | bash
set -euo pipefail

REPO="IBLabs/agentalach-desktop-pet"
APP_NAME="Agentalach"
DEST="/Applications/$APP_NAME.app"

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
die() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(uname)" = "Darwin" ] || die "Agentalach only runs on macOS."

say "Finding the latest release..."
DMG_URL=$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" \
  | grep -o '"browser_download_url": *"[^"]*\.dmg"' | head -1 | sed 's/.*"\(https[^"]*\)"/\1/') || true
[ -n "${DMG_URL:-}" ] || die "Couldn't find a .dmg in the latest release of $REPO."

TMP=$(mktemp -d)
MNT="$TMP/mnt"
cleanup() {
  hdiutil detach "$MNT" -quiet 2>/dev/null || true
  rm -rf "$TMP"
}
trap cleanup EXIT

say "Downloading $(basename "$DMG_URL")..."
curl -fL --progress-bar -o "$TMP/pet.dmg" "$DMG_URL"

mkdir "$MNT"
hdiutil attach "$TMP/pet.dmg" -nobrowse -readonly -mountpoint "$MNT" -quiet
[ -d "$MNT/$APP_NAME.app" ] || die "The disk image doesn't contain $APP_NAME.app."

# Before the rename the app was "Desktop Pet"; quit and replace that copy too.
OLD_DEST="/Applications/Desktop Pet.app"
for app in "$DEST" "$OLD_DEST"; do
  if pgrep -fq "$app/Contents/MacOS/"; then
    say "Quitting the running pet..."
    osascript -e "quit app \"$(basename "$app" .app)\"" >/dev/null 2>&1 || true
    sleep 1
    pkill -f "$app/Contents/MacOS/" 2>/dev/null || true
  fi
done

# /Applications is writable for admin users; fall back to sudo otherwise.
SUDO=""
[ -w /Applications ] || SUDO="sudo"

say "Installing to $DEST..."
$SUDO rm -rf "$DEST" "$OLD_DEST"
$SUDO ditto "$MNT/$APP_NAME.app" "$DEST"
# The app isn't notarized yet: clear the download quarantine so Gatekeeper doesn't block it.
$SUDO xattr -dr com.apple.quarantine "$DEST" 2>/dev/null || true

say "Launching $APP_NAME..."
open "$DEST"
say "Done. The pet keeps itself up to date from here on."

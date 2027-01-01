#!/usr/bin/env bash
# Delta installer for macOS and Linux. No git needed.
#
#   curl -fsSL https://raw.githubusercontent.com/ds1734770-dot/agentic-dashboard/main/scripts/install.sh | bash
#
# Run it again to update. Uninstall (keeps your data in ~/.delta):
#   curl -fsSL https://raw.githubusercontent.com/ds1734770-dot/agentic-dashboard/main/scripts/install.sh | bash -s -- --uninstall
#
# What it does: checks Node.js (20.12+), downloads Delta into ~/.delta-app, installs its packages, and adds a Delta icon
# (macOS: ~/Applications/Delta.app, in Spotlight and Launchpad; Linux: the applications menu). Opening the icon starts
# Delta in the background and opens http://localhost:3000. Your data stays in ~/.delta and is never touched.
#
# Settings for testing (all optional):
#   DELTA_INSTALL_DIR=...      where the app goes (default ~/.delta-app)
#   DELTA_SOURCE_TARBALL=...   a local .tar.gz shaped like GitHub's, instead of downloading
#   DELTA_NO_SHORTCUTS=1       no icon, no start-at-login
#   DELTA_NO_START=1           don't start Delta at the end
#   DELTA_YES=1                no questions: take every default
#   DELTA_UNINSTALL=1          same as --uninstall
#   DELTA_UPDATE=1             used by Delta's Update button: keep the icon as it is, open no new browser tab

# Everything lives in main(), called on the last line: with `curl | bash`, bash then has the whole script before it
# runs any of it, and nothing below can read the rest of the script as its input.
main() {
  set -euo pipefail

  local REPO="ds1734770-dot/agentic-dashboard" BRANCH="main"
  local APP_DIR="${DELTA_INSTALL_DIR:-$HOME/.delta-app}"
  local DATA_HOME="${DELTA_HOME:-$HOME/.delta}"
  local OS; OS="$(uname -s)"
  local MAC_APP="$HOME/Applications/Delta.app"
  local AGENT_PLIST="$HOME/Library/LaunchAgents/dev.delta.app.plist"
  local DESKTOP_FILE="${XDG_DATA_HOME:-$HOME/.local/share}/applications/delta.desktop"
  local AUTOSTART_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/autostart/delta.desktop"
  local CLI_LINK="$HOME/.local/bin/delta"
  APP_DIR="${APP_DIR%/}"

  say()  { printf '%s\n' "$*"; }
  step() { printf '\n==> %s\n' "$*"; }
  die()  { printf '\nError: %s\n' "$*" >&2; exit 1; }

  # Questions come from the keyboard even when this script itself arrives through a pipe. No keyboard: the default.
  local TTY=""
  if [ "${DELTA_YES:-}" != "1" ] && { : </dev/tty; } 2>/dev/null; then TTY=/dev/tty; fi
  ask() { # ask "Question" Y|N  -> returns 0 for yes
    local q="$1" def="$2" a=""
    if [ -z "$TTY" ]; then [ "$def" = "Y" ]; return; fi
    if [ "$def" = "Y" ]; then printf '%s [Y/n] ' "$q" >/dev/tty; else printf '%s [y/N] ' "$q" >/dev/tty; fi
    IFS= read -r a </dev/tty || a=""
    case "$a" in [Yy]*) return 0 ;; [Nn]*) return 1 ;; *) [ "$def" = "Y" ] ;; esac
  }

  # Never delete a folder this installer did not create.
  safe_app_dir() {
    case "$APP_DIR" in ""|"/"|"$HOME"|"$HOME/"|"$DATA_HOME"|"$DATA_HOME/") die "refusing to use $APP_DIR as the app folder (set DELTA_INSTALL_DIR to a new folder)" ;; esac
    case "$HOME/" in "$APP_DIR"/*) die "refusing to use $APP_DIR: it contains your home folder" ;; esac
    case "$DATA_HOME/" in "$APP_DIR"/*) die "refusing to use $APP_DIR: it contains Delta's data folder ($DATA_HOME)" ;; esac
    if [ -d "$APP_DIR" ] && [ -n "$(ls -A "$APP_DIR" 2>/dev/null)" ] && [ ! -f "$APP_DIR/.delta-app" ]; then
      die "$APP_DIR exists and was not made by this installer. Move it away or set DELTA_INSTALL_DIR to another folder."
    fi
  }

  local UNINSTALL="${DELTA_UNINSTALL:-}"
  for arg in "$@"; do [ "$arg" = "--uninstall" ] && UNINSTALL=1; done

  # ---------------------------------------------------------------- Node.js
  local NODE=""
  find_node() {
    NODE="$(command -v node 2>/dev/null || true)"
    local c
    for c in /opt/homebrew/bin/node /usr/local/bin/node "$HOME/.local/bin/node" "$HOME/.volta/bin/node"; do
      [ -n "$NODE" ] && break
      [ -x "$c" ] && NODE="$c"
    done
    return 0
  }
  node_ok() { [ -n "$NODE" ] && "$NODE" -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>20||(a===20&&b>=12)?0:1)' 2>/dev/null; }

  if [ "$UNINSTALL" = "1" ]; then
    step "Uninstalling Delta (your data in $DATA_HOME stays)"
    find_node
    if [ -n "$NODE" ] && [ -f "$APP_DIR/bin/delta.js" ]; then "$NODE" "$APP_DIR/bin/delta.js" stop </dev/null || true; fi
    if [ -f "$APP_DIR/.delta-app" ]; then rm -rf "$APP_DIR"; say "Removed $APP_DIR"; fi
    if [ -f "$MAC_APP/Contents/Resources/.delta-app" ]; then rm -rf "$MAC_APP"; say "Removed $MAC_APP"; fi
    local f
    for f in "$AGENT_PLIST" "$DESKTOP_FILE" "$AUTOSTART_FILE"; do [ -f "$f" ] && grep -q 'delta' "$f" && rm -f "$f" && say "Removed $f"; done
    if [ -f "$CLI_LINK" ] && grep -q 'delta-app launcher' "$CLI_LINK"; then rm -f "$CLI_LINK"; say "Removed $CLI_LINK"; fi
    say ""
    say "Delta is uninstalled. Your threads, settings and login are still in $DATA_HOME (delete that folder to remove them too)."
    return 0
  fi

  step "Checking Node.js"
  find_node
  if ! node_ok; then
    if [ -n "$NODE" ]; then say "Delta needs Node.js 20.12 or newer; you have $("$NODE" -v 2>/dev/null || echo unknown) at $NODE."; else say "Delta needs Node.js 20.12 or newer, and it is not installed."; fi
    if [ "$OS" = "Darwin" ]; then
      local BREW=""; BREW="$(command -v brew 2>/dev/null || true)"
      [ -z "$BREW" ] && [ -x /opt/homebrew/bin/brew ] && BREW=/opt/homebrew/bin/brew
      [ -z "$BREW" ] && [ -x /usr/local/bin/brew ] && BREW=/usr/local/bin/brew
      if [ -n "$BREW" ] && ask "Install Node.js with Homebrew now?" Y; then
        "$BREW" install node </dev/null || die "Homebrew could not install Node.js. Install it from https://nodejs.org (the LTS button), then run this again."
        find_node
        [ -x "$(dirname "$BREW")/node" ] && NODE="$(dirname "$BREW")/node"
      else
        die "Install Node.js from https://nodejs.org (the LTS button, then open the downloaded .pkg), then run this line again."
      fi
    else
      say ""
      say "Install Node.js 20.12+ in one of these ways, then run this line again:"
      say "  - https://nodejs.org/en/download (choose your Linux distribution)"
      say "  - Ubuntu/Debian:  curl -fsSL https://deb.nodesource.com/setup_lts.x | sudo -E bash - && sudo apt-get install -y nodejs"
      say "  - Any Linux:      https://github.com/nvm-sh/nvm, then: nvm install --lts"
      die "Node.js 20.12 or newer is required."
    fi
    node_ok || die "Node.js is still missing or too old. Install it from https://nodejs.org, then run this again."
  fi
  NODE="$("$NODE" -p 'process.execPath')" # the real binary, so icons keep working without a shell PATH
  local NODE_DIR; NODE_DIR="$(dirname "$NODE")"
  local NPM="$NODE_DIR/npm"
  [ -x "$NPM" ] || NPM="$(command -v npm 2>/dev/null || true)"
  [ -n "$NPM" ] || die "npm was not found next to $NODE. Reinstall Node.js from https://nodejs.org"
  export PATH="$NODE_DIR:$PATH" # npm and node-pty's build step run `node` by name
  say "Node.js $("$NODE" -v) at $NODE"

  # ---------------------------------------------------------------- download
  safe_app_dir
  TMP="$(mktemp -d "${TMPDIR:-/tmp}/delta-install.XXXXXX")" # global: the EXIT trap runs after main has returned
  # For Delta's Update button: leave a note saying whether it worked.
  trap 'code=$?; rm -rf "$TMP"; if [ -n "${DELTA_UPDATE_RESULT:-}" ]; then if [ "$code" = 0 ]; then echo ok >"$DELTA_UPDATE_RESULT"; else echo "error: the installer stopped (see update.log)" >"$DELTA_UPDATE_RESULT"; fi; fi' EXIT
  step "Downloading Delta"
  if [ -n "${DELTA_SOURCE_TARBALL:-}" ]; then
    cp "$DELTA_SOURCE_TARBALL" "$TMP/delta.tar.gz"
  else
    curl -fsSL --retry 3 "https://codeload.github.com/$REPO/tar.gz/refs/heads/$BRANCH" -o "$TMP/delta.tar.gz" \
      || die "could not download Delta from GitHub. Check your internet connection and try again."
  fi
  mkdir -p "$TMP/src"
  tar -xzf "$TMP/delta.tar.gz" -C "$TMP/src"
  local SRC; SRC="$(find "$TMP/src" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  [ -n "$SRC" ] && [ -f "$SRC/bin/delta.js" ] && [ -f "$SRC/package.json" ] || die "the download does not look like Delta (no bin/delta.js)."

  # Packages are installed in a new folder first, so a failed install leaves a working older copy in place.
  step "Installing Delta's packages (a minute or two)"
  local NEW="$APP_DIR.new"
  rm -rf "$NEW"; mkdir -p "$(dirname "$APP_DIR")"
  mv "$SRC" "$NEW"
  : > "$NEW/.delta-app"
  local PTY_OK=1
  if ! (cd "$NEW" && "$NPM" ci --omit=dev --no-audit --no-fund </dev/null); then
    say "npm ci failed; trying npm install"
    if ! (cd "$NEW" && "$NPM" install --omit=dev --no-audit --no-fund </dev/null); then
      # Usually node-pty (terminals) failing to compile. Everything else still works without it.
      PTY_OK=0
      (cd "$NEW" && "$NPM" install --omit=dev --no-audit --no-fund --ignore-scripts </dev/null) || { rm -rf "$NEW"; die "npm could not install Delta's packages (see the messages above)."; }
    fi
  fi
  chmod +x "$NEW"/node_modules/node-pty/prebuilds/*/spawn-helper 2>/dev/null || true
  (cd "$NEW" && "$NODE" -e 'import("node-pty").then(()=>process.exit(0),()=>process.exit(1))' </dev/null) 2>/dev/null || PTY_OK=0

  # Swap the new copy in. A Delta that is running from the old copy is stopped first and started again at the end.
  if [ -f "$APP_DIR/bin/delta.js" ]; then
    "$NODE" "$APP_DIR/bin/delta.js" stop </dev/null >/dev/null 2>&1 || true
  fi
  rm -rf "$APP_DIR.old"
  [ ! -e "$APP_DIR" ] || mv "$APP_DIR" "$APP_DIR.old"
  mv "$NEW" "$APP_DIR" || { mv "$APP_DIR.old" "$APP_DIR"; die "could not put the new copy in place."; }
  rm -rf "$APP_DIR.old"
  mkdir -p "$DATA_HOME/logs"
  say "Installed in $APP_DIR"

  # Values baked into the launchers: an icon opened from Finder or a menu gets almost no PATH, so it can't find node.
  local EXTRA_ENV=""
  [ -n "${DELTA_HOME:-}" ] && EXTRA_ENV+="export DELTA_HOME=$(printf '%q' "$DELTA_HOME")"$'\n'
  [ -n "${PORT:-}" ] && EXTRA_ENV+="export PORT=$(printf '%q' "$PORT")"$'\n'
  local Q_NODE Q_APP Q_LOG Q_LOGDIR
  Q_NODE="$(printf '%q' "$NODE")"; Q_APP="$(printf '%q' "$APP_DIR")"
  Q_LOG="$(printf '%q' "$DATA_HOME/logs/delta.log")"; Q_LOGDIR="$(printf '%q' "$DATA_HOME/logs")"

  # `delta` on the command line (start, stop, doctor ...), unless that name is taken (git-delta, the diff pager, is also `delta`).
  local OTHER_DELTA; OTHER_DELTA="$(command -v delta 2>/dev/null || true)"
  if [ "${DELTA_UPDATE:-}" != "1" ] && { [ -z "$OTHER_DELTA" ] || [ "$OTHER_DELTA" = "$CLI_LINK" ]; } && { [ ! -e "$CLI_LINK" ] || grep -q 'delta-app launcher' "$CLI_LINK" 2>/dev/null; }; then
    mkdir -p "$(dirname "$CLI_LINK")"
    cat > "$CLI_LINK" <<EOF
#!/bin/bash
# delta-app launcher: the \`delta\` command for the copy in $APP_DIR (made by scripts/install.sh)
${EXTRA_ENV}exec $Q_NODE $Q_APP/bin/delta.js "\$@"
EOF
    chmod +x "$CLI_LINK"
  fi

  # ---------------------------------------------------------------- icon
  if [ "${DELTA_NO_SHORTCUTS:-}" != "1" ] && [ "${DELTA_UPDATE:-}" != "1" ]; then
    if [ "$OS" = "Darwin" ] && [ -e "$MAC_APP" ] && [ ! -f "$MAC_APP/Contents/Resources/.delta-app" ]; then
      say "Note: $MAC_APP already exists and is not from this installer, so no Delta icon was added."
    elif [ "$OS" = "Darwin" ]; then
      step "Adding Delta to Applications"
      rm -rf "$MAC_APP"
      mkdir -p "$MAC_APP/Contents/MacOS" "$MAC_APP/Contents/Resources"
      : > "$MAC_APP/Contents/Resources/.delta-app"
      local ICON_KEY=""
      # A real app icon from the 512 px PNG, with the tools every Mac has. No icon is fine too.
      if command -v sips >/dev/null && command -v iconutil >/dev/null && [ -f "$APP_DIR/public/assets/icons/icon-512.png" ]; then
        local SET="$TMP/Delta.iconset" s
        mkdir -p "$SET"
        for s in 16 32 128 256 512; do
          sips -z "$s" "$s" "$APP_DIR/public/assets/icons/icon-512.png" --out "$SET/icon_${s}x${s}.png" >/dev/null 2>&1 || true
        done
        cp "$APP_DIR/public/assets/icons/icon-512.png" "$SET/icon_256x256@2x.png" 2>/dev/null || true
        if iconutil -c icns "$SET" -o "$MAC_APP/Contents/Resources/Delta.icns" 2>/dev/null; then ICON_KEY="<key>CFBundleIconFile</key><string>Delta</string>"; fi
      fi
      cat > "$MAC_APP/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Delta</string>
  <key>CFBundleDisplayName</key><string>Delta</string>
  <key>CFBundleIdentifier</key><string>dev.delta.app</string>
  <key>CFBundleExecutable</key><string>Delta</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleShortVersionString</key><string>$("$NODE" -p 'require(process.argv[1]).version' "$APP_DIR/package.json" 2>/dev/null || echo 0.1.0)</string>
  <key>LSUIElement</key><true/>
  $ICON_KEY
</dict>
</plist>
EOF
      cat > "$MAC_APP/Contents/MacOS/Delta" <<EOF
#!/bin/bash
# Opening Delta.app: start Delta in the background if it is not running, then open it in the browser.
export PATH=$(printf '%q' "$NODE_DIR"):/opt/homebrew/bin:/usr/local/bin:\$HOME/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin
${EXTRA_ENV}NODE=$Q_NODE
[ -x "\$NODE" ] || NODE="\$(command -v node)"
if [ -z "\$NODE" ]; then
  osascript -e 'display alert "Delta" message "Node.js was not found. Install it from https://nodejs.org, then open Delta again."' >/dev/null 2>&1
  exit 1
fi
mkdir -p $Q_LOGDIR
if ! "\$NODE" $Q_APP/bin/delta.js launch "\$@" >>$Q_LOG 2>&1; then
  osascript - $Q_LOG >/dev/null 2>&1 <<'APPLESCRIPT'
on run argv
  display alert "Delta could not start" message "See the log for details: " & (item 1 of argv)
end run
APPLESCRIPT
  exit 1
fi
EOF
      chmod +x "$MAC_APP/Contents/MacOS/Delta"
      say "Delta is in $MAC_APP (find it with Spotlight or Launchpad; drag it to the Dock to keep it there)"

      if ask "Start Delta automatically when you log in to this Mac?" N; then
        mkdir -p "$(dirname "$AGENT_PLIST")"
        local XN XA XL XH XP
        XN="$(xml "$NODE")"; XA="$(xml "$APP_DIR/bin/delta.js")"; XL="$(xml "$DATA_HOME/logs/delta.log")"; XH="$(xml "$HOME")"; XP="$(xml "$NODE_DIR"):/opt/homebrew/bin:/usr/local/bin:$(xml "$HOME")/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        local XENV=""
        [ -n "${DELTA_HOME:-}" ] && XENV+="<key>DELTA_HOME</key><string>$(xml "$DELTA_HOME")</string>"
        [ -n "${PORT:-}" ] && XENV+="<key>PORT</key><string>$(xml "$PORT")</string>"
        cat > "$AGENT_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>dev.delta.app</string>
  <key>ProgramArguments</key><array><string>$XN</string><string>$XA</string><string>--no-open</string></array>
  <key>WorkingDirectory</key><string>$XH</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$XP</string>$XENV</dict>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$XL</string>
  <key>StandardErrorPath</key><string>$XL</string>
</dict>
</plist>
EOF
        say "Delta will start when you log in ($AGENT_PLIST)"
      fi
    else
      step "Adding Delta to the applications menu"
      mkdir -p "$(dirname "$DESKTOP_FILE")"
      local EXEC ENVP=""
      EXEC="$(dexec "$NODE") $(dexec "$APP_DIR/bin/delta.js") launch"
      [ -n "${DELTA_HOME:-}" ] && ENVP+=" $(dexec "DELTA_HOME=$DELTA_HOME")"
      [ -n "${PORT:-}" ] && ENVP+=" $(dexec "PORT=$PORT")"
      [ -n "$ENVP" ] && EXEC="env$ENVP $EXEC"
      cat > "$DESKTOP_FILE" <<EOF
[Desktop Entry]
Type=Application
Name=Delta
Comment=Local dashboard for your AI coding agents
Exec=$EXEC
Icon=$APP_DIR/public/assets/icons/icon-512.png
Terminal=false
Categories=Development;
EOF
      chmod +x "$DESKTOP_FILE"
      say "Delta is in your applications menu ($DESKTOP_FILE)"
      if ask "Start Delta automatically when you log in?" N; then
        mkdir -p "$(dirname "$AUTOSTART_FILE")"
        sed -e "s|^Exec=\(.*\) launch\$|Exec=\1 launch --no-open|" "$DESKTOP_FILE" > "$AUTOSTART_FILE"
        say "Delta will start when you log in ($AUTOSTART_FILE)"
      fi
    fi
  fi

  # ---------------------------------------------------------------- start
  local PORT_SHOWN="${PORT:-3000}"
  if [ "${DELTA_NO_START:-}" != "1" ]; then
    step "Starting Delta"
    # After an update the page that asked for it reloads itself, so no new tab.
    (
      open_flag=""
      if [ "${DELTA_UPDATE:-}" = "1" ]; then open_flag="--no-open"; unset DELTA_UPDATE DELTA_YES DELTA_INSTALL_DIR DELTA_UPDATE_RESULT; fi # not for Delta or its agents
      "$NODE" "$APP_DIR/bin/delta.js" launch $open_flag </dev/null
    ) || say "Delta did not start. See $DATA_HOME/logs/delta.log"
  fi

  say ""
  say "Done. Delta: http://localhost:$PORT_SHOWN  (the first time, you create your account there)"
  [ "$PTY_OK" = "1" ] || say "Note: terminals could not be set up (node-pty). Everything else works. To fix: install build tools (macOS: xcode-select --install; Linux: build-essential python3), then: cd $(printf '%q' "$APP_DIR") && npm rebuild node-pty"
  say ""
  say "  App:     $APP_DIR"
  say "  Data:    $DATA_HOME  (threads, settings, login; kept on update and uninstall)"
  say "  Log:     $DATA_HOME/logs/delta.log"
  if grep -q 'delta-app launcher' "$CLI_LINK" 2>/dev/null; then say "  Stop:    delta stop   (or: $CLI_LINK stop)"; else say "  Stop:    $(printf '%q' "$NODE") $(printf '%q' "$APP_DIR/bin/delta.js") stop"; fi
  say "  Update:  run the same install line again"
  say "  Remove:  curl -fsSL https://raw.githubusercontent.com/$REPO/$BRANCH/scripts/install.sh | bash -s -- --uninstall"
}

# XML text, and one argument of a .desktop Exec line (quoted, with its four reserved characters escaped).
xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
dexec() { printf '"%s"' "$(printf '%s' "$1" | sed -e 's/[\\"`$]/\\&/g')"; }

main "$@"

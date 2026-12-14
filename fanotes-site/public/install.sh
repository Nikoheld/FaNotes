#!/bin/sh
# Installs FaNotes for this user on Linux (x86_64):
#
#   curl -fsSL https://fanotes.fasrv.ch/install.sh | bash
#
# It downloads the newest stable release from GitHub, checks its SHA-256 and puts it where the app's own updater
# expects it: ~/.local/opt/FaNotes/FaNotes.AppImage, a menu entry and the command `fanotes`. FaNotes then updates itself.
# A newer version (a beta) is never replaced by an older one, and notes are never touched.
#
#   curl -fsSL https://fanotes.fasrv.ch/install.sh | bash -s -- --uninstall
#
# FANOTES_NO_SUDO=1 skips the two system settings that need sudo and only prints their commands.
set -eu

# Everything is in functions and runs from the last line, so a download that breaks off runs nothing.
SITE="${FANOTES_INSTALL_SITE:-https://fanotes.fasrv.ch}"
RELEASES=https://github.com/Nikoheld/FaNotes/releases/download

case "${LC_ALL:-${LC_MESSAGES:-${LANG:-}}}" in de*) GERMAN=1 ;; *) GERMAN=0 ;; esac
text() { if [ "$GERMAN" = 1 ]; then printf '%s' "$1"; else printf '%s' "$2"; fi; }
say() { printf '%s\n' "$(text "$1" "$2")"; }
fail() { printf 'FaNotes: %s\n' "$(text "$1" "$2")" >&2; exit 1; }

# The version inside an AppImage, without starting or mounting it.
version_of() {
  rm -rf "$WORK/squashfs-root"
  (cd "$WORK" && "$1" --appimage-extract fanotes.desktop >/dev/null 2>&1) || return 0
  sed -n 's/^X-AppImage-Version=//p' "$WORK/squashfs-root/fanotes.desktop" 2>/dev/null | head -n 1
}

# True when version $1 is at least $2. "~" sorts 2026.12.1-beta.3 before 2026.12.1.
at_least() {
  [ "$(printf '%s\n%s\n' "$1" "$2" | sed 's/-/~/' | sort -V | tail -n 1)" = "$(printf '%s' "$1" | sed 's/-/~/')" ]
}

is_appimage() { [ -f "$1" ] && [ ! -L "$1" ] && [ "$(dd if="$1" bs=1 skip=8 count=2 2>/dev/null)" = AI ]; }

paths() {
  [ -n "${HOME:-}" ] && [ -d "$HOME" ] || fail 'Das Benutzerverzeichnis fehlt (HOME).' 'There is no home directory (HOME).'
  DATA="$HOME/.local/share"
  TARGET="$HOME/.local/opt/FaNotes/FaNotes.AppImage"
  COMMAND="$HOME/.local/bin/fanotes"
  DESKTOP="$DATA/applications/fanotes.desktop"
  ICON="$DATA/icons/hicolor/512x512/apps/fanotes.png"
  APPARMOR=/etc/apparmor.d/fanotes-appimage
  # An AppImage that was put at ~/.local/bin/fanotes by hand stays there and is updated in its place.
  if is_appimage "$COMMAND"; then TARGET="$COMMAND"; fi
}

refresh_menu() {
  command -v update-desktop-database >/dev/null 2>&1 && update-desktop-database "$DATA/applications" >/dev/null 2>&1
  command -v gtk-update-icon-cache >/dev/null 2>&1 && gtk-update-icon-cache -f -t -i "$DATA/icons/hicolor" >/dev/null 2>&1
  return 0
}

uninstall() {
  rm -f "$TARGET"
  rmdir "$(dirname "$TARGET")" 2>/dev/null || true
  if [ -L "$COMMAND" ] && [ "$(readlink "$COMMAND")" = "$TARGET" ]; then rm -f "$COMMAND"; fi
  if grep -qs '^X-FaNotes-Managed=true$' "$DESKTOP"; then rm -f "$DESKTOP" "$ICON"; fi
  rm -f "$DATA/applications/fanotes-url-handler.desktop"
  refresh_menu
  say 'FaNotes ist entfernt. Deine Notizen und Einstellungen sind noch da.' 'FaNotes is removed. Your notes and settings are still there.'
  if [ -e "$APPARMOR" ]; then
    say "Die Systemregel entfernst du mit: sudo rm $APPARMOR" "To remove the system rule as well: sudo rm $APPARMOR"
  fi
}

write_launcher() {
  if [ -L "$DESKTOP" ] || { [ -s "$DESKTOP" ] && ! grep -q '^X-FaNotes-Managed=true$' "$DESKTOP"; }; then
    say "Dein eigener Menüeintrag bleibt unverändert: $DESKTOP" "Your own menu entry stays as it is: $DESKTOP"
    return 0
  fi
  mkdir -p "$(dirname "$DESKTOP")" "$(dirname "$ICON")"
  rm -rf "$WORK/squashfs-root"
  png=usr/share/icons/hicolor/512x512/apps/fanotes.png
  (cd "$WORK" && "$TARGET" --appimage-extract "$png" >/dev/null 2>&1) || true
  if [ -s "$WORK/squashfs-root/$png" ] && [ ! -L "$ICON" ]; then
    cp "$WORK/squashfs-root/$png" "$ICON"
    chmod 644 "$ICON"
  fi
  # The same entry as writeManagedDesktopEntry in fanotes/electron/updater.cjs, which keeps it up to date.
  quoted="$(printf '%s' "$TARGET" | sed 's/[\\"`$]/\\&/g')"
  cat > "$DESKTOP.new" <<EOF
[Desktop Entry]
Type=Application
Name=FaNotes
Comment=Markdown-Notizen mit Handschrift
Exec="$quoted" %U
TryExec="$quoted"
Icon=$ICON
Terminal=false
Categories=Education;Office;
MimeType=text/markdown;
StartupNotify=true
X-FaNotes-Managed=true
EOF
  chmod 644 "$DESKTOP.new"
  mv -f "$DESKTOP.new" "$DESKTOP"
  refresh_menu
}

write_command() {
  [ "$TARGET" = "$COMMAND" ] && return 0
  if [ -e "$COMMAND" ] && [ ! -L "$COMMAND" ]; then
    say "$COMMAND gehört zu etwas anderem und bleibt unverändert." "$COMMAND belongs to something else and stays as it is."
    return 0
  fi
  mkdir -p "$(dirname "$COMMAND")"
  ln -sfn "$TARGET" "$COMMAND"
}

has_fuse2() {
  for config in ldconfig /sbin/ldconfig /usr/sbin/ldconfig; do
    if command -v "$config" >/dev/null 2>&1; then "$config" -p 2>/dev/null | grep -q 'libfuse\.so\.2 .*x86-64' && return 0; fi
  done
  for directory in /lib /lib64 /usr/lib /usr/lib64 /lib/x86_64-linux-gnu /usr/lib/x86_64-linux-gnu; do
    [ -e "$directory/libfuse.so.2" ] && return 0
  done
  return 1
}

fuse_command() {
  if command -v apt-get >/dev/null 2>&1; then
    # Ubuntu 24.04 and Debian 13 renamed the package.
    if apt-cache show libfuse2t64 >/dev/null 2>&1; then echo 'apt-get install -y -qq libfuse2t64'; else echo 'apt-get install -y -qq libfuse2'; fi
  elif command -v pacman >/dev/null 2>&1; then echo 'pacman -S --needed --noconfirm fuse2'
  elif command -v dnf >/dev/null 2>&1; then echo 'dnf install -y fuse-libs'
  elif command -v zypper >/dev/null 2>&1; then echo 'zypper --non-interactive install libfuse2'
  fi
}

as_root() {
  [ "${FANOTES_NO_SUDO:-}" != 1 ] && command -v sudo >/dev/null 2>&1 && sudo "$@"
}

# Ubuntu 23.10 and newer only let programs with an AppArmor profile start the browser sandbox FaNotes runs in.
sandbox_restricted() { [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" = 1 ]; }

apparmor_profile() {
  cat <<EOF
# Written by the FaNotes installer: lets FaNotes use its own sandbox (user namespaces). Nothing else changes.
abi <abi/4.0>,
include <tunables/global>

profile fanotes-appimage "$TARGET" flags=(unconfined) {
  userns,
}
EOF
}

prepare_system() {
  if ! has_fuse2; then
    install_fuse="$(fuse_command)"
    say 'FaNotes braucht die kleine Systembibliothek FUSE 2. sudo fragt vielleicht nach deinem Passwort.' 'FaNotes needs the small system library FUSE 2. sudo may ask for your password.'
    # shellcheck disable=SC2086 # a fixed command line from fuse_command
    if [ -z "$install_fuse" ] || ! as_root $install_fuse </dev/null || ! has_fuse2; then
      READY=0
      say "Das hat nicht geklappt. FaNotes startet erst, wenn FUSE 2 installiert ist: sudo ${install_fuse:-<Paketverwaltung> install fuse2}" "That did not work. FaNotes starts once FUSE 2 is installed: sudo ${install_fuse:-<package manager> install fuse2}"
    fi
  fi
  if sandbox_restricted; then
    apparmor_profile > "$WORK/apparmor"
    if ! cmp -s "$WORK/apparmor" "$APPARMOR"; then
      say 'Dein System braucht eine Regel, damit FaNotes in seiner Sandbox starten darf. sudo fragt vielleicht nach deinem Passwort.' 'Your system needs a rule that lets FaNotes start in its sandbox. sudo may ask for your password.'
      if ! as_root install -m 644 -o root -g root "$WORK/apparmor" "$APPARMOR" || ! as_root apparmor_parser -r "$APPARMOR"; then
        READY=0
        say 'Das hat nicht geklappt. Führe den Installationsbefehl noch einmal mit einem Konto aus, das sudo benutzen darf.' 'That did not work. Run the install command again with an account that may use sudo.'
      fi
    fi
  fi
}

main() {
  action=install
  case "${1:-}" in
    '') ;;
    --uninstall) action=uninstall ;;
    *) fail "Unbekannte Option: $1" "Unknown option: $1" ;;
  esac
  [ "$(id -u)" != 0 ] || fail 'Bitte ohne sudo und nicht als root ausführen. FaNotes wird nur für dich installiert.' 'Please run this without sudo and not as root. FaNotes is installed for your user only.'
  paths
  if [ "$action" = uninstall ]; then uninstall; return 0; fi

  case "$(uname -s)" in
    Linux) ;;
    MINGW*|MSYS*|CYGWIN*) fail "Unter Windows in PowerShell: irm $SITE/install.ps1 | iex" "On Windows, in PowerShell: irm $SITE/install.ps1 | iex" ;;
    *) fail "FaNotes gibt es für Windows, Linux und im Browser: $SITE/notes/" "FaNotes is available for Windows, Linux and in the browser: $SITE/notes/" ;;
  esac
  case "$(uname -m)" in
    x86_64|amd64) ;;
    *) fail "FaNotes gibt es für Linux nur auf x86_64, nicht auf $(uname -m). Im Browser: $SITE/notes/" "On Linux, FaNotes is available for x86_64 only, not for $(uname -m). In the browser: $SITE/notes/" ;;
  esac
  for tool in curl sha256sum sort sed mktemp; do
    command -v "$tool" >/dev/null 2>&1 || fail "Das Programm $tool fehlt." "The program $tool is missing."
  done
  if [ -e /usr/bin/fanotes ]; then
    fail 'FaNotes ist schon über deine Paketverwaltung installiert (/usr/bin/fanotes). Entferne zuerst dieses Paket.' 'FaNotes is already installed by your package manager (/usr/bin/fanotes). Remove that package first.'
  fi

  mkdir -p "$(dirname "$TARGET")"
  # Beside the target: the finished file then takes its place in one step, also under a running FaNotes.
  WORK="$(mktemp -d "$(dirname "$TARGET")/.fanotes-install.XXXXXX")"
  trap 'rm -rf "$WORK"' EXIT
  trap 'exit 130' INT TERM HUP
  READY=1

  address="$(curl -fsS --retry 3 --connect-timeout 20 -I -o /dev/null -w '%{redirect_url}' "$SITE/download/appimage")" || address=
  version="${address#"$RELEASES"/v}"
  version="${version%%/*}"
  printf '%s\n' "$version" | grep -Eqx '[0-9]{4}\.[0-9]{1,2}\.[0-9]+' && [ "$address" = "$RELEASES/v$version/FaNotes-$version-x86_64.AppImage" ] ||
    fail 'Die neueste Version ist gerade nicht erreichbar. Bitte versuche es in ein paar Minuten noch einmal.' 'The newest version cannot be reached right now. Please try again in a few minutes.'

  installed=
  if is_appimage "$TARGET" && [ -x "$TARGET" ]; then installed="$(version_of "$TARGET")"; fi
  if [ -n "$installed" ] && at_least "$installed" "$version"; then
    say "FaNotes $installed ist schon installiert und aktuell." "FaNotes $installed is already installed and up to date."
  else
    say "FaNotes $version wird geladen (etwa 350 MB) …" "Downloading FaNotes $version (about 350 MB) …"
    # A quiet bar that also works in a pipe; without a terminal there is no bar.
    if [ -t 2 ]; then bar=--progress-bar; else bar=-sS; fi
    curl -fL $bar --retry 3 --connect-timeout 20 -o "$WORK/FaNotes.AppImage" "$SITE/download/appimage" &&
      curl -fsSL --retry 3 --connect-timeout 20 -o "$WORK/SHA256SUMS" "$RELEASES/v$version/SHA256SUMS" ||
      fail 'Der Download ist fehlgeschlagen. Prüfe die Verbindung und den freien Speicherplatz.' 'The download failed. Check the connection and the free disk space.'
    expected="$(sed -n "s/^\([0-9a-f]\{64\}\) [ *]FaNotes-$version-x86_64\.AppImage\$/\1/p" "$WORK/SHA256SUMS")"
    actual="$(sha256sum "$WORK/FaNotes.AppImage" | cut -d ' ' -f 1)"
    [ -n "$expected" ] && [ "$expected" = "$actual" ] || fail 'Die Prüfsumme stimmt nicht. Es wurde nichts installiert.' 'The checksum does not match. Nothing was installed.'
    chmod 755 "$WORK/FaNotes.AppImage"
    [ "$(version_of "$WORK/FaNotes.AppImage")" = "$version" ] || fail 'Das Paket läuft auf diesem System nicht. Es wurde nichts installiert.' 'The package does not run on this system. Nothing was installed.'
    mv -f "$WORK/FaNotes.AppImage" "$TARGET"
    installed="$version"
  fi
  write_launcher
  write_command
  prepare_system

  [ "$READY" = 1 ] || exit 1
  say "Fertig: FaNotes $installed ist installiert. Öffne es über das Startmenü oder mit: fanotes" "Done: FaNotes $installed is installed. Open it from the menu or with: fanotes"
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) ;;
    *) say "In diesem Terminal findest du es unter: $COMMAND" "In this terminal, use the full path: $COMMAND" ;;
  esac
}

main "$@"

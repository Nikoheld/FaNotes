'use strict'

// Linux system-search integrations, user level only (everything lands in $XDG_DATA_HOME, default
// ~/.local/share; never a system path):
//  - GNOME Shell search provider (org.gnome.Shell.SearchProvider2): .ini + D-Bus activatable service
//  - KRunner D-Bus runner (org.kde.krunner1): dbusplugins .desktop + the same service
//  - shared-mime-info type application/x-fanotes-search (subclass of text/plain) so Tracker/LocalSearch,
//    Baloo and Recoll index the sidecars as text, and a handler that opens the real note from a sidecar
//  - rofi script mode and a dmenu-style menu for rofi / wofi / fuzzel / bemenu / walker (--dmenu)
// Every written path is recorded in a manifest so "off" removes exactly what was added.

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { execFile } = require('node:child_process')
const { desktopExecArgument } = require('./protocol-handler.cjs')

const GNOME_NAME = 'ch.fanotes.SearchProvider'
const KDE_NAME = 'ch.fanotes.Runner'
const MIME_TYPE = 'application/x-fanotes-search'
const OPEN_HANDLER = 'fanotes-search-open.desktop'
const OWN_DESKTOP = 'fanotes-search.desktop'
const SERVICE_ARG = '--os-search-service'

const shellQuote = (value) => `'${String(value).replace(/'/gu, `'\\''`)}'`
/** One argument of a D-Bus service Exec line (quotes and backslashes escaped). */
const serviceArgument = (value) => `"${String(value).replace(/[\\"]/gu, (char) => `\\${char}`)}"`

const checkCommand = (command) => {
  if (typeof command !== 'string' || !path.isAbsolute(command) || /[\r\n\0]/u.test(command)) throw new Error('invalid FaNotes executable path')
  return command
}

const dataHomeOf = ({ dataHome, home }) => {
  const base = dataHome && path.isAbsolute(dataHome) ? dataHome : path.join(home || os.homedir(), '.local', 'share')
  if (!path.isAbsolute(base)) throw new Error('no user data directory')
  return base
}

const configHomeOf = ({ configHome, home }) => {
  if (configHome && path.isAbsolute(configHome)) return configHome
  if (home) return path.join(home, '.config')
  const env = process.env.XDG_CONFIG_HOME
  return env && path.isAbsolute(env) ? env : path.join(os.homedir(), '.config')
}

/** Removes our `application/x-fanotes-search=<our handler>` default from mimeapps.list (xdg-mime has no "undo"); other lines stay. */
async function resetMimeDefault({ configHome }) {
  const file = path.join(configHome, 'mimeapps.list')
  let text
  try { text = await fsp.readFile(file, 'utf8') } catch { return false }
  let section = ''
  let changed = false
  const kept = []
  for (const line of text.split('\n')) {
    const header = /^\s*\[(.+)\]\s*$/u.exec(line)
    if (header) section = header[1]
    const match = section === 'Default Applications' ? /^\s*([^=\s]+)\s*=\s*(.*?)\s*$/u.exec(line) : null
    if (!match || match[1] !== MIME_TYPE) { kept.push(line); continue }
    const all = match[2].split(';').filter(Boolean)
    const others = all.filter((entry) => entry !== OPEN_HANDLER)
    if (others.length === all.length) { kept.push(line); continue }
    changed = true
    if (others.length) kept.push(`${MIME_TYPE}=${others.join(';')};`)
  }
  if (!changed) return false
  await fsp.writeFile(file, kept.join('\n'), 'utf8')
  return true
}

/** The .desktop file that GNOME uses to name and launch the provider: a system `fanotes.desktop` if there is one. */
const findDesktopId = ({ dataHome, dataDirs }) => {
  const dirs = [dataHome, ...String(dataDirs ?? '/usr/local/share:/usr/share').split(':').filter(Boolean)]
  for (const dir of dirs) {
    try { if (fs.statSync(path.join(dir, 'applications', 'fanotes.desktop')).isFile()) return 'fanotes.desktop' } catch { /* not there */ }
  }
  return OWN_DESKTOP
}

/** The file set: { relative path under dataHome: text }. Pure; the tests check it as text. */
function buildFiles({ command, opener = command, entry, userData, desktopId = OWN_DESKTOP, scriptsDir }) {
  checkCommand(command)
  checkCommand(opener)
  checkCommand(entry)
  checkCommand(userData)
  const files = {}
  files[`dbus-1/services/${GNOME_NAME}.service`] = `[D-BUS Service]\nName=${GNOME_NAME}\nExec=/usr/bin/env ELECTRON_RUN_AS_NODE=1 ${serviceArgument(`FANOTES_USER_DATA=${userData}`)} ${serviceArgument(`FANOTES_OPEN=${opener}`)} ${serviceArgument(command)} ${serviceArgument(entry)} ${SERVICE_ARG}\n`
  files[`dbus-1/services/${KDE_NAME}.service`] = `[D-BUS Service]\nName=${KDE_NAME}\nExec=/usr/bin/env ELECTRON_RUN_AS_NODE=1 ${serviceArgument(`FANOTES_USER_DATA=${userData}`)} ${serviceArgument(`FANOTES_OPEN=${opener}`)} ${serviceArgument(command)} ${serviceArgument(entry)} ${SERVICE_ARG}\n`
  files[`gnome-shell/search-providers/${GNOME_NAME}.ini`] = `[Shell Search Provider]\nDesktopId=${desktopId}\nBusName=${GNOME_NAME}\nObjectPath=/ch/fanotes/SearchProvider\nVersion=2\n`
  files['krunner/dbusplugins/fanotes.desktop'] = [
    '[Desktop Entry]',
    'Type=Service',
    'Name=FaNotes',
    'Comment=Search FaNotes notes, handwriting, PDF text and worksheets',
    'Icon=fanotes',
    'X-KDE-PluginInfo-Name=fanotes',
    'X-KDE-PluginInfo-Version=1',
    'X-KDE-ServiceTypes=Plasma/Runner',
    'X-Plasma-API=DBus',
    `X-Plasma-DBusRunner-Service=${KDE_NAME}`,
    'X-Plasma-DBusRunner-Path=/runner',
    '',
  ].join('\n')
  if (desktopId === OWN_DESKTOP) {
    files[`applications/${OWN_DESKTOP}`] = [
      '[Desktop Entry]', 'Type=Application', 'Name=FaNotes', 'Comment=Notes with handwriting, PDF and OCR search',
      `Exec=${desktopExecArgument(opener)} %U`, 'Icon=fanotes', 'Terminal=false', 'NoDisplay=true', 'Categories=Office;', '',
    ].join('\n')
  }
  files['mime/packages/application-x-fanotes-search.xml'] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">',
    `  <mime-type type="${MIME_TYPE}">`,
    '    <comment>FaNotes search index</comment>',
    '    <comment xml:lang="de">FaNotes-Suchindex</comment>',
    '    <sub-class-of type="text/plain"/>',
    '    <glob pattern="*.fnsearch"/>',
    '  </mime-type>',
    '</mime-info>',
    '',
  ].join('\n')
  files[`applications/${OPEN_HANDLER}`] = [
    '[Desktop Entry]', 'Type=Application', 'Name=FaNotes (search index)',
    `Exec=${desktopExecArgument(opener)} --open-sidecar %f`, 'Icon=fanotes', 'Terminal=false', 'NoDisplay=true', `MimeType=${MIME_TYPE};`, '',
  ].join('\n')
  const dir = scriptsDir
  files[`${dir}/fanotes-search`] = `#!/bin/sh
# FaNotes search from a terminal or a script: fanotes-search "query" [--json|--tsv] [--limit N]
export FANOTES_USER_DATA=${shellQuote(userData)}
if command -v node >/dev/null 2>&1; then exec node ${shellQuote(entry)} --search "$@"; fi
exec env ELECTRON_RUN_AS_NODE=1 ${shellQuote(command)} ${shellQuote(entry)} --search "$@"
`
  files[`${dir}/fanotes-rofi`] = rofiScript(command, entry, userData, opener)
  files[`${dir}/fanotes-search-menu`] = menuScript(command, entry, userData, opener)
  return files
}

const SCRIPT_MODE = 0o755

/** rofi script mode: type a query, press Enter, pick a result. */
function rofiScript(command, entry, userData, opener) {
  return `#!/bin/bash
# FaNotes as a rofi mode:  rofi -show fanotes -modi "fanotes:$HOME/.local/share/fanotes/os-search/fanotes-rofi"
FANOTES=${shellQuote(command)}
ENTRY=${shellQuote(entry)}
OPENER=${shellQuote(opener)}
search() { # plain node answers in about 50 ms; the app's own runtime in about 200 ms
  if command -v node >/dev/null 2>&1; then FANOTES_USER_DATA=${shellQuote(userData)} node "$ENTRY" --search "$@"
  else ELECTRON_RUN_AS_NODE=1 FANOTES_USER_DATA=${shellQuote(userData)} "$FANOTES" "$ENTRY" --search "$@"; fi
}
if [ -n "$ROFI_INFO" ] && [ "$ROFI_RETV" = "1" ]; then
  # a result was chosen: open that note in FaNotes (the info is a fanotes://open/... link)
  case "$ROFI_INFO" in fanotes://open/*) ( setsid "$OPENER" "$ROFI_INFO" >/dev/null 2>&1 & ) ;; esac
  exit 0
fi
printf '\\0prompt\\x1fFaNotes\\n\\0message\\x1fType a word and press Enter\\n'
query="$1"
[ -z "$query" ] && exit 0
printf '\\0message\\x1fResults for: %s\\n' "\${query//[^[:print:]]/ }"
search "$query" --tsv --limit 30 2>/dev/null | while IFS=$'\\t' read -r title path uri snippet; do
  printf '%s  —  %s\\0info\\x1f%s\\x1fmeta\\x1f%s\\n' "$title" "$path" "$uri" "$snippet"
done
`
}

/** dmenu-style: asks for a query, lists the results, opens the choice. Works with rofi, wofi, fuzzel, bemenu and walker. */
function menuScript(command, entry, userData, opener) {
  return `#!/bin/bash
# fanotes-search-menu [query]   (set FANOTES_MENU to rofi, wofi, fuzzel, bemenu or walker to pick one)
FANOTES=${shellQuote(command)}
ENTRY=${shellQuote(entry)}
OPENER=${shellQuote(opener)}
search() { # plain node answers in about 50 ms; the app's own runtime in about 200 ms
  if command -v node >/dev/null 2>&1; then FANOTES_USER_DATA=${shellQuote(userData)} node "$ENTRY" --search "$@"
  else ELECTRON_RUN_AS_NODE=1 FANOTES_USER_DATA=${shellQuote(userData)} "$FANOTES" "$ENTRY" --search "$@"; fi
}
pick() { # $1 prompt; list on stdin; the chosen or typed line on stdout
  case "$MENU" in
    rofi) rofi -dmenu -i -p "$1" ;;
    wofi) wofi --dmenu --prompt "$1" ;;
    fuzzel) fuzzel --dmenu --prompt "$1 " ;;
    bemenu) bemenu -p "$1" ;;
    walker) walker --dmenu --placeholder "$1" ;;
    *) return 1 ;;
  esac
}
MENU="\${FANOTES_MENU:-}"
if [ -z "$MENU" ]; then
  for candidate in rofi wofi fuzzel bemenu walker; do command -v "$candidate" >/dev/null 2>&1 && { MENU="$candidate"; break; }; done
fi
[ -z "$MENU" ] && { echo "fanotes-search-menu: no launcher found (rofi, wofi, fuzzel, bemenu, walker)" >&2; exit 1; }
query="$1"
[ -z "$query" ] && query="$(: | pick "FaNotes")"
[ -z "$query" ] && exit 0
results="$(search "$query" --tsv --limit 30 2>/dev/null)"
[ -z "$results" ] && { command -v notify-send >/dev/null 2>&1 && notify-send "FaNotes" "Nothing found for: $query"; exit 0; }
choice="$(printf '%s\\n' "$results" | awk -F'\\t' '{ printf "%s  —  %s\\n", $1, $2 }' | pick "FaNotes: $query")"
[ -z "$choice" ] && exit 0
uri="$(printf '%s\\n' "$results" | WANT="$choice" awk -F'\\t' '{ if (($1 "  —  " $2) == ENVIRON["WANT"]) { print $3; exit } }')"
case "$uri" in fanotes://open/*) exec "$OPENER" "$uri" ;; esac
`
}

const run = (command, args, runCommand) => (runCommand ?? ((cmd, argv) => new Promise((resolve) => {
  try { execFile(cmd, argv, { timeout: 15_000 }, () => resolve()) } catch { resolve() }
})))(command, args)

const MANIFEST = 'fanotes/os-search/manifest.json'

async function writeFileAtomic(target, text, mode) {
  await fsp.mkdir(path.dirname(target), { recursive: true })
  const temporary = `${target}.${process.pid}.tmp`
  await fsp.writeFile(temporary, text, { encoding: 'utf8', mode })
  await fsp.rename(temporary, target)
}

/**
 * Writes the integration files. `scriptsDir` lives under the data home too
 * (default `fanotes/os-search`). Returns { files, dataHome, scriptsPath }.
 */
async function install({ command, opener, entry, userData, home, dataHome: dataHomeOption, dataDirs = process.env.XDG_DATA_DIRS, runCommand } = {}) {
  const dataHome = dataHomeOf({ dataHome: dataHomeOption, home })
  const scriptsDir = 'fanotes/os-search'
  const desktopId = findDesktopId({ dataHome, dataDirs })
  const files = buildFiles({ command, opener: opener || command, entry, userData, desktopId, scriptsDir })
  const written = []
  for (const [relative, text] of Object.entries(files)) {
    const target = path.join(dataHome, relative)
    await writeFileAtomic(target, text, relative.startsWith(`${scriptsDir}/`) ? SCRIPT_MODE : 0o644)
    written.push(relative)
  }
  await writeFileAtomic(path.join(dataHome, MANIFEST), `${JSON.stringify({ version: 1, files: written })}\n`, 0o644)
  await run('update-mime-database', [path.join(dataHome, 'mime')], runCommand)
  await run('update-desktop-database', [path.join(dataHome, 'applications')], runCommand)
  await run('xdg-mime', ['default', OPEN_HANDLER, MIME_TYPE], runCommand)
  return { dataHome, files: written, scriptsPath: path.join(dataHome, scriptsDir), desktopId }
}

/** Removes exactly what `install` wrote. */
async function uninstall({ home, dataHome: dataHomeOption, configHome, runCommand } = {}) {
  const dataHome = dataHomeOf({ dataHome: dataHomeOption, home })
  let list = []
  try { list = JSON.parse(await fsp.readFile(path.join(dataHome, MANIFEST), 'utf8')).files } catch { return { removed: [] } }
  const removed = []
  for (const relative of Array.isArray(list) ? list : []) {
    if (typeof relative !== 'string' || relative.includes('..') || path.isAbsolute(relative)) continue
    await fsp.rm(path.join(dataHome, relative), { force: true }).catch(() => undefined)
    removed.push(relative)
  }
  await fsp.rm(path.join(dataHome, MANIFEST), { force: true }).catch(() => undefined)
  // install() set our handler as the default for the MIME type; drop that line from the user's mimeapps.list.
  await resetMimeDefault({ configHome: configHomeOf({ configHome, home }) }).catch(() => false)
  for (const dir of ['fanotes/os-search', 'fanotes']) await fsp.rmdir(path.join(dataHome, dir)).catch(() => undefined)
  await run('update-mime-database', [path.join(dataHome, 'mime')], runCommand)
  await run('update-desktop-database', [path.join(dataHome, 'applications')], runCommand)
  return { removed }
}

/** True when the manifest of an earlier setup exists. */
const isInstalled = ({ home, dataHome } = {}) => {
  try { return fs.statSync(path.join(dataHomeOf({ dataHome, home }), MANIFEST)).isFile() } catch { return false }
}

/** Hyprland/ML4W text for the Settings page. `scriptsPath` is the directory install() returned. */
const hyprlandHint = (scriptsPath) => [
  `# FaNotes in rofi (ML4W Dotfiles use rofi): add to ~/.config/hypr/conf/custom.conf, or any file your hyprland.conf sources`,
  `bind = SUPER CTRL, F, exec, rofi -show fanotes -modi "fanotes:${scriptsPath}/fanotes-rofi"`,
  `# same with a one-shot prompt that also works with wofi, fuzzel, bemenu and walker --dmenu`,
  `# bind = SUPER CTRL, F, exec, ${scriptsPath}/fanotes-search-menu`,
].join('\n')

module.exports = {
  GNOME_NAME, KDE_NAME, MANIFEST, MIME_TYPE, OPEN_HANDLER, OWN_DESKTOP,
  buildFiles, findDesktopId, hyprlandHint, install, isInstalled, menuScript, rofiScript, serviceArgument, shellQuote, uninstall,
}

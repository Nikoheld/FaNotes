'use strict'

// fanotes://share/<id> deep links: the strict parser used by main.cjs for argv and open-url,
// and the per-user URL handler for the Linux AppImage. An AppImage has no installed .desktop
// file, so Electron's setAsDefaultProtocolClient (xdg-settings with the package's desktop name)
// has nothing to point at; this writes a small hidden handler entry instead.

const fs = require('node:fs')
const path = require('node:path')
const { execFile } = require('node:child_process')

const SHARE_LINK = /^fanotes:\/\/share\/([a-f0-9]{32})\/?$/iu
const HANDLER_NAME = 'fanotes-url-handler.desktop'
const SCHEME_MIME = 'x-scheme-handler/fanotes'
// .fanote notes (docs/FANOTE_FORMAT.md 12); the shared-mime-info file comes from fanote-open.cjs.
const FANOTE_MIME = 'application/vnd.fasrv.fanote+zip'
// Web pages: FaNotes is only ever an "Open with" candidate, never their default. The handler lists text/html only when
// another program already is the default for it (xdg-mime query), so an entry that lists it can never be picked as the
// fallback default on a system without one; FaNotes never runs `xdg-mime default` for text/html or writes mimeapps.list.
const HTML_MIME = 'text/html'
// Markdown files (.md, .markdown): listed so that FaNotes appears under "Open with"; the default is only set by the settings button.
const MARKDOWN_MIME = 'text/markdown'
const mimeLine = (html) => `MimeType=${SCHEME_MIME};${FANOTE_MIME};${MARKDOWN_MIME};${html ? `${HTML_MIME};` : ''}`
const MIME_LINE = mimeLine(false)

/** The share id of one exact deep link, lower case, or ''. Surrounding quotes and spaces are ignored; anything else is not. */
function parseShareLink(value) {
  if (typeof value !== 'string' || value.length > 200) return ''
  const trimmed = value.trim().replace(/^(["'])(.*)\1$/u, '$2')
  const match = SHARE_LINK.exec(trimmed)
  return match ? match[1].toLowerCase() : ''
}

/** The first argv element that is exactly a share link. Other arguments never contribute characters. */
function shareIdFromArgv(argv) {
  if (!Array.isArray(argv)) return ''
  for (const arg of argv) {
    const id = parseShareLink(arg)
    if (id) return id
  }
  return ''
}

/**
 * One argument of an Exec key (Desktop Entry spec, "The Exec key"): always quoted; inside the quotes
 * `"`, `` ` ``, `$` and `\` are escaped with a backslash. Then the whole value is escaped as a string
 * value, which doubles every backslash once more. `%` is doubled so it is never a field code.
 */
function desktopExecArgument(value) {
  const quoted = `"${String(value).replace(/[\\"`$]/gu, (char) => `\\${char}`).replace(/%/gu, '%%')}"`
  return quoted.replace(/\\/gu, '\\\\')
}

function buildUrlHandlerDesktopEntry(appImagePath, { html = false } = {}) {
  if (typeof appImagePath !== 'string' || !appImagePath || /[\r\n\0]/u.test(appImagePath)) throw new Error('invalid AppImage path')
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=FaNotes',
    `Exec=${desktopExecArgument(appImagePath)} --ozone-platform=x11 --ozone-platform-hint=x11 %u`,
    'Icon=fanotes',
    'Terminal=false',
    'NoDisplay=true',
    mimeLine(html),
    '',
  ].join('\n')
}

const execLine = (text) => (/^Exec=.*$/mu.exec(String(text || '')) || [''])[0]

/** The desktop entry that is the default for `mime` now ('' when none or when the query fails). */
const queryDefault = (mime) => new Promise((resolve) => {
  try {
    execFile('xdg-mime', ['query', 'default', mime], { timeout: 10_000, windowsHide: true }, (error, stdout) => resolve(error ? '' : String(stdout ?? '').trim()))
  } catch {
    resolve('')
  }
})

const run = (command, args) => new Promise((resolve) => {
  try {
    execFile(command, args, { timeout: 10_000, windowsHide: true }, () => resolve())
  } catch {
    resolve()
  }
})

/**
 * Registers the AppImage as the fanotes:// handler for this user. Writes the entry only when it is
 * missing or points at another AppImage path, and tells xdg to use it on every start. Never throws.
 */
async function registerLinuxUrlHandler({ appImagePath, home, dataHome, runCommand = run, queryDefaultFor = queryDefault } = {}) {
  try {
    if (!appImagePath || !path.isAbsolute(appImagePath)) return false
    const base = dataHome && path.isAbsolute(dataHome) ? dataHome : path.join(home || '', '.local', 'share')
    if (!path.isAbsolute(base)) return false
    const directory = path.join(base, 'applications')
    const target = path.join(directory, HANDLER_NAME)
    // "Open with" for web pages only next to an existing default (another program's), see HTML_MIME above.
    const htmlDefault = await Promise.resolve(queryDefaultFor(HTML_MIME)).catch(() => '')
    const html = /^[^\s/]+\.desktop$/u.test(htmlDefault) && htmlDefault !== HANDLER_NAME
    const text = buildUrlHandlerDesktopEntry(appImagePath, { html })
    const existing = await fs.promises.readFile(target, 'utf8').catch(() => '')
    const unchanged = Boolean(existing) && execLine(existing) === execLine(text) && existing.includes(`\n${mimeLine(html)}\n`)
    if (!unchanged) {
      await fs.promises.mkdir(directory, { recursive: true })
      const temporary = `${target}.${process.pid}.tmp`
      await fs.promises.writeFile(temporary, text, { encoding: 'utf8', mode: 0o644 })
      await fs.promises.rename(temporary, target)
      await runCommand('update-desktop-database', [directory])
    }
    // Always re-assert the default: another tool (or Electron's own xdg-settings call in an older build) may
    // have reset it even though the entry itself is still right.
    await runCommand('xdg-mime', ['default', HANDLER_NAME, SCHEME_MIME])
    await runCommand('xdg-mime', ['default', HANDLER_NAME, FANOTE_MIME])
    return !unchanged
  } catch {
    return false
  }
}

module.exports = {
  HANDLER_NAME,
  buildUrlHandlerDesktopEntry,
  desktopExecArgument,
  parseShareLink,
  registerLinuxUrlHandler,
  shareIdFromArgv,
}

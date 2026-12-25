// fanotes://share/<id> links: the strict parser main.cjs uses for argv and open-url, the Linux AppImage
// URL handler (.desktop text, escaping, write-once), and the packaging that registers the scheme.
// Pure node, no Electron. Usage: node scripts/check-share-protocol.mjs
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const handler = require(path.join(root, 'electron', 'protocol-handler.cjs'))
const { parseShareLink, shareIdFromArgv, buildUrlHandlerDesktopEntry, desktopExecArgument, registerLinuxUrlHandler, chosenDefaults, HANDLER_NAME } = handler

const id = '0123456789abcdef0123456789abcdef'
let passed = 0
const ok = (value, expected, label) => { assert.equal(value, expected, label); passed += 1 }

// Parser: exactly one link, nothing more and nothing less.
ok(parseShareLink(`fanotes://share/${id}`), id, 'plain link')
ok(parseShareLink(`fanotes://share/${id}/`), id, 'trailing slash')
ok(parseShareLink(`FANOTES://SHARE/${id.toUpperCase()}`), id, 'upper case is folded')
ok(parseShareLink(`"fanotes://share/${id}"`), id, 'quoted argv element')
ok(parseShareLink(`  fanotes://share/${id}  `), id, 'surrounding spaces')
ok(parseShareLink(`fanotes://share/${id}/extra`), '', 'extra path')
ok(parseShareLink(`fanotes://share/${id}//`), '', 'two slashes')
ok(parseShareLink(`fanotes://share/${id.slice(1)}`), '', '31 hex chars')
ok(parseShareLink(`fanotes://share/${id}a`), '', '33 hex chars')
ok(parseShareLink(`fanotes://share/${id}?x=1`), '', 'query string')
ok(parseShareLink(`fanotes://share/${id}#x`), '', 'fragment')
ok(parseShareLink(`fanotes://share/${'g'.repeat(32)}`), '', 'not hex')
ok(parseShareLink(`https://share/${id}`), '', 'other scheme')
ok(parseShareLink(`fanotes://note/${id}`), '', 'other host')
ok(parseShareLink(`xfanotes://share/${id}`), '', 'scheme prefix')
ok(parseShareLink(`fanotes://share/${id}"; rm -rf ~`), '', 'shell injection')
ok(parseShareLink(`fanotes://share/${id}\nfanotes://share/${id}`), '', 'newline')
ok(parseShareLink(`fanotes://share/${id}%00`), '', 'encoded NUL')
ok(parseShareLink(`fanotes://share/../${id}`), '', 'path traversal')
ok(parseShareLink(`"fanotes://share/${id}'`), '', 'mismatched quotes')
ok(parseShareLink(null), '', 'null')
ok(parseShareLink(42), '', 'number')
ok(parseShareLink(`fanotes://share/${id}`.padEnd(400, '/')), '', 'overlong')

// argv: a substring of a longer argument never counts, and the first exact element wins.
ok(shareIdFromArgv(['/opt/FaNotes/fanotes', '--ozone-platform=x11', `fanotes://share/${id}`]), id, 'argv element')
ok(shareIdFromArgv(['fanotes', `--flag=fanotes://share/${id}`]), '', 'embedded in another argument')
ok(shareIdFromArgv(['fanotes', `fanotes://share/${id}x`, 'tail']), '', 'joined argv must not create a match')
ok(shareIdFromArgv(['fanotes', `fanotes://share/${'a'.repeat(32)}`, `fanotes://share/${id}`]), 'a'.repeat(32), 'first link wins')
ok(shareIdFromArgv('fanotes://share/' + id), '', 'not an array')
ok(shareIdFromArgv([]), '', 'empty argv')

// main.cjs uses this parser (and no longer greps the joined argv).
const mainSource = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8')
assert.match(mainSource, /require\('\.\/protocol-handler\.cjs'\)/u)
assert.match(mainSource, /const shareOpenIdFromArgv = \(argv\) => shareIdFromArgv\(argv\)/u)
assert.doesNotMatch(mainSource, /argv\.join\(' '\)/u)
assert.match(mainSource, /handle\(IPC\.shareOpenPending/u)
assert.match(mainSource, /if \(!appImageLinux\) \{\s*try \{ app\.setAsDefaultProtocolClient\('fanotes'\)/u)
assert.match(mainSource, /registerLinuxUrlHandler\(\{ appImagePath: process\.env\.APPIMAGE/u)
// fanotes://open note links (main process): they survive a renderer reload, are bound to the vault they were
// checked against, wait for the profile migration, and a link that cannot open says why.
assert.match(mainSource, /on\('did-start-loading', \(\) => \{\s*noteOpenListening = false\s*shareOpenListening = false\s*\}\)/u)
assert.match(mainSource, /paths\.length && vault && vault === currentVaultPath \? paths : \[\]/u)
assert.match(mainSource, /handle\(IPC\.noteOpenPending[\s\S]{0,200}return takePendingNoteOpenPaths\(\)/u)
const queueBody = mainSource.slice(mainSource.indexOf('async function queueNoteLinkFromArgv'), mainSource.indexOf('const shareOpenIdFromArgv'))
assert.ok(queueBody.indexOf('await startupPreparationPromise') > 0 && queueBody.indexOf('await startupPreparationPromise') < queueBody.indexOf('await readConfig()'), 'link waits for startup preparation before reading the config')
assert.match(queueBody, /queueNoteOpen\(resolved\.path, vault\)/u)
for (const text of ['Notiz nicht gefunden.', 'Es ist kein Vault geöffnet.', 'Diese Notiz liegt in einem anderen Vault.']) assert.ok(queueBody.includes(text), text)
const english = JSON.parse(fs.readFileSync(path.join(root, 'resources', 'i18n', 'en.json'), 'utf8'))
for (const text of ['Notiz nicht gefunden.', 'Es ist kein Vault geöffnet.', 'Die Notiz wurde verschoben, umbenannt oder gelöscht. Suche sie über den Titel.']) assert.ok(english[text], `en.json: ${text}`)
passed += 8

const preloadSource = fs.readFileSync(path.join(root, 'electron', 'preload.cjs'), 'utf8')
assert.match(preloadSource, /takePendingShareOpen: \(\) => invoke\(CHANNELS\.shareOpenPending\)/u)
passed += 6

// .desktop Exec escaping (Desktop Entry spec: quote, escape " ` $ \ inside, then escape backslashes again; % doubled).
ok(desktopExecArgument('/home/a/FaNotes.AppImage'), '"/home/a/FaNotes.AppImage"', 'simple path')
ok(desktopExecArgument('/home/a b/Fa Notes.AppImage'), '"/home/a b/Fa Notes.AppImage"', 'spaces stay inside quotes')
ok(desktopExecArgument('/x/"q".AppImage'), '"/x/\\\\"q\\\\".AppImage"', 'double quote')
ok(desktopExecArgument('/x/$HOME.AppImage'), '"/x/\\\\$HOME.AppImage"', 'dollar')
ok(desktopExecArgument('/x/`id`.AppImage'), '"/x/\\\\`id\\\\`.AppImage"', 'backticks')
ok(desktopExecArgument('/x/a\\b.AppImage'), '"/x/a\\\\\\\\b.AppImage"', 'backslash becomes four')
ok(desktopExecArgument('/x/100%.AppImage'), '"/x/100%%.AppImage"', 'percent is not a field code')

const entry = buildUrlHandlerDesktopEntry('/home/user/Apps/FaNotes 2026.AppImage')
assert.match(entry, /^\[Desktop Entry\]$/mu)
assert.match(entry, /^Type=Application$/mu)
assert.match(entry, /^Name=FaNotes$/mu)
assert.match(entry, /^Exec="\/home\/user\/Apps\/FaNotes 2026\.AppImage" %u$/mu)
assert.match(entry, /^MimeType=x-scheme-handler\/fanotes;application\/vnd\.fasrv\.fanote\+zip;text\/markdown;$/mu)
assert.match(buildUrlHandlerDesktopEntry('/x/F.AppImage', { html: true }), /^MimeType=x-scheme-handler\/fanotes;application\/vnd\.fasrv\.fanote\+zip;text\/markdown;text\/html;$/mu)
assert.match(entry, /^NoDisplay=true$/mu)
assert.match(entry, /^Icon=fanotes$/mu)
assert.throws(() => buildUrlHandlerDesktopEntry('/x/a\nExec=evil'), /invalid/u)
assert.throws(() => buildUrlHandlerDesktopEntry(''), /invalid/u)
passed += 9

// Write-once into a temporary data home (xdg-mime/update-desktop-database are best effort and may be missing).
const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'share-protocol-'))
try {
  const dataHome = path.join(temporary, 'data')
  const target = path.join(dataHome, 'applications', HANDLER_NAME)
  ok(await registerLinuxUrlHandler({ appImagePath: 'relative/FaNotes.AppImage', dataHome, queryDefaultFor: () => '' }), false, 'relative AppImage path is refused')
  ok(fs.existsSync(target), false, 'nothing written for a relative path')
  const env = { ...process.env }
  // Keep the real user's MIME defaults untouched: xdg-mime writes to $XDG_CONFIG_HOME.
  process.env.XDG_CONFIG_HOME = path.join(temporary, 'config')
  process.env.XDG_DATA_HOME = dataHome
  process.env.HOME = temporary
  try {
    ok(await registerLinuxUrlHandler({ appImagePath: '/opt/apps/FaNotes.AppImage', dataHome, queryDefaultFor: () => '' }), true, 'first registration writes')
    ok(fs.readFileSync(target, 'utf8'), buildUrlHandlerDesktopEntry('/opt/apps/FaNotes.AppImage'), 'written text')
    ok(await registerLinuxUrlHandler({ appImagePath: '/opt/apps/FaNotes.AppImage', dataHome, queryDefaultFor: () => '' }), false, 'same path is not rewritten')
    // FU2: an unchanged entry still re-asserts the xdg default on every start (something else may have reset it).
    const calls = []
    ok(await registerLinuxUrlHandler({ appImagePath: '/opt/apps/FaNotes.AppImage', dataHome, queryDefaultFor: () => '', runCommand: async (command, args) => { calls.push([command, ...args].join(' ')) } }), false, 'unchanged entry: not rewritten')
    // .fanote files have a program since the first start (the real xdg-mime wrote it above, where it is installed).
    const fanoteChosen = fs.existsSync(path.join(temporary, 'config', 'mimeapps.list'))
    ok(calls.join('|'), [`xdg-mime default ${HANDLER_NAME} x-scheme-handler/fanotes`, ...(fanoteChosen ? [] : [`xdg-mime default ${HANDLER_NAME} application/vnd.fasrv.fanote+zip`])].join('|'), 'unchanged entry: the link handler is claimed again, no desktop-database refresh')
    ok(await registerLinuxUrlHandler({ appImagePath: '/opt/new/FaNotes.AppImage', dataHome, queryDefaultFor: () => '' }), true, 'moved AppImage rewrites')
    assert.match(fs.readFileSync(target, 'utf8'), /^Exec="\/opt\/new\/FaNotes\.AppImage" /mu)
    ok(await registerLinuxUrlHandler({ appImagePath: '/opt/new/FaNotes.AppImage', home: '' }), false, 'no data home: nothing, no throw')
    // Web pages: an "Open with" candidate only next to another program's default, and never made the default itself.
    const htmlCalls = []
    const record = async (command, args) => { htmlCalls.push([command, ...args].join(' ')) }
    const mimeapps = path.join(temporary, 'config', 'mimeapps.list')
    fs.mkdirSync(path.dirname(mimeapps), { recursive: true })
    const kept = fs.existsSync(mimeapps) ? fs.readFileSync(mimeapps, 'utf8') : ''
    // FN-42: firefox only lists text/html, nobody set it. FaNotes would list it too and be the default at the next start.
    ok(await registerLinuxUrlHandler({ appImagePath: '/opt/new/FaNotes.AppImage', dataHome, queryDefaultFor: () => 'firefox.desktop', runCommand: record }), false, 'a browser nobody set as the default: text/html is not listed')
    fs.writeFileSync(mimeapps, '[Added Associations]\ntext/html=firefox.desktop;\n\n[Default Applications]\ntext/html=firefox.desktop\n')
    ok(await registerLinuxUrlHandler({ appImagePath: '/opt/new/FaNotes.AppImage', dataHome, queryDefaultFor: () => 'firefox.desktop', runCommand: record }), true, 'a browser default: the entry is rewritten with text/html')
    assert.match(fs.readFileSync(target, 'utf8'), /^MimeType=x-scheme-handler\/fanotes;application\/vnd\.fasrv\.fanote\+zip;text\/markdown;text\/html;$/mu)
    ok(await registerLinuxUrlHandler({ appImagePath: '/opt/new/FaNotes.AppImage', dataHome, queryDefaultFor: () => 'firefox.desktop', runCommand: record }), false, 'and then left alone')
    ok(await registerLinuxUrlHandler({ appImagePath: '/opt/new/FaNotes.AppImage', dataHome, queryDefaultFor: () => '', runCommand: record }), true, 'no default for text/html: text/html is taken out again')
    assert.match(fs.readFileSync(target, 'utf8'), /^MimeType=x-scheme-handler\/fanotes;application\/vnd\.fasrv\.fanote\+zip;text\/markdown;$/mu)
    ok(await registerLinuxUrlHandler({ appImagePath: '/opt/new/FaNotes.AppImage', dataHome, queryDefaultFor: () => HANDLER_NAME, runCommand: record }), false, 'FaNotes itself is never counted as the other default')
    ok(htmlCalls.some((call) => call.includes('text/html')), false, 'never xdg-mime default for text/html')
    fs.writeFileSync(mimeapps, kept)
    ok(kept.includes('text/html'), false, 'no text/html line in mimeapps.list')
    // FN-72: the program the user chose for .fanote files stays; only where none is chosen FaNotes becomes it.
    const FANOTE = 'application/vnd.fasrv.fanote+zip'
    const fanoteStarts = async (text) => {
      if (text === null) fs.rmSync(mimeapps, { force: true })
      else fs.writeFileSync(mimeapps, text)
      const seen = []
      await registerLinuxUrlHandler({ appImagePath: '/opt/new/FaNotes.AppImage', home: temporary, dataHome, env: { XDG_CONFIG_HOME: path.join(temporary, 'config'), XDG_CONFIG_DIRS: '/nonexistent', XDG_DATA_DIRS: '/nonexistent', XDG_CURRENT_DESKTOP: 'Hyprland' }, queryDefaultFor: () => '', runCommand: async (command, args) => { seen.push(args.join(' ')) } })
      return seen.includes(`default ${HANDLER_NAME} ${FANOTE}`)
    }
    ok(await fanoteStarts(null), true, 'nothing chosen: FaNotes opens .fanote files')
    ok(await fanoteStarts(`[Added Associations]\n${FANOTE}=file-roller.desktop\n`), true, 'a program that is only listed is no choice')
    ok(await fanoteStarts(`[Default Applications]\n${FANOTE}=file-roller.desktop\n`), false, 'the chosen program stays')
    fs.mkdirSync(`${mimeapps}.d`); fs.rmSync(mimeapps); fs.symlinkSync(`${mimeapps}.d`, mimeapps)
    ok(await chosenDefaults(FANOTE, { env: { XDG_CONFIG_HOME: path.dirname(mimeapps) } }), null, 'a list that cannot be read is no "nothing chosen"')
    fs.rmSync(mimeapps); fs.writeFileSync(path.join(path.dirname(mimeapps), 'hyprland-mimeapps.list'), `[Default Applications]\n${FANOTE}=ark.desktop;\n`)
    ok(await fanoteStarts(''), false, 'a choice made for this desktop only counts too')
    // Both with the real tools: many starts, a browser that only lists text/html, no default set anywhere.
    if (spawnSync('xdg-mime', ['--version']).status === 0 && spawnSync('update-desktop-database', ['--help']).status === 0) {
      const real = path.join(temporary, 'real'), system = path.join(real, 'system')
      fs.mkdirSync(path.join(system, 'applications'), { recursive: true })
      fs.writeFileSync(path.join(system, 'applications', 'webview.desktop'), '[Desktop Entry]\nType=Application\nName=Web\nExec=/bin/sh %u\nMimeType=text/html;\n')
      spawnSync('update-desktop-database', [path.join(system, 'applications')])
      Object.assign(process.env, { HOME: real, XDG_CONFIG_HOME: path.join(real, 'config'), XDG_DATA_HOME: path.join(real, 'data'), XDG_DATA_DIRS: system, XDG_CONFIG_DIRS: '/nonexistent', XDG_CURRENT_DESKTOP: 'X-Generic' })
      delete process.env.DESKTOP_SESSION
      fs.mkdirSync(process.env.XDG_CONFIG_HOME, { recursive: true })
      const web = []
      for (let start = 0; start < 4; start += 1) {
        await registerLinuxUrlHandler({ appImagePath: '/opt/new/FaNotes.AppImage', home: real, dataHome: process.env.XDG_DATA_HOME })
        web.push(spawnSync('xdg-mime', ['query', 'default', 'text/html'], { encoding: 'utf8' }).stdout.trim())
      }
      ok(web.join(' '), Array(4).fill('webview.desktop').join(' '), 'real xdg-mime: the browser stays the default over four starts')
      spawnSync('xdg-mime', ['default', 'webview.desktop', FANOTE])
      await registerLinuxUrlHandler({ appImagePath: '/opt/new/FaNotes.AppImage', home: real, dataHome: process.env.XDG_DATA_HOME })
      ok(spawnSync('xdg-mime', ['query', 'default', FANOTE], { encoding: 'utf8' }).stdout.trim(), 'webview.desktop', 'real xdg-mime: the chosen .fanote program stays')
    }
    passed += 2
  } finally {
    for (const key of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'HOME', 'XDG_DATA_DIRS', 'XDG_CONFIG_DIRS', 'XDG_CURRENT_DESKTOP', 'DESKTOP_SESSION']) {
      if (env[key] === undefined) delete process.env[key]
      else process.env[key] = env[key]
    }
  }
} finally {
  fs.rmSync(temporary, { recursive: true, force: true })
}

// Packaging: the scheme is declared for electron-builder, the Arch .desktop and the NSIS uninstaller.
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
assert.deepEqual(pkg.build.protocols, [{ name: 'FaNotes', schemes: ['fanotes'] }])
const desktop = fs.readFileSync(path.join(root, 'packaging', 'fanotes.desktop'), 'utf8')
assert.match(desktop, /^Exec=fanotes %U$/mu)
assert.match(desktop, /^MimeType=x-scheme-handler\/fanotes;application\/vnd\.fasrv\.fanote\+zip;text\/markdown;$/mu, 'a static entry never lists text/html: it could become the implicit default for web pages')
assert.equal(pkg.build.linux.mimeTypes, undefined)
const nsh = fs.readFileSync(path.join(root, 'build', 'installer.nsh'), 'utf8')
const uninstall = nsh.slice(nsh.indexOf('${ifNot} ${isUpdated}'), nsh.indexOf('${endIf}'))
assert.ok(uninstall.includes('DeleteRegKey HKCU "Software\\Classes\\fanotes"'), 'uninstall removes the link handler, an update keeps it')
passed += 4

// The share page builds the same link and nothing else.
const linkSource = fs.readFileSync(path.join(root, 'public', 'share', 'share-link.js'), 'utf8')
const sandbox = {}
new Function('window', `${linkSource}\nwindow.FANOTES_SHARE_LINK = FANOTES_SHARE_LINK`)(sandbox)
const link = sandbox.FANOTES_SHARE_LINK
ok(link.openRequest(id).protocol, `fanotes://share/${id}`, 'page link')
ok(parseShareLink(link.openRequest(id.toUpperCase()).protocol), id, 'page link parses in the app')
ok(link.openRequest(`${id}"><script>`).protocol, '', 'page refuses a bad id')
ok(link.openRequest('').protocol, '', 'page refuses an empty id')

console.log(`share protocol: ${passed} checks passed`)

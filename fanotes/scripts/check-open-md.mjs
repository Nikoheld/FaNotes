// Markdown files from the file manager (electron/external-md.cjs, electron/markdown-default.cjs): the launch arguments,
// and that a file outside the vault is opened and saved without changing anything but the edit: bytes, encoding, BOM,
// line endings, final newline, permissions, links, no new mtime on open, no sidecars, never over a file that changed.
// Pure Node on synthetic temp data; no Electron. The real app is checked by check-open-md-app.mjs.
// Run: node scripts/check-open-md.mjs
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const external = require('../electron/external-md.cjs')
const defaults = require('../electron/markdown-default.cjs')
const protocol = require('../electron/protocol-handler.cjs')

const results = []
const test = async (name, body) => {
  try { await body(); results.push(['PASS', name]) } catch (error) { results.push(['FAIL', name, error]) }
}
const scratch = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'open-md-'))
let counter = 0
const fresh = () => { counter += 1; const dir = path.join(scratch, `case-${counter}`); mkdirSync(dir, { recursive: true }); return dir }
const registry = () => external.createRegistry()
const listing = (dir) => readdirSync(dir).sort()
const fixedTime = new Date('2026-01-02T03:04:05.000Z')
const make = (dir, name, data) => { const file = path.join(dir, name); writeFileSync(file, data); utimesSync(file, fixedTime, fixedTime); return file }
const openEntry = async (file) => { const reg = registry(); const entry = reg.add(file); const text = await reg.read(entry); return { reg, entry, text } }
const save = async (file, mutate, options) => {
  const { reg, entry, text } = await openEntry(file)
  return reg.write(entry, mutate(text), options)
}

await test('launch arguments: spaces, umlauts, emoji, #, %, leading dash, relative, file:// URLs, upper case, quotes, junk', () => {
  const cwd = '/home/u/work dir'
  const parse = (argv) => external.parseMarkdownLaunchArguments(argv, { cwd, platform: 'linux' })
  assert.deepEqual(parse(['/opt/fanotes', '--no-sandbox', '/tmp/a b/Übung ☕.md']), ['/tmp/a b/Übung ☕.md'])
  assert.deepEqual(parse(['/tmp/c#1.md', '/tmp/100%.markdown', '"/tmp/quoted name.md"']), ['/tmp/c#1.md', '/tmp/100%.markdown', '/tmp/quoted name.md'])
  assert.deepEqual(parse(['-notes.md']), ['/home/u/work dir/-notes.md'])
  assert.deepEqual(parse(['--', '--odd.md', '-x.md']), ['/home/u/work dir/--odd.md', '/home/u/work dir/-x.md'])
  assert.deepEqual(parse(['--user-data-dir=/tmp/profile.md']), [], 'an option is no file')
  assert.deepEqual(parse(['rel/README.MD', './x.Markdown', '../up.md']), ['/home/u/work dir/rel/README.MD', '/home/u/work dir/x.Markdown', '/home/u/up.md'])
  assert.deepEqual(parse([pathToFileURL('/tmp/a b/ü#%.md').href, 'file:///tmp/x%20y.md']), ['/tmp/a b/ü#%.md', '/tmp/x y.md'])
  assert.deepEqual(parse(['https://x.test/a.md', 'fanotes://share/' + 'a'.repeat(32), '/tmp/a.txt', '/tmp/.md', '/tmp/dir.md/', '']), [])
  assert.deepEqual(parse(['/tmp/a.md', '/tmp/a.md', '/tmp/b.md']), ['/tmp/a.md', '/tmp/b.md'], 'no duplicates')
  assert.equal(parse(Array.from({ length: 60 }, (_, index) => `/tmp/${index}.md`)).length, external.MAX_LAUNCH_FILES)
  assert.deepEqual(external.parseMarkdownLaunchArguments(['\\\\server\\share\\Notes\\a.md', 'C:\\Users\\Zoë\\b.markdown', 'file://server/share/c.md', 'rel\\d.md'], { cwd: 'C:\\work', platform: 'win32' }), ['\\\\server\\share\\Notes\\a.md', 'C:\\Users\\Zoë\\b.markdown', '\\\\server\\share\\c.md', 'C:\\work\\rel\\d.md'])
})

await test('opening changes nothing: bytes and mtime stay, no sidecar or hidden file appears', async () => {
  const dir = fresh()
  const file = make(dir, 'README.md', '# Titel\r\n\r\nText ohne Ende')
  const before = { bytes: readFileSync(file), mtime: statSync(file).mtimeMs, listing: listing(dir) }
  const { reg, entry, text } = await openEntry(file)
  assert.equal(text, '# Titel\n\nText ohne Ende', 'the editor works on LF')
  // Saving what was loaded writes nothing.
  const same = await reg.write(entry, text)
  assert.equal(same.written, false)
  assert.deepEqual(readFileSync(file), before.bytes)
  assert.equal(statSync(file).mtimeMs, before.mtime, 'no new mtime')
  assert.deepEqual(listing(dir), before.listing)
})

await test('an edit keeps CRLF, a missing final newline, front matter and the BOM', async () => {
  const dir = fresh()
  const file = make(dir, 'a.md', Buffer.from('\ufeff---\r\ntitle: x\r\n---\r\n# A\r\n\r\nLetzte Zeile', 'utf8'))
  const result = await save(file, (text) => text.replace('Letzte Zeile', 'Letzte Zeile!\n\nNeu'))
  assert.equal(result.written, true)
  assert.equal(readFileSync(file, 'utf8'), '\ufeff---\r\ntitle: x\r\n---\r\n# A\r\n\r\nLetzte Zeile!\r\n\r\nNeu')
  assert.deepEqual(listing(dir), ['a.md'])
})

await test('the final newline is what the person leaves: an edit elsewhere keeps it, typing or deleting it at the end changes it', async () => {
  const dir = fresh()
  const a = make(dir, 'a.md', 'eins\nzwei\n')
  await save(a, (text) => text.replace('eins', 'EINS'))
  assert.equal(readFileSync(a, 'utf8'), 'EINS\nzwei\n', 'an edit in the middle keeps the final newline')
  await save(a, (text) => text.replace(/\n$/u, ''))
  assert.equal(readFileSync(a, 'utf8'), 'EINS\nzwei', 'deleting it is kept')
  await save(a, (text) => `${text}\n`)
  assert.equal(readFileSync(a, 'utf8'), 'EINS\nzwei\n', 'typing one into a file that had none is kept')
  const b = make(dir, 'b.md', 'eins\nzwei')
  await save(b, (text) => text.replace('zwei', 'ZWEI'))
  assert.equal(readFileSync(b, 'utf8'), 'eins\nZWEI', 'a file without one stays without')
  const c = make(dir, 'c.md', '')
  await save(c, () => 'neu\n')
  assert.equal(readFileSync(c, 'utf8'), 'neu\n')
  const d = make(dir, 'd.md', 'x\r\n')
  await save(d, (text) => `${text}y\n`)
  assert.equal(readFileSync(d, 'utf8'), 'x\r\ny\r\n')
})

await test('mixed line endings: untouched lines keep their own ending, a changed line keeps its own, new lines take the usual one', async () => {
  const dir = fresh()
  const file = make(dir, 'm.md', 'a\r\nb\nc\r\nd\r\n')
  await save(file, (text) => text.replace('b', 'B'))
  assert.equal(readFileSync(file, 'utf8'), 'a\r\nB\nc\r\nd\r\n')
  await save(file, (text) => `${text}e\n`)
  assert.equal(readFileSync(file, 'utf8'), 'a\r\nB\nc\r\nd\r\ne\r\n')
})

await test('UTF-16 with BOM keeps its encoding; a lone CR file keeps CR', async () => {
  const dir = fresh()
  const le = make(dir, 'le.md', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Grüße\r\nzwei', 'utf16le')]))
  await save(le, (text) => text.replace('zwei', 'drei'))
  assert.deepEqual(readFileSync(le), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Grüße\r\ndrei', 'utf16le')]))
  const cr = make(dir, 'cr.md', 'a\rb\r')
  await save(cr, (text) => text.replace('b', 'c'))
  assert.equal(readFileSync(cr, 'utf8'), 'a\rc\r')
})

await test('permissions, executable bit, symbolic links and hard links survive a save', async () => {
  if (process.platform === 'win32') return
  const dir = fresh()
  const real = make(dir, 'real.md', 'alt\n')
  chmodSync(real, 0o750)
  const inodeBefore = statSync(real).ino
  const link = path.join(dir, 'link.md')
  symlinkSync('real.md', link)
  await save(link, (text) => `${text}neu\n`)
  assert.equal(lstatSync(link).isSymbolicLink(), true, 'the link is still a link')
  assert.equal(readlinkSync(link), 'real.md')
  assert.equal(readFileSync(real, 'utf8'), 'alt\nneu\n')
  assert.equal(statSync(real).mode & 0o7777, 0o750, 'mode kept')
  assert.deepEqual(listing(dir), ['link.md', 'real.md'], 'no temporary file is left')
  assert.equal(statSync(real).ino, inodeBefore, 'the same inode is rewritten (ACLs, xattrs and streams stay with it)')
  // A second name of the same file: the file is rewritten in place, so both names show the new text.
  const other = path.join(dir, 'other.md')
  linkSync(real, other)
  const before = statSync(real).ino
  await save(real, (text) => `${text}drei\n`)
  assert.equal(statSync(real).ino, before, 'a hard-linked file is rewritten in place')
  assert.equal(readFileSync(other, 'utf8'), 'alt\nneu\ndrei\n')
})

await test('a read-only file is refused with a clear message and stays as it is', async () => {
  if (process.platform === 'win32' || process.getuid?.() === 0) return
  const dir = fresh()
  const file = make(dir, 'ro.md', 'fest\n')
  chmodSync(file, 0o444)
  await assert.rejects(save(file, () => 'anders\n'), (error) => error.code === 'EXT_READONLY' && /schreibgeschützt/u.test(error.message))
  assert.equal(readFileSync(file, 'utf8'), 'fest\n')
  assert.deepEqual(listing(dir), ['ro.md'])
})

await test('a file that changed since it was read is never overwritten; an explicit choice overwrites', async () => {
  const dir = fresh()
  const file = make(dir, 'c.md', 'eins\n')
  const { reg, entry, text } = await openEntry(file)
  writeFileSync(file, 'von außen\n')
  assert.equal(await reg.changedOnDisk(entry), true)
  await assert.rejects(reg.write(entry, `${text}meins\n`), (error) => error.code === 'EXT_CHANGED')
  assert.equal(readFileSync(file, 'utf8'), 'von außen\n')
  // Reading again (the tab reloaded or the person chose "load") makes the next save normal.
  const reread = await reg.read(entry)
  assert.equal(reread, 'von außen\n')
  assert.equal((await reg.write(entry, `${reread}meins\n`)).written, true)
  // "Keep mine" after a conflict.
  writeFileSync(file, 'wieder außen\n')
  await assert.rejects(reg.write(entry, 'nur meins\n'), (error) => error.code === 'EXT_CHANGED')
  assert.equal((await reg.write(entry, 'nur meins\n', { overwrite: true })).written, true)
  assert.equal(readFileSync(file, 'utf8'), 'nur meins\n')
})

await test('a deleted or moved file gives a clear message; recreating needs the person\'s choice', async () => {
  const dir = fresh()
  const file = make(dir, 'gone.md', 'text\n')
  const { reg, entry, text } = await openEntry(file)
  rmSync(file)
  assert.equal(await reg.changedOnDisk(entry), true)
  await assert.rejects(reg.write(entry, `${text}mehr\n`), (error) => error.code === 'EXT_MISSING' && /nicht gefunden/u.test(error.message))
  await assert.rejects(reg.read(entry), (error) => error.code === 'EXT_MISSING')
  assert.deepEqual(listing(dir), [])
  const written = await reg.write(entry, `${text}mehr\n`, { recreate: true })
  assert.equal(written.written, true)
  assert.equal(readFileSync(file, 'utf8'), 'text\nmehr\n')
  rmSync(dir, { recursive: true })
  await assert.rejects(reg.write(entry, 'x\n', { recreate: true }), (error) => error.code === 'EXT_MISSING', 'a vanished folder is not recreated')
})

await test('binary, not UTF-8, very large, a folder and an unreadable file give clear messages', async () => {
  const dir = fresh()
  const reg = registry()
  const read = (file) => reg.read(reg.add(file))
  await assert.rejects(read(make(dir, 'bin.md', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 1, 2]))), (error) => error.code === 'EXT_BINARY' && /Binärdaten/u.test(error.message))
  await assert.rejects(read(make(dir, 'latin.md', Buffer.from('Gr\xfc\xdfe', 'latin1'))), (error) => error.code === 'EXT_NOT_UTF8')
  await assert.rejects(read(make(dir, 'big.md', Buffer.alloc(external.MAX_FILE_BYTES + 1, 0x61))), (error) => error.code === 'EXT_TOO_LARGE' && /8 MB/u.test(error.message))
  mkdirSync(path.join(dir, 'folder.md'))
  await assert.rejects(read(path.join(dir, 'folder.md')), (error) => error.code === 'EXT_NOT_FILE')
  await assert.rejects(read(path.join(dir, 'nothing.md')), (error) => error.code === 'EXT_MISSING')
  if (process.platform !== 'win32' && process.getuid?.() !== 0) {
    const locked = make(dir, 'locked.md', 'geheim\n')
    chmodSync(locked, 0)
    await assert.rejects(read(locked), (error) => error.code === 'EXT_UNREADABLE' && /Berechtigung/u.test(error.message))
    chmodSync(locked, 0o600)
  }
})

await test('the virtual path: stable per file, a link and its target are one tab, made-up paths never resolve', async () => {
  const dir = fresh()
  const real = make(dir, 'Über uns #1 ☕.md', 'x\n')
  const reg = registry()
  const key = (file) => path.resolve(file)
  const one = reg.add(real, key(real))
  const two = reg.add(real, key(real))
  assert.equal(reg.virtualPath(one), reg.virtualPath(two))
  assert.match(reg.virtualPath(one), /^external:[0-9a-f]{16}\/Über uns #1 ☕\.md$/u)
  assert.equal(reg.lookup(reg.virtualPath(one)), one)
  assert.equal(reg.lookup(`external:${one.id}/other.md`), null, 'the name has to match')
  assert.equal(reg.lookup('external:0000000000000000/x.md'), null)
  assert.equal(reg.lookup('../../etc/passwd.md'), null)
  assert.equal(external.isVirtualPath('external:0123456789abcdef/a/b.md'), false)
})

await test('relative pictures and links: next to the file, only picture types, no URL, absolute or drive paths', async () => {
  const dir = fresh()
  mkdirSync(path.join(dir, 'docs', 'img'), { recursive: true })
  mkdirSync(path.join(dir, 'sub'))
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
  writeFileSync(path.join(dir, 'docs', 'img', 'ü 1.png'), png)
  writeFileSync(path.join(dir, 'secret.txt'), 'x')
  writeFileSync(path.join(dir, 'top.png'), png)
  const readme = make(path.join(dir, 'docs'), 'README.md', '# x\n')
  make(path.join(dir, 'docs'), 'Weiter.md', '# y\n')
  const reg = registry()
  const entry = reg.add(readme)
  assert.match(await reg.readAsset(entry, 'img/%C3%BC%201.png'), /^data:image\/png;base64,/u)
  assert.match(await reg.readAsset(entry, './img/ü 1.png?raw=1#x'), /^data:image\/png/u)
  assert.match(await reg.readAsset(entry, '../top.png'), /^data:image\/png/u, 'a folder up is allowed, as in Markdown programs')
  for (const bad of ['/etc/passwd.png', '//host/share/a.png', 'C:\\x\\a.png', 'file:///tmp/a.png', 'https://x.test/a.png', 'data:image/png;base64,AAAA', '../secret.txt', 'img/missing.png', '']) {
    await assert.rejects(reg.readAsset(entry, bad), (error) => error.code === 'EXT_MISSING', bad)
  }
  assert.equal(await reg.resolveLink(entry, 'Weiter.md#abschnitt'), path.join(dir, 'docs', 'Weiter.md'))
  assert.equal(await reg.resolveLink(entry, 'Weiter%2Emd'), path.join(dir, 'docs', 'Weiter.md'))
  for (const bad of ['../secret.txt', 'missing.md', '/etc/x.md', 'https://x.test/a.md', 'mailto:a@b.md', '']) assert.equal(await reg.resolveLink(entry, bad), '', bad)
})

await test('Linux launchers list text/markdown: package, updater launcher, hidden handler, install.sh; the managed launcher is upgraded in place', async () => {
  const desktop = readFileSync(path.join(root, 'packaging', 'fanotes.desktop'), 'utf8')
  assert.match(desktop, /^MimeType=.*;text\/markdown;$/mu)
  assert.match(protocol.buildUrlHandlerDesktopEntry('/x/F.AppImage'), /^MimeType=.*;text\/markdown;$/mu)
  assert.match(protocol.buildUrlHandlerDesktopEntry('/x/F.AppImage', { html: true }), /^MimeType=.*;text\/markdown;text\/html;$/mu)
  assert.match(readFileSync(path.join(root, 'electron', 'updater.cjs'), 'utf8'), /Categories=Education;Office;\\nMimeType=text\/markdown;\\nStartupNotify=true\\nX-FaNotes-Managed=true/u)
  assert.match(readFileSync(path.join(root, '..', 'fanotes-site', 'public', 'install.sh'), 'utf8'), /^MimeType=text\/markdown;$/mu)
  const dir = fresh()
  const applications = path.join(dir, 'applications')
  mkdirSync(applications)
  const launcher = path.join(applications, 'fanotes.desktop')
  const run = async () => { const calls = []; const changed = await defaults.ensureManagedLauncherMarkdown({ dataHome: dir, runCommand: async (...call) => { calls.push(call) } }); return { changed, calls } }
  writeFileSync(launcher, '[Desktop Entry]\nName=FaNotes\nExec="/a b/F.AppImage" %U\nCategories=Office;\nX-FaNotes-Managed=true\n')
  const first = await run()
  assert.equal(first.changed, true)
  assert.match(readFileSync(launcher, 'utf8'), /^MimeType=text\/markdown;$/mu)
  assert.equal(readFileSync(launcher, 'utf8').split('\n').filter((line) => line.startsWith('Exec=')).length, 1)
  assert.deepEqual(first.calls[0][0], 'update-desktop-database')
  assert.equal((await run()).changed, false, 'second start: unchanged')
  writeFileSync(launcher, '[Desktop Entry]\nMimeType=x-scheme-handler/fanotes;\nX-FaNotes-Managed=true\n')
  await run()
  assert.match(readFileSync(launcher, 'utf8'), /^MimeType=x-scheme-handler\/fanotes;text\/markdown;$/mu)
  // A launcher the person or a package wrote is never touched.
  writeFileSync(launcher, '[Desktop Entry]\nName=Mine\n')
  assert.equal((await run()).changed, false)
  assert.equal(readFileSync(launcher, 'utf8'), '[Desktop Entry]\nName=Mine\n')
})

await test('the default is only set by the settings button: xdg-mime default on Linux, the Windows page for default apps; portable has none', async () => {
  const dir = fresh()
  const calls = []
  const runCommand = async (command, args) => { calls.push([command, ...args]); return { ok: true, stdout: command === 'xdg-mime' && args[0] === 'query' ? 'other.desktop' : '' } }
  const status = await defaults.markdownDefaultStatus({ platform: 'linux', systemInstall: true, dataHome: dir, runCommand })
  assert.deepEqual(status, { supported: true, platform: 'linux', isDefault: false })
  assert.deepEqual(calls, [['xdg-mime', 'query', 'default', 'text/markdown']], 'asking changes nothing')
  calls.length = 0
  assert.deepEqual(await defaults.setMarkdownDefault({ platform: 'linux', systemInstall: true, dataHome: dir, runCommand }), { ok: true, kind: 'set' })
  assert.deepEqual(calls, [['xdg-mime', 'default', 'fanotes.desktop', 'text/markdown'], ['xdg-mime', 'default', 'fanotes.desktop', 'text/x-markdown']])
  calls.length = 0
  await defaults.setMarkdownDefault({ platform: 'linux', systemInstall: false, dataHome: dir, runCommand })
  assert.deepEqual(calls[0], ['xdg-mime', 'default', defaults.HANDLER_NAME, 'text/markdown'], 'an AppImage without a managed launcher uses the hidden handler')
  const opened = []
  assert.deepEqual(await defaults.setMarkdownDefault({ platform: 'win32', openSettings: async (url) => { opened.push(url) } }), { ok: true, kind: 'settings' })
  assert.deepEqual(opened, ['ms-settings:defaultapps?registeredAppUser=FaNotes'])
  assert.equal((await defaults.markdownDefaultStatus({ platform: 'win32', portable: true })).supported, false)
  assert.equal((await defaults.setMarkdownDefault({ platform: 'win32', portable: true, openSettings: async () => { throw new Error('no') } })).ok, false)
  assert.equal((await defaults.markdownDefaultStatus({ platform: 'linux', systemInstall: true, runCommand: async () => ({ ok: true, stdout: 'fanotes.desktop' }) })).isDefault, true)
})

await test('the owner\'s group survives a save (a file of a second group)', async () => {
  if (process.platform === 'win32') return
  const second = (process.getgroups?.() ?? []).find((gid) => gid !== process.getgid?.())
  if (second === undefined) { console.log('SKIP group check (the user has only one group)'); return }
  const dir = fresh()
  const file = make(dir, 'g.md', 'a\n')
  chmodSync(file, 0o660)
  const { chownSync } = await import('node:fs')
  chownSync(file, process.getuid(), second)
  await save(file, (text) => `${text}b\n`)
  assert.equal(statSync(file).gid, second, 'gid kept')
  assert.equal(statSync(file).mode & 0o777, 0o660)
})

await test('a backup of the old bytes lives in the data folder until the write succeeded, never beside the file', async () => {
  const dir = fresh()
  const backups = path.join(dir, 'recovery')
  const file = make(dir, 'b.md', 'alt\n')
  const reg = external.createRegistry({ backupDir: backups })
  const entry = reg.add(file)
  const text = await reg.read(entry)
  await reg.write(entry, `${text}neu\n`)
  assert.deepEqual(readdirSync(backups), [], 'removed after a successful write')
  assert.deepEqual(listing(dir), ['b.md', 'recovery'])
  assert.equal(readFileSync(file, 'utf8'), 'alt\nneu\n')
  // A backup folder that cannot be written stops the save before the file is touched.
  writeFileSync(path.join(dir, 'blocker'), 'x')
  const blocked = external.createRegistry({ backupDir: path.join(dir, 'blocker', 'sub') })
  const other = blocked.add(file)
  await blocked.read(other)
  await assert.rejects(blocked.write(other, 'ganz anders\n'))
  assert.equal(readFileSync(file, 'utf8'), 'alt\nneu\n')
})

await test('after a restart the virtual path still resolves: the key (real path) is persisted, also through a symlinked folder', async () => {
  if (process.platform === 'win32') return
  const dir = fresh()
  const real = path.join(dir, 'real folder')
  mkdirSync(real)
  make(real, 'Notiz.md', 'x\n')
  symlinkSync(real, path.join(dir, 'link'))
  const viaLink = path.join(dir, 'link', 'Notiz.md')
  let saved = null
  const first = external.createRegistry({ persist: (files) => { saved = files } })
  const entry = first.add(viaLink, await (await import('node:fs/promises')).realpath(viaLink))
  const virtual = first.virtualPath(entry)
  assert.deepEqual(saved, [{ path: viaLink, key: path.join(real, 'Notiz.md') }])
  const second = external.createRegistry({ initial: JSON.parse(JSON.stringify(saved)) })
  assert.equal(second.lookup(virtual)?.path, viaLink, 'the same id after the restart')
  // An entry written by the first version has no key: it falls back to the path.
  const old = external.createRegistry({ initial: [{ path: viaLink }] })
  assert.equal(old.entries().length, 1)
  assert.equal(await old.read(old.entries()[0]), 'x\n')
})

rmSync(scratch, { recursive: true, force: true })
for (const [state, name, error] of results) console.log(`${state} ${name}${error ? `\n${error.stack || error}` : ''}`)
const failed = results.filter(([state]) => state === 'FAIL').length
console.log(`${results.length - failed}/${results.length} passed`)
if (failed) process.exit(1)

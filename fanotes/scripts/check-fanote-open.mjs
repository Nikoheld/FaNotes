// Opening .fanote files from the OS and "Inhalt anzeigen" (docs/FANOTE_FORMAT.md 12, owner decisions 6 and 7):
// launch arguments, inside/outside the vault, free-name import, the read-only zip-slip-safe extraction, the Windows
// file association (package.json, installer.nsh), the Linux .desktop entry, the shared-mime-info file and its magic.
// Pure Node on synthetic temp data; no Electron.
// Run: node scripts/check-fanote-open.mjs
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, existsSync, statSync, mkdirSync, writeFileSync, symlinkSync, readdirSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const open = require('../electron/fanote-open.cjs')
const store = require('../electron/fanote-store.cjs')
const protocol = require('../electron/protocol-handler.cjs')
const { core } = store

const results = []
const test = async (name, body) => {
  try { await body(); results.push(['PASS', name]) } catch (error) { results.push(['FAIL', name, error]) }
}
const scratch = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanote-open-'))
let counter = 0
const fresh = () => {
  counter += 1
  const dir = path.join(scratch, `case-${counter}`)
  mkdirSync(path.join(dir, 'vault'), { recursive: true })
  mkdirSync(path.join(dir, 'outside'), { recursive: true })
  return { vault: path.join(dir, 'vault'), outside: path.join(dir, 'outside'), dir }
}
const utf8 = (text) => new TextEncoder().encode(text)
const makeArchive = async (target, entries = { 'note.md': utf8('# Titel\n') }) => {
  const { bytes } = await core.writeFanote({
    kind: 'markdown', title: path.basename(target, '.fanote'), created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z',
    generator: { app: 'FaNotes', version: 'test', platform: 'linux' }, entries: new Map(Object.entries(entries)),
  })
  await fsp.writeFile(target, bytes)
  return bytes
}
const posix = process.platform !== 'win32'
const abs = (...parts) => path.resolve(path.sep, ...parts)

await test('launch arguments: plain paths (with spaces), file:// URIs, quotes, relative paths', () => {
  const a = abs('home', 'user', 'Meine Notizen', 'Bio Zelle.fanote')
  const parsed = open.parseLaunchArguments(['/opt/FaNotes/fanotes', '--ozone-platform=x11', a, `"${abs('x', 'q u.FANOTE')}"`, pathToFileURL(abs('y', 'ä b.fanote')).href, 'rel/n.fanote'], { cwd: abs('work') })
  assert.deepEqual(parsed.showContents, [])
  assert.deepEqual(parsed.open, [a, abs('x', 'q u.FANOTE'), abs('y', 'ä b.fanote'), abs('work', 'rel', 'n.fanote')])
  assert.deepEqual(open.parseLaunchArguments(['rel/n.fanote'], {}).open, [], 'a relative path without a launch folder is ignored')
})

await test('launch arguments: --show-contents, ignored junk, duplicates and limits', () => {
  const a = abs('d', 'a b.fanote')
  const b = abs('d', 'c.fanote')
  const parsed = open.parseLaunchArguments(['app', '--show-contents', a, b, '--show-contents=' + abs('d', 'e.fanote'), '--flag', 'fanotes://share/0123456789abcdef0123456789abcdef', 'notes.md', 'x.fanote.txt', '.fanote', '', 7, null, b], { cwd: abs('d') })
  assert.deepEqual(parsed.showContents, [a, abs('d', 'e.fanote')])
  assert.deepEqual(parsed.open, [b], 'junk is ignored and the repeated path counts once')
  assert.deepEqual(open.parseLaunchArguments(['--show-contents', '--other', a], {}).showContents, [], 'a flag after --show-contents does not take the path')
  assert.deepEqual(open.parseLaunchArguments(null), { open: [], showContents: [] })
  const many = Array.from({ length: 100 }, (_, i) => abs('m', `${i}.fanote`))
  assert.equal(open.parseLaunchArguments(many).open.length, 16)
  assert.deepEqual(open.parseLaunchArguments([`${abs('d')}/a\0.fanote`]).open, [], 'NUL bytes are refused')
})

await test('logical path -> archive path', () => {
  assert.equal(open.archivePathForLogical('A/X.md'), 'A/X.fanote')
  assert.equal(open.archivePathForLogical('X.pdf'), 'X.fanote')
  assert.equal(open.archivePathForLogical('A/X.famd'), 'A/X.fanote')
  assert.equal(open.archivePathForLogical('A/Projekt.story'), 'A/Projekt.fanote')
  assert.equal(open.archivePathForLogical('A/X.fanote'), 'A/X.fanote')
  for (const bad of ['', '../X.md', 'A/../X.md', '/etc/X.md', 'A//X.md', 'A/X.txt', 'A/X', null, 5]) assert.equal(open.archivePathForLogical(bad), null, String(bad))
})

await test('inside / outside the vault (also through symbolic links)', async () => {
  const { vault, outside } = fresh()
  await fsp.mkdir(path.join(vault, 'Bio'))
  const inside = path.join(vault, 'Bio', 'Zelle.fanote')
  const away = path.join(outside, 'Zelle.fanote')
  await makeArchive(inside)
  await makeArchive(away)
  assert.equal(await open.relativeInside(vault, inside), 'Bio/Zelle.fanote')
  assert.equal(await open.relativeInside(vault, away), null)
  assert.equal(await open.relativeInside(vault, path.join(vault, 'missing.fanote')), null)
  assert.equal(await open.relativeInside(vault, vault), null)
  // A sibling folder that merely starts with the vault's name is not inside.
  const sibling = `${vault}-evil`
  await fsp.mkdir(sibling)
  await makeArchive(path.join(sibling, 'x.fanote'))
  assert.equal(await open.relativeInside(vault, path.join(sibling, 'x.fanote')), null)
  if (posix) {
    symlinkSync(away, path.join(vault, 'link.fanote'))
    assert.equal(await open.relativeInside(vault, path.join(vault, 'link.fanote')), null, 'a link out of the vault is outside')
    symlinkSync(vault, path.join(outside, 'vault-link'))
    assert.equal(await open.relativeInside(vault, path.join(outside, 'vault-link', 'Bio', 'Zelle.fanote')), 'Bio/Zelle.fanote', 'a path through a link to the vault is inside')
  }
  const layout = require('../electron/fanote-layout.cjs')
  assert.equal(layout.logicalPathFor('Bio/Zelle.fanote', 'markdown', undefined), 'Bio/Zelle.md')
})

await test('import copies into the vault root with a free name and never overwrites', async () => {
  const { vault, outside } = fresh()
  const source = path.join(outside, 'Zelle.fanote')
  const bytes = await makeArchive(source)
  const first = await open.importIntoDirectory(vault, source, bytes)
  const second = await open.importIntoDirectory(vault, source, bytes)
  const third = await open.importIntoDirectory(vault, source, bytes)
  assert.deepEqual([first, second, third].map((file) => path.basename(file)), ['Zelle.fanote', 'Zelle (2).fanote', 'Zelle (3).fanote'])
  // An existing different note keeps its bytes.
  await fsp.writeFile(path.join(vault, 'Alt.fanote'), 'ALT')
  const other = await open.importIntoDirectory(vault, path.join(outside, 'Alt.fanote'), bytes)
  assert.equal(path.basename(other), 'Alt (2).fanote')
  assert.equal(readFileSync(path.join(vault, 'Alt.fanote'), 'utf8'), 'ALT')
  assert.deepEqual(readFileSync(first), Buffer.from(bytes))
  assert.deepEqual(readdirSync(vault).sort(), ['Alt (2).fanote', 'Alt.fanote', 'Zelle (2).fanote', 'Zelle (3).fanote', 'Zelle.fanote'])
  // A dangling symbolic link at the free name is not followed.
  if (posix) {
    symlinkSync(path.join(outside, 'victim'), path.join(vault, 'Link.fanote'))
    const linked = await open.importIntoDirectory(vault, 'Link.fanote', bytes)
    assert.equal(path.basename(linked), 'Link (2).fanote')
    assert.equal(existsSync(path.join(outside, 'victim')), false)
  }
  // Hostile file names become plain names.
  const odd = await open.importIntoDirectory(vault, 'a:b*c?.fanote', bytes)
  assert.equal(path.dirname(odd), vault)
  assert.equal(path.basename(odd), 'a_b_c_.fanote')
  const empty = await open.importIntoDirectory(vault, '...fanote', bytes)
  assert.ok(path.basename(empty).endsWith('.fanote') && path.dirname(empty) === vault)
})

await test('Inhalt anzeigen: read-only copy of every entry, replaced on each call, flush hook runs first', async () => {
  const { vault, dir } = fresh()
  const file = path.join(vault, 'Zelle.fanote')
  await makeArchive(file, { 'note.md': utf8('# Zelle\n'), 'pictures/bild.png': new Uint8Array([1, 2, 3]), 'files/a/b.txt': utf8('tief') })
  const target = path.join(dir, 'tmp-root')
  const order = []
  const first = await open.prepareContents(file, { root: target, flush: async (archive) => { order.push(['flush', archive]) } })
  assert.deepEqual(order, [['flush', file]])
  assert.ok(first.directory.startsWith(target + path.sep))
  assert.match(path.basename(first.directory), /^Zelle-[0-9a-f]{8}$/u)
  assert.equal(readFileSync(path.join(first.directory, 'note.md'), 'utf8'), '# Zelle\n')
  assert.equal(readFileSync(path.join(first.directory, 'files', 'a', 'b.txt'), 'utf8'), 'tief')
  assert.deepEqual([...readFileSync(path.join(first.directory, 'pictures', 'bild.png'))], [1, 2, 3])
  assert.equal(first.files.length, 3)
  for (const extracted of first.files) assert.equal(statSync(extracted).mode & 0o222, 0, `${extracted} is read-only`)
  if (posix && process.getuid?.() !== 0) await assert.rejects(fsp.writeFile(path.join(first.directory, 'note.md'), 'x'), /EACCES/u)
  // Stale files from an earlier extraction are gone; the new content replaces the old.
  writeFileSync(path.join(first.directory, 'stale.txt'), 'old', { mode: 0o444 })
  await makeArchive(file, { 'note.md': utf8('# Zelle 2\n') })
  const second = await open.prepareContents(file, { root: target, flush: async () => {} })
  assert.equal(second.directory, first.directory)
  assert.equal(readFileSync(path.join(second.directory, 'note.md'), 'utf8'), '# Zelle 2\n')
  assert.equal(existsSync(path.join(second.directory, 'stale.txt')), false)
  assert.equal(existsSync(path.join(second.directory, 'pictures')), false)
  // Another archive with the same name elsewhere gets its own folder.
  const elsewhere = path.join(dir, 'outside', 'Zelle.fanote')
  await makeArchive(elsewhere)
  assert.notEqual((await open.prepareContents(elsewhere, { root: target })).directory, first.directory)
  // A failing flush stops before anything is extracted.
  const { vault: other, dir: dir2 } = fresh()
  const f2 = path.join(other, 'N.fanote')
  await makeArchive(f2)
  await assert.rejects(open.prepareContents(f2, { root: path.join(dir2, 'r'), flush: async () => { throw new Error('flush failed') } }), /flush failed/u)
  assert.equal(existsSync(path.join(dir2, 'r')), false)
})

await test('Inhalt anzeigen: the default folder is a private mkdtemp folder (0700), never a fixed name in the shared temp folder', async () => {
  const { vault, dir } = fresh()
  const file = path.join(vault, 'Privat.fanote')
  await makeArchive(file, { 'note.md': utf8('# geheim\n') })
  const sharedTmp = path.join(dir, 'shared-tmp')
  mkdirSync(sharedTmp)
  // Another local user created the old fixed folder name first, as a symlink to a folder they can read.
  const attacker = path.join(dir, 'attacker')
  mkdirSync(attacker)
  symlinkSync(attacker, path.join(sharedTmp, open.CONTENTS_FOLDER), 'dir')
  const previous = process.env.TMPDIR
  process.env.TMPDIR = sharedTmp
  try {
    const first = await open.prepareContents(file, { flush: async () => {} })
    const parent = path.dirname(first.directory)
    assert.equal(path.dirname(parent), sharedTmp)
    assert.match(path.basename(parent), /^FaNotes Inhalt-[A-Za-z0-9]{6}$/u)
    if (posix) assert.equal(statSync(parent).mode & 0o777, 0o700)
    assert.deepEqual(readdirSync(attacker), [], 'nothing went through the planted symlink')
    assert.equal(readFileSync(path.join(first.directory, 'note.md'), 'utf8'), '# geheim\n')
    // The same archive again replaces its extraction in the same private folder.
    const second = await open.prepareContents(file, { flush: async () => {} })
    assert.equal(second.directory, first.directory)
  } finally {
    if (previous === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = previous
  }
})

await test('extraction is zip-slip safe: a hostile archive is refused and nothing leaves the folder', async () => {
  const { dir } = fresh()
  const root2 = path.join(dir, 'tmp-root')
  const hostile = path.join(root, 'scripts', 'fixtures', 'fanote', 'bad-zip-slip.fanote')
  await assert.rejects(open.prepareContents(hostile, { root: root2 }), (error) => error?.code === 'bad-entry-name')
  assert.equal(existsSync(path.join(dir, 'evil.txt')), false)
  // Defence in depth: even a validated-looking archive object with bad names is refused by the extractor itself.
  for (const names of [['note.md', '../evil.txt'], ['/etc/evil'], ['a\\..\\..\\evil'], ['note.md', 'a/../../evil']]) {
    const archive = { names, read: async () => new Uint8Array([1]) }
    await assert.rejects(open.extractReadOnlyCopy(archive, path.join(dir, 'x.fanote'), { root: root2 }), /ungültigen Eintrag|außerhalb/u, names.join(','))
    assert.equal(existsSync(path.join(root2, 'evil.txt')), false)
    assert.equal(existsSync(path.join(dir, 'evil.txt')), false)
  }
})

await test('Linux MIME registration writes once, only when changed, and ignores failures', async () => {
  const { dir } = fresh()
  const data = path.join(dir, 'share')
  const calls = []
  const run = async (command, args) => { calls.push([command, ...args].join(' ')) }
  assert.equal(await open.registerLinuxMimeType({ dataHome: data, runCommand: run }), true)
  const written = path.join(data, 'mime', 'packages', 'fanotes-fanote.xml')
  assert.equal(readFileSync(written, 'utf8'), open.MIME_XML)
  assert.deepEqual(calls, [`update-mime-database ${path.join(data, 'mime')}`])
  assert.equal(await open.registerLinuxMimeType({ dataHome: data, runCommand: run }), false, 'unchanged: not rewritten')
  assert.equal(calls.length, 1)
  writeFileSync(written, 'old')
  assert.equal(await open.registerLinuxMimeType({ dataHome: data, runCommand: run }), true, 'changed content is rewritten')
  assert.equal(await open.registerLinuxMimeType({ home: 'relative', dataHome: 'also/relative', runCommand: run }), false)
  assert.equal(await open.registerLinuxMimeType({ dataHome: path.join(dir, 'share2'), runCommand: async () => { throw new Error('boom') } }), false, 'a failing tool never throws')
})

await test('the AppImage / tar.gz handler entry carries the .fanote MIME type', () => {
  const entry = protocol.buildUrlHandlerDesktopEntry('/home/u/FaNotes.AppImage')
  assert.match(entry, /^MimeType=x-scheme-handler\/fanotes;application\/vnd\.fasrv\.fanote\+zip;text\/markdown;$/mu)
  assert.match(entry, /^Exec=.* %u$/mu)
})

await test('package.json fileAssociations', () => {
  const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
  assert.deepEqual(pkg.build.fileAssociations, [{ ext: 'fanote', name: 'FaNotes.Note', description: 'FaNotes-Notiz', mimeType: 'application/vnd.fasrv.fanote+zip', icon: 'build/fanote.ico', role: 'Editor' }])
  assert.equal(pkg.build.fileAssociations[0].mimeType, core.FANOTE_MIME_TYPE)
  assert.ok(existsSync(path.join(root, pkg.build.fileAssociations[0].icon)), 'the note icon exists')
  const ico = readFileSync(path.join(root, 'build', 'fanote.ico'))
  assert.deepEqual([...ico.subarray(0, 4)], [0, 0, 1, 0], 'a real ICO header')
  assert.ok(ico.readUInt16LE(4) >= 4, 'several sizes')
  assert.notDeepEqual(ico, readFileSync(path.join(root, 'build', 'icon.ico')), 'a distinct note icon')
  // Nothing else of the build changed shape.
  assert.equal(pkg.build.win.icon, 'build/icon.ico')
  assert.equal(pkg.build.nsis.perMachine, false)
})

await test('installer.nsh: "Inhalt anzeigen" verb is written and removed', () => {
  const nsh = readFileSync(path.join(root, 'build', 'installer.nsh'), 'utf8')
  const install = nsh.slice(nsh.indexOf('!macro customInstall'))
  const uninstall = nsh.slice(nsh.indexOf('!macro customUnInstall'), nsh.indexOf('!macro customInstall'))
  assert.ok(install.includes('WriteRegStr HKCU "Software\\Classes\\FaNotes.Note\\shell\\inhalt" "" "Inhalt anzeigen"'))
  assert.ok(install.includes(`WriteRegStr HKCU "Software\\Classes\\FaNotes.Note\\shell\\inhalt\\command" "" '"$INSTDIR\\\${APP_EXECUTABLE_FILENAME}" --show-contents "%1"'`))
  assert.ok(uninstall.includes('DeleteRegKey HKCU "Software\\Classes\\FaNotes.Note"'))
  assert.ok(uninstall.includes('DeleteRegKey HKCU "Software\\Classes\\.fanote"'))
  assert.ok(uninstall.indexOf('FaNotes.Note') > uninstall.indexOf('${ifNot} ${isUpdated}'), 'an update keeps the association')
  assert.ok(nsh.includes('Software\\Classes\\.fnsearch'), 'the other registrations are untouched')
})

await test('Linux packaging: .desktop MimeType, PKGBUILD install, mime XML identical everywhere', () => {
  const desktop = readFileSync(path.join(root, 'packaging', 'fanotes.desktop'), 'utf8')
  assert.match(desktop, /^MimeType=x-scheme-handler\/fanotes;application\/vnd\.fasrv\.fanote\+zip;text\/markdown;$/mu)
  assert.match(desktop, / %U$/mu)
  const xml = readFileSync(path.join(root, 'packaging', 'fanotes-fanote.xml'), 'utf8')
  assert.equal(xml, open.MIME_XML, 'the string the app writes is the packaged file')
  const pkgbuild = readFileSync(path.join(root, 'packaging', 'PKGBUILD'), 'utf8')
  assert.ok(pkgbuild.includes('usr/share/mime/packages/fanotes-fanote.xml'))
  assert.ok(pkgbuild.includes(xml), 'PKGBUILD installs the same content')
  const pinned = /'([0-9a-f]{64})'\n\s+'[0-9a-f]{64}'\n\s+'[0-9a-f]{64}'\n\)/u.exec(pkgbuild)
  assert.ok(pinned, 'the PKGBUILD checksums are readable')
  const crypto = require('node:crypto')
  assert.ok(pkgbuild.includes(crypto.createHash('sha256').update(readFileSync(path.join(root, 'packaging', 'fanotes.desktop'))).digest('hex')), 'PKGBUILD pins the current fanotes.desktop')
})

await test('mime XML is well-formed and says what doc 12 says', async () => {
  const file = path.join(root, 'packaging', 'fanotes-fanote.xml')
  const lint = spawnSync('xmllint', ['--noout', file], { encoding: 'utf8' })
  if (!lint.error) assert.equal(lint.status, 0, lint.stderr)
  const { DOMParser } = require('@xmldom/xmldom')
  const problems = []
  const doc = new DOMParser({ onError: (level, message) => problems.push(`${level}: ${message}`) }).parseFromString(readFileSync(file, 'utf8'), 'text/xml')
  assert.deepEqual(problems, [])
  const type = doc.getElementsByTagName('mime-type')[0]
  assert.equal(type.getAttribute('type'), core.FANOTE_MIME_TYPE)
  assert.equal(doc.getElementsByTagName('sub-class-of')[0].getAttribute('type'), 'application/zip')
  assert.equal(doc.getElementsByTagName('glob')[0].getAttribute('pattern'), '*.fanote')
  const magic = doc.getElementsByTagName('magic')[0]
  assert.equal(magic.getAttribute('priority'), '60')
  const match = doc.getElementsByTagName('match')[0]
  assert.equal(match.getAttribute('type'), 'string')
  assert.equal(match.getAttribute('offset'), '30')
  // The magic matches a real archive written by the core (mimetype is the first, stored entry).
  const { vault } = fresh()
  const bytes = await makeArchive(path.join(vault, 'M.fanote'))
  const value = match.getAttribute('value')
  assert.equal(value, `mimetype${core.FANOTE_MIME_TYPE}`)
  assert.equal(Buffer.from(bytes.subarray(30, 30 + value.length)).toString('latin1'), value)
})

rmSync(scratch, { recursive: true, force: true })
let failed = 0
for (const [status, name, error] of results) {
  console.log(`${status} ${name}`)
  if (status === 'FAIL') { failed += 1; console.log(`  ${error?.stack ?? error}`) }
}
console.log(`${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)

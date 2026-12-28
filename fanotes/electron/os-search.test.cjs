'use strict'

// node --test electron/os-search.test.cjs
// System search: deep-link validation, sidecars, headless CLI, launcher files, D-Bus service (private session
// bus), Windows registry entries. Synthetic vaults in temp directories only.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { spawn, spawnSync } = require('node:child_process')

const core = require('./os-search-core.cjs')
const store = require('./os-search-store.cjs')
const cli = require('./os-search-cli.cjs')
const linux = require('./os-search-linux.cjs')
const windows = require('./os-search-windows.cjs')
const main = require('./os-search-main.cjs')
const dbus = require('./dbus-lite.cjs')
const service = require('./os-search-service.cjs')

const VAULT = 'a1'.repeat(16)
// Every folder goes when the tests end, also when one of them failed.
const folders = []
process.on('exit', () => { for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 }) })
const tmp = () => {
  const folder = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-ossearch-'))
  folders.push(folder)
  return folder
}
const doc = (notePath, title, ...texts) => ({ path: notePath, title, units: texts.map((text, index) => ({ kind: index ? 'ink' : 'note', source: index ? 'transcript' : 'text', text })) })

// ── deep links ──────────────────────────────────────────────────────────────

test('open links: valid forms', () => {
  assert.deepEqual(core.parseOpenLink(`fanotes://open/${VAULT}/Physik/Optik.md`), { vaultId: VAULT, path: 'Physik/Optik.md' })
  assert.deepEqual(core.parseOpenLink(`fanotes://open/${VAULT}/B%C3%BCcher/Skript.pdf`), { vaultId: VAULT, path: 'Bücher/Skript.pdf' })
  assert.deepEqual(core.parseOpenLink(`fanotes://open?vault=${VAULT}&path=${encodeURIComponent('A B/c.famd')}`), { vaultId: VAULT, path: 'A B/c.famd' })
  assert.deepEqual(core.parseOpenLink(`  "fanotes://open/${VAULT.toUpperCase()}/x.md"  `), { vaultId: VAULT, path: 'x.md' })
  assert.equal(core.buildOpenLink(VAULT, 'Bücher/A B.md'), `fanotes://open/${VAULT}/B%C3%BCcher/A%20B.md`)
  assert.deepEqual(core.parseOpenLink(core.buildOpenLink(VAULT, 'Bücher/A B#1 %20.md')), { vaultId: VAULT, path: 'Bücher/A B#1 %20.md' })
})

test('open links: everything unsafe is refused', () => {
  const bad = [
    `fanotes://open/${VAULT}/../secret.md`,
    `fanotes://open/${VAULT}/a/%2e%2e/b.md`,
    `fanotes://open/${VAULT}/a%2Fb.md`,
    `fanotes://open/${VAULT}/a%5Cb.md`,
    `fanotes://open/${VAULT}/a/./b.md`,
    `fanotes://open/${VAULT}//b.md`,
    `fanotes://open/${VAULT}/.fanotes/page-text/x.md`,
    `fanotes://open/${VAULT}/.hidden.md`,
    `fanotes://open/${VAULT}/a%00.md`,
    `fanotes://open/${VAULT}/a%0A.md`,
    `fanotes://open/${VAULT}/notes.txt`,
    `fanotes://open/${VAULT}/script.sh`,
    `fanotes://open/${VAULT}/noextension`,
    `fanotes://open/${VAULT}/`,
    `fanotes://open/${VAULT}`,
    `fanotes://open/short/a.md`,
    `fanotes://open/${'g'.repeat(32)}/a.md`,
    `fanotes://open/${VAULT}/a.md?x=1`,
    `fanotes://open/${VAULT}/a.md#frag`,
    `fanotes://open?vault=${VAULT}&path=a.md&extra=1`,
    `fanotes://open?vault=${VAULT}&path=${encodeURIComponent('../a.md')}`,
    `fanotes://open/${VAULT}/%E0%A4%A.md`,
    `fanotes://open/${VAULT}/${'a/'.repeat(70)}b.md`,
    `fanotes://open/${VAULT}/${'a'.repeat(1100)}.md`,
    `fanotes://share/${'a'.repeat(32)}`,
    `http://open/${VAULT}/a.md`,
    `fanotes://open/${VAULT}/a.md fanotes://open/${VAULT}/b.md`,
    '', null, undefined, 42,
  ]
  for (const value of bad) assert.equal(core.parseOpenLink(value), null, String(value))
  assert.equal(core.validNotePath('CON.md', true), false)
  assert.equal(core.validNotePath('a:b.md', true), false)
  assert.equal(core.validNotePath('a.md.', true), false)
  assert.equal(core.validNotePath('a:b.md', false), true)
})

test('open links: argv takes only an exact link', () => {
  const link = `fanotes://open/${VAULT}/a.md`
  assert.deepEqual(core.openLinkFromArgv(['x', '--flag', link]), { vaultId: VAULT, path: 'a.md' })
  assert.equal(core.openLinkFromArgv(['x', `--url=${link}`]), null)
})

test('links resolve only inside the vault (symlinks, missing files)', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp()
  const vault = path.join(dir, 'vault')
  const outside = path.join(dir, 'outside')
  await fsp.mkdir(path.join(vault, 'A'), { recursive: true })
  await fsp.mkdir(outside)
  await fsp.writeFile(path.join(vault, 'A', 'Note.md'), 'x')
  await fsp.writeFile(path.join(outside, 'Secret.md'), 'secret')
  await fsp.symlink(outside, path.join(vault, 'Link'))
  await fsp.symlink(path.join(outside, 'Secret.md'), path.join(vault, 'Evil.md'))
  assert.ok(await core.resolveInsideVault(vault, 'A/Note.md', fsp))
  assert.equal(await core.resolveInsideVault(vault, 'A/Missing.md', fsp), null)
  assert.equal(await core.resolveInsideVault(vault, 'Link/Secret.md', fsp), null)
  assert.equal(await core.resolveInsideVault(vault, 'Evil.md', fsp), null)
  assert.equal(await core.resolveInsideVault(vault, '../outside/Secret.md', fsp), null)
  assert.equal(await core.resolveInsideVault('relative/vault', 'A/Note.md', fsp), null)
  const osSearch = main.createOsSearch({ userData: path.join(dir, 'ud'), documentsDir: path.join(dir, 'docs'), platform: 'linux', command: '/bin/true' })
  const id = require('./vault-exclusions.cjs').vaultKey(vault)
  assert.deepEqual(await osSearch.resolveLink({ vaultId: id, path: 'A/Note.md' }, vault), { path: 'A/Note.md' })
  assert.deepEqual(await osSearch.resolveLink({ vaultId: VAULT, path: 'A/Note.md' }, vault), { error: 'other-vault' })
  assert.deepEqual(await osSearch.resolveLink({ vaultId: id, path: 'Link/Secret.md' }, vault), { error: 'missing' })
})

// ── sidecars ────────────────────────────────────────────────────────────────

test('sidecar names are readable, safe and stable per note', () => {
  const name = core.sidecarFileName('Mathe: Analysis/1 <Test>?', 'Mathe/Analysis.md')
  assert.match(name, /^Mathe Analysis 1 Test \([0-9a-f]{8}\)\.fnsearch$/u)
  assert.equal(name, core.sidecarFileName('Mathe: Analysis/1 <Test>?', 'Mathe/Analysis.md'))
  assert.notEqual(core.sidecarFileName('Same', 'A/Same.md'), core.sidecarFileName('Same', 'B/Same.md'))
  assert.match(core.sidecarFileName('CON', 'x.md'), /^_CON /u)
  assert.match(core.sidecarFileName('', 'x.md'), /^Notiz /u)
  assert.ok(core.sidecarFileName('x'.repeat(500), 'x.md').length < 120)
})

test('sidecars: write, update incrementally, rename, delete, clear', async () => {
  const dir = path.join(tmp(), 'FaNotes Search', 'Vault (a1a1a1a1)')
  const sidecars = store.createSidecarStore({ dir, vaultId: VAULT, vaultName: 'Vault' })
  const list = () => fs.readdirSync(dir).filter((name) => name.endsWith('.fnsearch')).sort()

  let result = await sidecars.apply({ upserts: [doc('A/Optik.md', 'Optik', 'Prisma Brechung', 'Handschrift Linse'), doc('B/Skript.pdf', 'Skript', 'Differentialgleichung')] })
  assert.equal(result.changed, 2)
  assert.equal(list().length, 2)
  const file = path.join(dir, list().find((name) => name.startsWith('Optik')))
  const text = fs.readFileSync(file, 'utf8')
  assert.match(text, /^FaNotes search sidecar v1\nTitle: Optik\nPath: A\/Optik\.md\nVault: Vault\nOpen: fanotes:\/\/open\/a1a1/u)
  assert.match(text, /\[Text\]\nPrisma Brechung/u)
  assert.match(text, /\[Handschrift · Handschrift-Text\]\nHandschrift Linse/u)

  // unchanged content: nothing is rewritten
  const before = fs.statSync(file).mtimeMs
  await new Promise((resolve) => setTimeout(resolve, 20))
  result = await sidecars.apply({ upserts: [doc('A/Optik.md', 'Optik', 'Prisma Brechung', 'Handschrift Linse')] })
  assert.equal(result.changed, 0)
  assert.equal(fs.statSync(file).mtimeMs, before)

  // new OCR text: the same file is updated
  result = await sidecars.apply({ upserts: [doc('A/Optik.md', 'Optik', 'Prisma Brechung', 'Handschrift Linse', 'Neue OCR Zeile')] })
  assert.equal(result.changed, 1)
  assert.match(fs.readFileSync(file, 'utf8'), /Neue OCR Zeile/u)

  // rename: the old file goes, the new one appears with the new title and path
  await sidecars.apply({ upserts: [doc('A/Licht.md', 'Licht', 'Prisma Brechung')], removes: ['A/Optik.md'] })
  assert.ok(!fs.existsSync(file))
  assert.ok(list().some((name) => name.startsWith('Licht')))
  assert.equal(list().length, 2)

  // title change of the same note path replaces the file
  await sidecars.apply({ upserts: [doc('A/Licht.md', 'Lichtlehre', 'Prisma Brechung')] })
  assert.deepEqual(list().map((name) => name.split(' (')[0]), ['Lichtlehre', 'Skript'])

  // a note without any text has no sidecar; a deleted note loses it
  await sidecars.apply({ upserts: [doc('B/Skript.pdf', 'Skript', '   ')] })
  assert.deepEqual(list().map((name) => name.split(' (')[0]), ['Lichtlehre'])

  // keep: everything else goes, strays too
  fs.writeFileSync(path.join(dir, 'Stray (deadbeef).fnsearch'), 'x')
  fs.writeFileSync(path.join(dir, 'other.txt'), 'not ours')
  await sidecars.apply({ upserts: [], keep: ['A/Licht.md'] })
  assert.deepEqual(list().map((name) => name.split(' (')[0]), ['Lichtlehre'])
  await sidecars.apply({ upserts: [], keep: [] , full: true})
  assert.deepEqual(list(), [])
  assert.ok(fs.existsSync(path.join(dir, 'other.txt')))

  await sidecars.apply({ upserts: [doc('C/x.md', 'x', 'text')] })
  await sidecars.clear()
  assert.equal(list().length, 0)
})

test('sidecars: invalid and excluded paths are never written', async () => {
  const dir = path.join(tmp(), 'out')
  const sidecars = store.createSidecarStore({ dir, vaultId: VAULT, vaultName: 'Vault', excluded: core.parseExcluded('Privat\nSchule/Geheim') })
  await sidecars.apply({ upserts: [doc('Privat/Tagebuch.md', 'Tagebuch', 'geheim'), doc('Schule/Geheim/x.md', 'x', 'geheim'), doc('../evil.md', 'evil', 'x'), doc('.fanotes/a.md', 'a', 'x'), doc('Offen/y.md', 'y', 'offen')] })
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.fnsearch')).map((n) => n.split(' (')[0]), ['y'])
  // adding an exclusion later removes what is already written
  await sidecars.setExcluded(core.parseExcluded('Offen'))
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.fnsearch')), [])
})

// ── headless search ─────────────────────────────────────────────────────────

async function syntheticProfile() {
  const userData = tmp()
  const dir = store.vaultFolder(path.join(userData, 'Documents'), 'Test Vault', VAULT)
  const sidecars = store.createSidecarStore({ dir, vaultId: VAULT, vaultName: 'Test Vault' })
  const upserts = [
    doc('Physik/Optik.md', 'Optik', 'Die Brechung des Lichts am Prisma. Größe und Straße.', 'Schnittpunkt der Geraden'),
    { path: 'Bücher/Skript.pdf', title: 'Skript', units: [{ kind: 'pdf-page', page: 3, source: 'ocr', text: 'Differentialgleichung erster Ordnung' }] },
    { path: 'Schule/Arbeit.famd', title: 'Arbeit', units: [{ kind: 'worksheet', page: 1, source: 'text', text: 'Aufgabe: Bestimme die Nullstellen der Funktion' }] },
  ]
  for (let index = 0; index < 300; index += 1) upserts.push(doc(`Viele/Notiz ${index}.md`, `Notiz ${index}`, `Fülltext Nummer ${index} mit ${'lorem ipsum '.repeat(200)}`))
  await sidecars.apply({ upserts })
  await store.writeState(userData, { enabled: true, current: VAULT, vaults: { [VAULT]: { name: 'Test Vault', dir } } })
  return { userData, dir }
}

const runCli = (userData, ...args) => {
  const out = []
  const err = []
  const code = cli.runSearch(['--search', ...args], { userData, stdout: (t) => out.push(t), stderr: (t) => err.push(t) })
  return { code, out: out.join(''), err: err.join('') }
}

test('CLI: finds text, handwriting transcript, OCR page and worksheet text', async () => {
  const { userData } = await syntheticProfile()
  let r = runCli(userData, 'brechung')
  assert.equal(r.code, 0)
  assert.match(r.out, /^Optik\n {2}Test Vault: Physik\/Optik\.md\n {2}Die Brechung des Lichts/u)
  assert.match(r.out, new RegExp(`fanotes://open/${VAULT}/Physik/Optik\\.md`, 'u'))
  assert.match(runCli(userData, 'schnittpunkt').out, /Schnittpunkt der Geraden/u)
  assert.match(runCli(userData, 'differentialgleichung', '--json').out, /"title":"Skript"/u)
  assert.match(runCli(userData, 'nullstellen').out, /Arbeit/u)
  assert.match(runCli(userData, 'STRASSE größe').out, /^Optik/u)
  assert.equal(runCli(userData, 'gibtesnicht').out, '')
  r = runCli(userData, 'differential', '--json')
  const parsed = JSON.parse(r.out)
  assert.deepEqual(Object.keys(parsed[0]).sort(), ['path', 'snippet', 'title', 'uri', 'vault'])
  assert.equal(parsed[0].uri, `fanotes://open/${VAULT}/B%C3%BCcher/Skript.pdf`)
  assert.deepEqual(core.parseOpenLink(parsed[0].uri), { vaultId: VAULT, path: 'Bücher/Skript.pdf' })
  r = runCli(userData, 'fülltext', '--tsv', '--limit', '5')
  assert.equal(r.out.trim().split('\n').length, 5)
  assert.equal(r.out.split('\n')[0].split('\t').length, 4)
  assert.equal(JSON.parse(runCli(userData, 'fülltext', '--json', '--limit=2').out).length, 2)
  // title matches rank first
  assert.match(runCli(userData, 'optik').out, /^Optik/u)
})

test('CLI: errors and states', async () => {
  const { userData } = await syntheticProfile()
  assert.equal(runCli(userData, '').code, 64)
  assert.equal(runCli(userData, 'x', '--limit', '0').code, 64)
  const empty = tmp()
  let r = runCli(empty, 'x', '--json')
  assert.equal(r.code, 2)
  assert.equal(r.out, '[]\n')
  assert.match(r.err, /not set up|off/u)
  await store.writeState(userData, { enabled: false, current: VAULT, vaults: {} })
  assert.equal(runCli(userData, 'brechung').code, 2)
})

test('CLI process: prints results and exits fast on 300 notes', async () => {
  const { userData } = await syntheticProfile()
  const started = process.hrtime.bigint()
  const run = spawnSync(process.execPath, [path.join(__dirname, 'os-search-cli.cjs'), '--search', 'brechung', '--json', '--user-data', userData], { encoding: 'utf8' })
  const ms = Number(process.hrtime.bigint() - started) / 1e6
  assert.equal(run.status, 0)
  assert.equal(JSON.parse(run.stdout)[0].title, 'Optik')
  assert.ok(ms < 1000, `took ${ms} ms`)
  const timed = spawnSync(process.execPath, [path.join(__dirname, 'os-search-cli.cjs'), '--search', 'brechung', '--user-data', userData], { encoding: 'utf8' })
  assert.equal(timed.status, 0)
})

// ── main-process wiring ─────────────────────────────────────────────────────

test('payloads from the renderer are validated', () => {
  const clean = main.sanitizePayload({
    upserts: [
      { path: '../x.md', title: 't', units: [{ kind: 'note', text: 'a' }] },
      { path: 'a.md', title: 7, units: [{ kind: 'bogus', text: 'a' }, { kind: 'note', source: 'text', text: 'ok', page: 2 }, { kind: 'note', text: 5 }] },
    ],
    removes: ['b.md', 7],
    keep: 'nope',
  })
  assert.equal(clean.upserts.length, 1)
  assert.equal(clean.upserts[0].title, 'a.md')
  assert.deepEqual(clean.upserts[0].units, [{ kind: 'note', source: 'text', page: 2, text: 'ok' }])
  assert.deepEqual(clean.removes, ['b.md'])
  assert.equal(clean.keep, null)
  assert.equal(main.sanitizePayload(null), null)
})

test('setting off removes sidecars, state, launcher files; on writes them again', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp()
  const vault = path.join(dir, 'My Vault')
  fs.mkdirSync(vault)
  const userData = path.join(dir, 'ud')
  const dataHome = path.join(dir, 'data')
  const docs = path.join(dir, 'Documents')
  const osSearch = main.createOsSearch({ userData, documentsDir: docs, dataHome, home: dir, platform: 'linux', command: process.execPath, sourceDir: __dirname, runCommand: async () => {} })
  const on = { osSearchEnabled: true, syncExcludedFolders: 'Lokal', mcpExcludedFolders: 'KI' }
  await osSearch.apply(on, vault)
  assert.equal(store.readState(userData).enabled, true)
  await osSearch.sync({ upserts: [doc('A/x.md', 'x', 'hello'), doc('Lokal/y.md', 'y', 'hello'), doc('KI/z.md', 'z', 'hello')] }, on, vault)
  const folder = (await osSearch.status(on, vault)).folder
  assert.deepEqual(fs.readdirSync(folder).filter((n) => n.endsWith('.fnsearch')).map((n) => n.split(' (')[0]), ['x'])
  assert.ok(folder.startsWith(docs))
  const setup = await osSearch.setup()
  assert.ok(setup.files.length > 5)
  assert.match(setup.hint, /bind = SUPER CTRL, F, exec, rofi -show fanotes/u)
  assert.equal((await osSearch.status(on, vault)).integrated, true)
  assert.ok(fs.existsSync(path.join(userData, 'os-search', 'runtime', 'os-search-entry.cjs')))

  // a payload while the setting is off is ignored
  const off = { ...on, osSearchEnabled: false }
  assert.deepEqual(await osSearch.sync({ upserts: [doc('A/q.md', 'q', 'x')] }, off, vault), { changed: 0, total: 0, off: true })
  await osSearch.apply(off, vault)
  assert.equal(fs.existsSync(path.join(docs, 'FaNotes Search')), false)
  assert.equal(fs.existsSync(path.join(userData, 'os-search')), false)
  assert.equal(linux.isInstalled({ dataHome }), false)
  assert.equal(fs.existsSync(path.join(dataHome, 'dbus-1', 'services', 'ch.fanotes.SearchProvider.service')), false)
  assert.equal(fs.existsSync(path.join(dataHome, 'fanotes')), false)

  await osSearch.apply(on, vault)
  assert.equal(store.readState(userData).enabled, true)
})

test('a sidecar file opens its real note', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp()
  const sidecars = store.createSidecarStore({ dir, vaultId: VAULT, vaultName: 'V' })
  await sidecars.apply({ upserts: [doc('A/Optik.md', 'Optik', 'text')] })
  const file = path.join(dir, fs.readdirSync(dir).find((n) => n.endsWith('.fnsearch')))
  assert.deepEqual(await main.readSidecarLink(file), { vaultId: VAULT, path: 'A/Optik.md' })
  assert.deepEqual(await main.noteLinkFromArgv(['app', '--open-sidecar', file]), { vaultId: VAULT, path: 'A/Optik.md' })
  assert.equal(await main.readSidecarLink(path.join(dir, 'nothing.fnsearch')), null)
  fs.writeFileSync(path.join(dir, 'fake.fnsearch'), `FaNotes search sidecar v1\nOpen: fanotes://open/${VAULT}/../../etc/passwd.md\n`)
  assert.equal(await main.readSidecarLink(path.join(dir, 'fake.fnsearch')), null)
  fs.writeFileSync(path.join(dir, 'plain.txt'), `FaNotes search sidecar v1\nOpen: fanotes://open/${VAULT}/a.md\n`)
  assert.equal(await main.readSidecarLink(path.join(dir, 'plain.txt')), null)
  fs.symlinkSync(file, path.join(dir, 'link.fnsearch'))
  assert.equal(await main.readSidecarLink(path.join(dir, 'link.fnsearch')), null)
})

// ── Linux launcher files ────────────────────────────────────────────────────

test('Linux files: GNOME, KRunner, MIME, scripts; user level only', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp()
  const dataHome = path.join(dir, 'data')
  const calls = []
  const done = await linux.install({ command: '/opt/Fa Notes/fanotes', entry: '/home/u/.config/FaNotes/os-search/runtime/os-search-entry.cjs', userData: '/home/u/.config/FaNotes', dataHome, dataDirs: path.join(dir, 'nothing'), runCommand: async (command, args) => { calls.push([command, ...args].join(' ')) } })
  for (const relative of done.files) {
    assert.ok(!relative.includes('..') && !path.isAbsolute(relative), relative)
    assert.ok(fs.existsSync(path.join(dataHome, relative)), relative)
  }
  assert.ok(fs.readdirSync(dir).every((name) => name === 'data' || name === 'nothing'))
  const read = (relative) => fs.readFileSync(path.join(dataHome, relative), 'utf8')
  assert.equal(read('gnome-shell/search-providers/ch.fanotes.SearchProvider.ini'), '[Shell Search Provider]\nDesktopId=fanotes-search.desktop\nBusName=ch.fanotes.SearchProvider\nObjectPath=/ch/fanotes/SearchProvider\nVersion=2\n')
  assert.match(read('dbus-1/services/ch.fanotes.SearchProvider.service'), /^\[D-BUS Service\]\nName=ch\.fanotes\.SearchProvider\nExec=\/usr\/bin\/env ELECTRON_RUN_AS_NODE=1 "FANOTES_USER_DATA=\/home\/u\/\.config\/FaNotes" "FANOTES_OPEN=\/opt\/Fa Notes\/fanotes" "\/opt\/Fa Notes\/fanotes" "\/home\/u\/.*os-search-entry\.cjs" --os-search-service\n$/u)
  assert.match(read('dbus-1/services/ch.fanotes.Runner.service'), /^Name=ch\.fanotes\.Runner$/mu)
  const runner = read('krunner/dbusplugins/fanotes.desktop')
  assert.match(runner, /X-Plasma-API=DBus\nX-Plasma-DBusRunner-Service=ch\.fanotes\.Runner\nX-Plasma-DBusRunner-Path=\/runner/u)
  const mime = read('mime/packages/application-x-fanotes-search.xml')
  assert.match(mime, /<mime-type type="application\/x-fanotes-search">/u)
  assert.match(mime, /<sub-class-of type="text\/plain"\/>/u)
  assert.match(mime, /<glob pattern="\*\.fnsearch"\/>/u)
  assert.match(read('applications/fanotes-search-open.desktop'), /Exec="\/opt\/Fa Notes\/fanotes" --open-sidecar %f\n.*\nTerminal=false\nNoDisplay=true\nMimeType=application\/x-fanotes-search;/u)
  assert.ok(calls.some((call) => call.startsWith('update-mime-database ')))
  assert.ok(calls.includes('xdg-mime default fanotes-search-open.desktop application/x-fanotes-search'))
  for (const script of ['fanotes-search', 'fanotes-rofi', 'fanotes-search-menu']) {
    const file = path.join(dataHome, 'fanotes', 'os-search', script)
    assert.ok(fs.statSync(file).mode & 0o100, `${script} is executable`)
    assert.equal(spawnSync('bash', ['-n', file]).status, 0, `${script} parses`)
  }
  assert.equal(linux.isInstalled({ dataHome }), true)

  // a system fanotes.desktop is preferred as the GNOME desktop id
  const system = path.join(dir, 'usr-share')
  fs.mkdirSync(path.join(system, 'applications'), { recursive: true })
  fs.writeFileSync(path.join(system, 'applications', 'fanotes.desktop'), '[Desktop Entry]\nName=FaNotes\n')
  const second = path.join(dir, 'data2')
  const again = await linux.install({ command: '/usr/bin/fanotes', entry: '/x/entry.cjs', userData: '/x', dataHome: second, dataDirs: system, runCommand: async () => {} })
  assert.equal(again.desktopId, 'fanotes.desktop')
  assert.match(fs.readFileSync(path.join(second, 'gnome-shell/search-providers/ch.fanotes.SearchProvider.ini'), 'utf8'), /DesktopId=fanotes\.desktop/u)
  assert.ok(!fs.existsSync(path.join(second, 'applications', 'fanotes-search.desktop')))

  const removed = await linux.uninstall({ dataHome, runCommand: async () => {} })
  assert.equal(removed.removed.length, done.files.length)
  assert.deepEqual(fs.readdirSync(dataHome).filter((name) => !['applications', 'dbus-1', 'gnome-shell', 'krunner', 'mime'].includes(name)), [])
  assert.equal(fs.existsSync(path.join(dataHome, 'fanotes')), false)

  assert.throws(() => linux.buildFiles({ command: 'relative', entry: '/x', userData: '/x', scriptsDir: 's' }))
  assert.throws(() => linux.buildFiles({ command: '/a\n/b', entry: '/x', userData: '/x', scriptsDir: 's' }))
})

test('Linux scripts: rofi script mode and the dmenu menu work against a real index', { skip: process.platform === 'win32' }, async () => {
  const { userData } = await syntheticProfile()
  const dir = tmp()
  const dataHome = path.join(dir, 'data')
  const log = path.join(dir, 'opened.log')
  // A fake "FaNotes": as plain node it runs the search entry, as the app it just logs the link it was asked to open.
  const fake = path.join(dir, 'fake-fanotes')
  fs.writeFileSync(fake, `#!/bin/sh\nif [ "$ELECTRON_RUN_AS_NODE" = 1 ]; then exec "${process.execPath}" "$@"; fi\necho "$@" >> "${log}"\n`, { mode: 0o755 })
  const entry = path.join(__dirname, 'os-search-entry.cjs')
  await linux.install({ command: fake, entry, userData, dataHome, dataDirs: '', runCommand: async () => {} })
  const scripts = path.join(dataHome, 'fanotes', 'os-search')

  const terminal = spawnSync(path.join(scripts, 'fanotes-search'), ['brechung', '--tsv'], { encoding: 'utf8' })
  assert.equal(terminal.status, 0, terminal.stderr)
  assert.match(terminal.stdout, /^Optik\tPhysik\/Optik\.md\tfanotes:\/\/open\//u)

  const first = spawnSync('bash', [path.join(scripts, 'fanotes-rofi')], { encoding: 'utf8', env: { ...process.env, ROFI_RETV: '0' } })
  assert.match(first.stdout, /\0prompt\x1fFaNotes/u)
  const searched = spawnSync('bash', [path.join(scripts, 'fanotes-rofi'), 'brechung'], { encoding: 'utf8', env: { ...process.env, ROFI_RETV: '2' } })
  assert.match(searched.stdout, /Optik {2}— {2}Physik\/Optik\.md\0info\x1ffanotes:\/\/open\/[0-9a-f]{32}\/Physik\/Optik\.md\x1fmeta\x1f/u)
  const chosen = `fanotes://open/${VAULT}/Physik/Optik.md`
  const pick = spawnSync('bash', [path.join(scripts, 'fanotes-rofi')], { encoding: 'utf8', env: { ...process.env, ROFI_RETV: '1', ROFI_INFO: chosen } })
  assert.equal(pick.status, 0)
  const refused = spawnSync('bash', [path.join(scripts, 'fanotes-rofi')], { encoding: 'utf8', env: { ...process.env, ROFI_RETV: '1', ROFI_INFO: '/bin/evil' } })
  assert.equal(refused.status, 0)
  for (let waited = 0; waited < 40 && !fs.existsSync(log); waited += 1) await new Promise((resolve) => setTimeout(resolve, 50))
  assert.equal(fs.readFileSync(log, 'utf8').trim(), chosen)

  // dmenu-style: a stub "rofi" answers the query prompt, then picks the first result line
  const bin = path.join(dir, 'bin')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'rofi'), '#!/bin/sh\ncat > "$STUB_DIR/in.$$"\nif [ -n "$STUB_QUERY" ] && [ ! -f "$STUB_DIR/asked" ]; then touch "$STUB_DIR/asked"; echo "$STUB_QUERY"; else head -n 1 "$STUB_DIR"/in.$$ | tail -n 1; fi\n', { mode: 0o755 })
  fs.rmSync(log)
  const menu = spawnSync('bash', [path.join(scripts, 'fanotes-search-menu')], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_DIR: dir, STUB_QUERY: 'differential' } })
  assert.equal(menu.status, 0, menu.stderr)
  assert.equal(fs.readFileSync(log, 'utf8').trim(), `fanotes://open/${VAULT}/B%C3%BCcher/Skript.pdf`)
})

test('Linux dmenu script: a title with a backslash still resolves to its link (N1-S6)', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp()
  const dataHome = path.join(dir, 'data')
  await linux.install({ command: process.execPath, entry: path.join(__dirname, 'os-search-entry.cjs'), userData: path.join(dir, 'ud'), dataHome, dataDirs: '', runCommand: async () => {} })
  const script = fs.readFileSync(path.join(dataHome, 'fanotes', 'os-search', 'fanotes-search-menu'), 'utf8')
  const line = script.split('\n').find((entry) => entry.startsWith('uri="$('))
  assert.ok(line)
  const results = 'Pfad C:\\neu\\tag\tPhysik/A.md\tfanotes://open/' + VAULT + '/Physik/A.md\nAnderes\tB.md\tfanotes://open/' + VAULT + '/B.md'
  const run = spawnSync('sh', ['-c', `${line}\nprintf '%s' "$uri"`], { encoding: 'utf8', env: { ...process.env, results, choice: 'Pfad C:\\neu\\tag  —  Physik/A.md' } })
  assert.equal(run.stdout, `fanotes://open/${VAULT}/Physik/A.md`)
})

// ── D-Bus ───────────────────────────────────────────────────────────────────

test('D-Bus marshalling round trips', () => {
  const signature = 'sa{sv}a(sssida{sv})asub'
  const values = ['hello', [['a', { t: 's', v: 'x' }], ['b', { t: 'i', v: -5 }]], [['id', 'text', 'icon', 30, 0.5, [['subtext', { t: 's', v: 'sub' }]]]], ['x', 'ü'], 7, true]
  const buffer = dbus.marshal(signature, values)
  assert.deepEqual(dbus.unmarshal(signature, buffer), values)
  const message = dbus.encodeMessage({ type: dbus.TYPE.call, serial: 9, fields: { path: '/runner', interface: 'org.kde.krunner1', member: 'Match', destination: 'x.y' }, signature: 's', values: ['abc'] })
  const decoded = dbus.decodeMessages(Buffer.concat([message, Buffer.from([1, 2])]))
  assert.equal(decoded.messages.length, 1)
  assert.deepEqual(decoded.messages[0].values, ['abc'])
  assert.equal(decoded.messages[0].fields.member, 'Match')
  assert.equal(decoded.rest.length, 2)
  assert.equal(dbus.parseBusAddress('unix:path=/run/user/1/bus,guid=abc'), '/run/user/1/bus')
  assert.equal(dbus.parseBusAddress('unix:abstract=/tmp/x'), '\0/tmp/x')
})

const haveDbus = process.platform !== 'win32' && spawnSync('dbus-daemon', ['--version']).status === 0

/** A private session bus with one activation directory; returns { address, stop }. */
async function privateBus(serviceDir, env = {}) {
  const dir = tmp()
  const socket = path.join(dir, 'bus')
  const config = path.join(dir, 'bus.conf')
  fs.writeFileSync(config, `<busconfig><type>session</type><listen>unix:path=${socket}</listen><auth>EXTERNAL</auth><servicedir>${serviceDir}</servicedir><policy context="default"><allow send_destination="*" eavesdrop="true"/><allow eavesdrop="true"/><allow own="*"/></policy></busconfig>`)
  const child = spawn('dbus-daemon', ['--config-file', config, '--nofork'], { stdio: 'ignore', env: { ...process.env, ...env } })
  for (let waited = 0; waited < 100 && !fs.existsSync(socket); waited += 1) await new Promise((resolve) => setTimeout(resolve, 50))
  return { address: `unix:path=${socket}`, stop: () => child.kill() }
}

// Asynchronous: the in-process test server must keep running while gdbus talks to it.
const gdbus = (address, ...args) => new Promise((resolve) => {
  const child = spawn('gdbus', ['call', '--address', address, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk) => { stdout += chunk })
  child.stderr.on('data', (chunk) => { stderr += chunk })
  const timer = setTimeout(() => child.kill(), 20_000)
  child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }) })
})
const haveGdbus = process.platform !== 'win32' && spawnSync('gdbus', ['help']).status === 0

test('D-Bus: GNOME search provider and KRunner runner answer on a private session bus', { skip: !haveDbus }, async () => {
  const { userData } = await syntheticProfile()
  const bus = await privateBus(tmp())
  const opened = []
  try {
    const handlers = service.createHandlers({ searcher: service.createSearcher(userData), open: (uri) => opened.push(uri) })
    const server = await dbus.connect({ address: bus.address, handlers })
    await server.requestName(service.GNOME_NAME)
    await server.requestName(service.KDE_NAME)
    const client = await dbus.connect({ address: bus.address })

    const gnome = (member, signature, values) => client.call({ destination: service.GNOME_NAME, path: service.GNOME_PATH, interface: service.GNOME_IFACE, member, signature, values })
    const [ids] = await gnome('GetInitialResultSet', 'as', [['brechung']])
    assert.deepEqual(ids, [`fanotes://open/${VAULT}/Physik/Optik.md`])
    assert.deepEqual((await gnome('GetSubsearchResultSet', 'asas', [ids, ['brechung', 'prisma']]))[0], ids)
    assert.deepEqual((await gnome('GetInitialResultSet', 'as', [['b']]))[0], [])
    const [metas] = await gnome('GetResultMetas', 'as', [ids])
    const meta = Object.fromEntries(metas[0].map(([key, variant]) => [key, variant.v]))
    assert.equal(meta.id, ids[0])
    assert.equal(meta.name, 'Optik')
    assert.match(meta.description, /Physik\/Optik\.md — Die Brechung/u)
    await gnome('ActivateResult', 'sasu', [ids[0], ['brechung'], 0])
    await gnome('ActivateResult', 'sasu', ['/bin/rm -rf /', [], 0])
    await gnome('ActivateResult', 'sasu', [`fanotes://open/${VAULT}/../x.md`, [], 0])
    assert.deepEqual(opened, [ids[0]])

    const krunner = (member, signature, values) => client.call({ destination: service.KDE_NAME, path: service.KDE_PATH, interface: service.KDE_IFACE, member, signature, values })
    const [matches] = await krunner('Match', 's', ['differentialgleichung'])
    assert.equal(matches.length, 1)
    assert.equal(matches[0][0], `fanotes://open/${VAULT}/B%C3%BCcher/Skript.pdf`)
    assert.equal(matches[0][1], 'Skript')
    assert.equal(matches[0][3], 30)
    assert.equal(Object.fromEntries(matches[0][5]).subtext.v.startsWith('Bücher/Skript.pdf'), true)
    assert.deepEqual((await krunner('Actions', '', []))[0], [])
    await krunner('Run', 'ss', [matches[0][0], ''])
    assert.equal(opened.at(-1), matches[0][0])
    await assert.rejects(() => client.call({ destination: service.KDE_NAME, path: service.KDE_PATH, interface: service.KDE_IFACE, member: 'Nope' }), /UnknownMethod|No such method/u)

    if (haveGdbus) {
      const viaGdbus = await gdbus(bus.address, '--dest', service.GNOME_NAME, '--object-path', service.GNOME_PATH, '--method', `${service.GNOME_IFACE}.GetInitialResultSet`, "['strasse']")
      assert.equal(viaGdbus.status, 0, viaGdbus.stderr)
      assert.match(viaGdbus.stdout, /Physik\/Optik\.md/u)
      const matchViaGdbus = await gdbus(bus.address, '--dest', service.KDE_NAME, '--object-path', service.KDE_PATH, '--method', `${service.KDE_IFACE}.Match`, 'nullstellen')
      assert.equal(matchViaGdbus.status, 0, matchViaGdbus.stderr)
      assert.match(matchViaGdbus.stdout, /'Arbeit'/u)
    }
    client.close()
    server.close()
  } finally {
    bus.stop()
  }
})

test('D-Bus: the generated .service files activate the real service entry', { skip: !haveDbus || !haveGdbus }, async () => {
  const { userData } = await syntheticProfile()
  const dataHome = tmp()
  const dir = tmp()
  const log = path.join(dir, 'opened.log')
  const fake = path.join(dir, 'fake-fanotes')
  fs.writeFileSync(fake, `#!/bin/sh\nif [ "$ELECTRON_RUN_AS_NODE" = 1 ]; then exec "${process.execPath}" "$@"; fi\necho "$@" >> "${log}"\n`, { mode: 0o755 })
  const runtime = path.join(userData, 'os-search', 'runtime')
  fs.mkdirSync(runtime, { recursive: true })
  for (const name of main.RUNTIME_FILES) fs.copyFileSync(path.join(__dirname, name), path.join(runtime, name))
  await linux.install({ command: fake, entry: path.join(runtime, 'os-search-entry.cjs'), userData, dataHome, dataDirs: '', runCommand: async () => {} })
  const bus = await privateBus(path.join(dataHome, 'dbus-1', 'services'), { APPIMAGE: fake })
  try {
    // First call activates ch.fanotes.SearchProvider from its .service file (the process then also owns the runner name).
    const first = await gdbus(bus.address, '--dest', 'ch.fanotes.SearchProvider', '--object-path', '/ch/fanotes/SearchProvider', '--method', 'org.gnome.Shell.SearchProvider2.GetInitialResultSet', "['brechung']")
    assert.equal(first.status, 0, first.stderr)
    assert.match(first.stdout, /Physik\/Optik\.md/u)
    const runner = await gdbus(bus.address, '--dest', 'ch.fanotes.Runner', '--object-path', '/runner', '--method', 'org.kde.krunner1.Match', 'differentialgleichung')
    assert.equal(runner.status, 0, runner.stderr)
    assert.match(runner.stdout, /Skript/u)
    const run = await gdbus(bus.address, '--dest', 'ch.fanotes.Runner', '--object-path', '/runner', '--method', 'org.kde.krunner1.Run', `fanotes://open/${VAULT}/Physik/Optik.md`, '')
    assert.equal(run.status, 0, run.stderr)
    for (let waited = 0; waited < 60 && !fs.existsSync(log); waited += 1) await new Promise((resolve) => setTimeout(resolve, 50))
    assert.equal(fs.readFileSync(log, 'utf8').trim(), `fanotes://open/${VAULT}/Physik/Optik.md`)
  } finally {
    bus.stop()
  }
})

// ── Windows ─────────────────────────────────────────────────────────────────

test('Windows: registry entries use the plain-text PersistentHandler and open with FaNotes', () => {
  const entries = windows.registryEntries('C:\\Users\\a\\AppData\\Local\\Programs\\FaNotes\\FaNotes.exe')
  const find = (key, name) => entries.find((entry) => entry.key === `HKCU\\Software\\Classes\\${key}` && entry.name === name)?.value
  assert.equal(find('.fnsearch', ''), 'FaNotes.SearchIndex')
  assert.equal(find('.fnsearch', 'Content Type'), 'text/plain')
  assert.equal(find('.fnsearch', 'PerceivedType'), 'text')
  assert.equal(find('.fnsearch\\PersistentHandler', ''), '{5e941d80-bf96-11cd-b579-08002b30bfeb}')
  assert.equal(find('FaNotes.SearchIndex\\shell\\open\\command', ''), '"C:\\Users\\a\\AppData\\Local\\Programs\\FaNotes\\FaNotes.exe" --open-sidecar "%1"')
  assert.throws(() => windows.registryEntries('C:\\a" & calc & "b.exe'))
  assert.deepEqual(windows.addCommands('C:\\F.exe')[3], ['add', 'HKCU\\Software\\Classes\\.fnsearch\\PersistentHandler', '/ve', '/t', 'REG_SZ', '/d', '{5e941d80-bf96-11cd-b579-08002b30bfeb}', '/f'])
  assert.deepEqual(windows.deleteCommands(), [['delete', 'HKCU\\Software\\Classes\\.fnsearch', '/f'], ['delete', 'HKCU\\Software\\Classes\\FaNotes.SearchIndex', '/f']])
})

test('Windows: the NSIS installer writes and removes the same entries', () => {
  const nsh = fs.readFileSync(path.join(__dirname, '..', 'build', 'installer.nsh'), 'utf8')
  const installMacro = /!macro customInstall([\s\S]*?)!macroend/u.exec(nsh)[1]
  const uninstallMacro = /!macro customUnInstall([\s\S]*?)!macroend/u.exec(nsh)[1]
  const exe = '$INSTDIR\\${APP_EXECUTABLE_FILENAME}'
  for (const entry of windows.registryEntries('EXE')) {
    const key = entry.key.replace(/^HKCU\\/u, '')
    const value = entry.value.replace('EXE', exe)
    const quoted = value.includes('"') ? `'${value}'` : `"${value}"`
    assert.ok(installMacro.includes(`WriteRegStr HKCU "${key}" "${entry.name}" ${quoted}`), `installer.nsh is missing ${key} ${entry.name}`)
  }
  assert.match(installMacro, /SHChangeNotify/u)
  for (const key of windows.ownedKeys()) assert.ok(uninstallMacro.includes(`DeleteRegKey HKCU "${key.replace(/^HKCU\\/u, '')}"`), key)
  assert.match(uninstallMacro, /RMDir \/r "\$DOCUMENTS\\FaNotes Search"/u)
  // N1-WI2: the relocated sidecar places go too, by exact folder name only
  assert.match(uninstallMacro, /RMDir \/r "\$PROFILE\\FaNotes Search"/u)
  assert.match(uninstallMacro, /RMDir \/r "\$APPDATA\\FaNotes\\os-search"/u)
  const removed = uninstallMacro.split('\n').filter((line) => /^(RMDir|Delete)\b/u.test(line.trim())).map((line) => line.trim())
  assert.deepEqual(removed, ['RMDir /r "$DOCUMENTS\\FaNotes Search"', 'RMDir /r "$PROFILE\\FaNotes Search"', 'RMDir /r "$APPDATA\\FaNotes\\os-search"'])
  // the per-user installer needs no elevation for any of it
  assert.ok(!/HKLM|HKCR/u.test(installMacro + uninstallMacro))
  // the NSIS file association is the only .fnsearch registration; electron-builder must not also claim it
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'))
  assert.equal(pkg.build.nsis.perMachine, false)
})

test('Windows: register, check and unregister through reg.exe commands', async () => {
  const calls = []
  const registry = new Map()
  const run = async (args) => {
    calls.push(args)
    if (args[0] === 'add') { registry.set(`${args[1]}|${args[2] === '/ve' ? '' : args[3]}`, args.at(-2)); return { ok: true, stdout: '' } }
    if (args[0] === 'delete') { for (const key of [...registry.keys()]) if (key.startsWith(args[1])) registry.delete(key); return { ok: true, stdout: '' } }
    const value = registry.get(`${args[1]}|`)
    return value === undefined ? { ok: false, stdout: '' } : { ok: true, stdout: `    (Default)    REG_SZ    ${value}\r\n` }
  }
  let notified = 0
  const notify = async () => { notified += 1 }
  assert.equal(await windows.isRegistered('C:\\F.exe', { run }), false)
  assert.equal(await windows.register('C:\\F.exe', { run, notify }), true)
  assert.equal(await windows.isRegistered('C:\\F.exe', { run }), true)
  assert.equal(await windows.isRegistered('C:\\Other.exe', { run }), false)
  await windows.unregister({ run, notify })
  assert.equal(await windows.isRegistered('C:\\F.exe', { run }), false)
  assert.equal(notified, 2)
  assert.equal(await windows.register('C:\\F.exe', { run: async () => ({ ok: false, stdout: '' }), notify }), false)
})

test('Windows: default index scope', () => {
  const env = { USERPROFILE: 'C:\\Users\\Anna' }
  assert.equal(windows.isUnderDefaultIndex('C:\\Users\\Anna\\Documents\\FaNotes Search', env), true)
  assert.equal(windows.isUnderDefaultIndex('C:\\Users\\Anna\\AppData\\Roaming\\FaNotes', env), false)
  assert.equal(windows.isUnderDefaultIndex('D:\\Vault', env), false)
  assert.equal(windows.isUnderDefaultIndex('D:\\OneDrive\\Documents', { ...env, OneDrive: 'D:\\OneDrive' }), true)
})

// ── night findings: batch cap, empty notes, long names, line separators, folding, MIME default ──

test('payload cap: documents past the cap are deferred, never sent empty (their sidecars would be deleted)', () => {
  const big = 'x'.repeat(400_000)
  const heavy = (name) => ({ path: name, title: name, units: Array.from({ length: 12 }, () => ({ kind: 'note', source: 'text', text: big })) })
  const clean = main.sanitizePayload({ upserts: [heavy('a.md'), heavy('b.md'), { path: 'c.md', title: 'c', units: [{ kind: 'note', source: 'text', text: 'small' }] }] })
  assert.deepEqual(clean.upserts.map((entry) => entry.path), ['a.md', 'c.md'])
  assert.ok(clean.upserts.every((entry) => entry.units.length > 0), 'no document is sent without text')
  assert.deepEqual(clean.deferred, ['b.md'])
})

test('payload cap: a lone document past the cap is written truncated and not deferred (deferring it would repeat forever)', () => {
  const big = 'x'.repeat(400_000)
  const clean = main.sanitizePayload({ upserts: [{ path: 'huge.md', title: 'huge', units: Array.from({ length: 30 }, () => ({ kind: 'note', source: 'text', text: big })) }] })
  assert.equal(clean.upserts.length, 1)
  assert.ok(clean.upserts[0].units.length > 0 && clean.upserts[0].units.length < 30)
  assert.deepEqual(clean.deferred, [])
})

test('payload cap: the deferred documents keep their sidecars through a sync', async () => {
  const userData = tmp()
  const documentsDir = tmp()
  const vault = path.join(tmp(), 'Vault')
  fs.mkdirSync(vault)
  const osSearch = main.createOsSearch({ userData, documentsDir, home: tmp(), platform: 'linux', command: '/bin/true', runCommand: async () => undefined })
  const settings = { osSearchEnabled: true }
  const big = 'y'.repeat(400_000)
  const heavy = (name) => ({ path: name, title: name, units: Array.from({ length: 12 }, () => ({ kind: 'note', source: 'text', text: big })) })
  await osSearch.sync({ upserts: [doc('b.md', 'b', 'keep me')] }, settings, vault)
  const result = await osSearch.sync({ upserts: [heavy('a.md'), heavy('b.md')] }, settings, vault)
  assert.deepEqual(result.deferred, ['b.md'])
  const folder = fs.readdirSync(path.join(documentsDir, 'FaNotes Search'))[0]
  const files = fs.readdirSync(path.join(documentsDir, 'FaNotes Search', folder)).filter((name) => name.endsWith('.fnsearch'))
  assert.equal(files.length, 2)
  assert.match(fs.readFileSync(path.join(documentsDir, 'FaNotes Search', folder, files.find((name) => name.startsWith('b '))), 'utf8'), /keep me/u)
})

test('sidecar names: long CJK titles stay under the 255 byte file name limit, in every form', async () => {
  const title = '数学'.repeat(60)
  const name = core.sidecarFileName(title, 'Mathe/lang.md')
  assert.ok(Buffer.byteLength(name) <= 200, `${Buffer.byteLength(name)} bytes`)
  assert.match(name, /\([0-9a-f]{8}\)\.fnsearch$/u)
  assert.ok(!name.includes('\ufffd'))
  const dir = path.join(tmp(), 'Vault (a1a1a1a1)')
  const sidecars = store.createSidecarStore({ dir, vaultId: VAULT, vaultName: 'Vault' })
  const result = await sidecars.apply({ upserts: [doc('a.md', title, 'Inhalt'), doc('b.md', 'B', 'zweite Notiz')] })
  assert.equal(result.changed, 2)
  assert.equal(fs.readdirSync(dir).filter((entry) => entry.endsWith('.fnsearch')).length, 2)
})

test('sidecars: one document that cannot be written never stops the batch or deletes other sidecars', async () => {
  const dir = path.join(tmp(), 'Vault (a1a1a1a1)')
  const sidecars = store.createSidecarStore({ dir, vaultId: VAULT, vaultName: 'Vault' })
  await sidecars.apply({ upserts: [doc('keep.md', 'Keep', 'bleibt')] })
  // A directory squats on the file name of 'bad.md': writing its sidecar fails.
  const badName = core.sidecarFileName('Bad', 'bad.md')
  fs.mkdirSync(path.join(dir, badName))
  const result = await sidecars.apply({ upserts: [doc('bad.md', 'Bad', 'x'), doc('good.md', 'Good', 'neu')], keep: ['keep.md', 'bad.md', 'good.md'] })
  assert.deepEqual(result.failed, ['bad.md'])
  const names = fs.readdirSync(dir).filter((entry) => entry.endsWith('.fnsearch') && fs.statSync(path.join(dir, entry)).isFile())
  assert.equal(names.length, 2)
  assert.ok(names.some((entry) => entry.startsWith('Keep')) && names.some((entry) => entry.startsWith('Good')))
})

test('sidecar header: U+2028/U+2029/NEL in a title cannot break the header lines', () => {
  const text = core.renderSidecar({ title: 'Mathe\u2028Analysis\u2029Teil\u0085Eins', notePath: 'a\u2028b.md', vaultId: VAULT, vaultName: 'V\u2028ault', units: [{ kind: 'note', source: 'text', text: 'Inhalt' }] })
  const headerLines = text.split(/[\r\n\u0085\u2028\u2029]/u).slice(0, 6)
  assert.equal(headerLines[1], 'Title: Mathe Analysis Teil Eins')
  assert.equal(headerLines[2], 'Path: a b.md')
  assert.equal(headerLines[3], 'Vault: V ault')
  assert.equal(core.parseSidecarHeader(text).title, 'Mathe Analysis Teil Eins')
})

test('folding matches the in-app search: Mueller finds Müller and the snippet still points at the hit', () => {
  assert.equal(core.fold('Müller'), core.fold('Mueller'))
  assert.equal(core.fold('Straße Köln Öl'), core.fold('Strasse Koeln Oel'))
  const entry = core.prepareEntry(core.renderSidecar({ title: 'Brief', notePath: 'b.md', vaultId: VAULT, vaultName: 'V', units: [{ kind: 'note', source: 'text', text: 'Herr Müller schreibt aus München über Bücher' }] }), 1)
  const hits = core.searchEntries([entry], 'Mueller')
  assert.equal(hits.length, 1)
  assert.match(hits[0].snippet, /Müller/u)
  assert.equal(core.searchEntries([entry], 'Muenchen').length, 1)
  assert.equal(core.searchEntries([entry], 'Büchern').length, 0)
})

test('Linux uninstall resets the xdg-mime default it set and leaves other defaults alone', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp()
  const dataHome = path.join(dir, 'data')
  const configHome = path.join(dir, 'config')
  await linux.install({ command: '/opt/fanotes', entry: '/x/os-search-entry.cjs', userData: '/x', dataHome, dataDirs: path.join(dir, 'none'), runCommand: async () => undefined })
  fs.mkdirSync(configHome, { recursive: true })
  const list = path.join(configHome, 'mimeapps.list')
  fs.writeFileSync(list, '[Default Applications]\ntext/html=firefox.desktop;\napplication/x-fanotes-search=fanotes-search-open.desktop;\n\n[Added Associations]\napplication/x-fanotes-search=fanotes-search-open.desktop;\n')
  await linux.uninstall({ dataHome, configHome, runCommand: async () => undefined })
  const after = fs.readFileSync(list, 'utf8')
  assert.ok(after.includes('text/html=firefox.desktop;'))
  assert.ok(!/\[Default Applications\][^[]*fanotes-search/u.test(after), after)
  assert.ok(after.includes('[Added Associations]'))
})

// ── cloud-synced folders (N1-S1) ─────────────────────────────────────────────

const cloudFolders = require('./cloud-folders.cjs')
const noFs = { exists: () => false, readdir: () => [], realpath: (p) => p }

test('cloud folders: Windows OneDrive (names, env roots, registry roots), Dropbox, Nextcloud, Google Drive, iCloud', () => {
  const win = { platform: 'win32', ...noFs }
  assert.equal(cloudFolders.detectCloudFolder('C:\\Users\\Anna\\OneDrive\\Documents', { ...win, env: {} }), 'OneDrive')
  assert.equal(cloudFolders.detectCloudFolder('C:\\Users\\Anna\\OneDrive - Contoso AG\\Dokumente', { ...win, env: {} }), 'OneDrive')
  // Known Folder Move into a root with a custom name: found through the OneDrive* variables and the registry roots.
  assert.equal(cloudFolders.detectCloudFolder('D:\\Cloud\\Docs', { ...win, env: { OneDriveCommercial: 'd:\\cloud' } }), 'OneDrive')
  assert.equal(cloudFolders.detectCloudFolder('E:\\Firma\\Dokumente', { ...win, env: {}, syncRoots: ['E:\\Firma'] }), 'Cloud')
  assert.equal(cloudFolders.detectCloudFolder('C:\\Users\\Anna\\Documents', { ...win, env: { OneDrive: 'C:\\Users\\Anna\\OneDrive' } }), '')
  assert.equal(cloudFolders.detectCloudFolder('C:\\Users\\Anna\\Dropbox (Personal)\\Docs', { ...win, env: {} }), 'Dropbox')
  const posix = { platform: 'linux', ...noFs, env: {} }
  assert.equal(cloudFolders.detectCloudFolder('/home/a/Nextcloud/Documents', posix), 'Nextcloud')
  assert.equal(cloudFolders.detectCloudFolder('/home/a/Google Drive/Docs', posix), 'Google Drive')
  assert.equal(cloudFolders.detectCloudFolder('/Users/a/Library/Mobile Documents/com~apple~CloudDocs/Docs', posix), 'iCloud')
  assert.equal(cloudFolders.detectCloudFolder('/Users/a/Library/CloudStorage/GoogleDrive-a@b.c/My Drive', posix), 'iCloud')
  assert.equal(cloudFolders.detectCloudFolder('/run/user/1000/gvfs/google-drive:host=x/Docs', posix), 'Cloud')
  assert.equal(cloudFolders.detectCloudFolder('/home/a/Documents', posix), '')
})

test('cloud folders: client markers in a parent folder and symlinks into a synced folder', () => {
  const dir = tmp()
  const sync = path.join(dir, 'work', 'shared')
  fs.mkdirSync(path.join(sync, 'Docs'), { recursive: true })
  const env = { env: {} }
  assert.equal(cloudFolders.detectCloudFolder(path.join(sync, 'Docs', 'FaNotes Search'), env), '')
  fs.writeFileSync(path.join(sync, '.dropbox'), '')
  assert.equal(cloudFolders.detectCloudFolder(path.join(sync, 'Docs', 'FaNotes Search'), env), 'Dropbox')
  fs.rmSync(path.join(sync, '.dropbox'))
  fs.writeFileSync(path.join(sync, '.sync_5f3a9c1d2e4b.db'), '')
  assert.equal(cloudFolders.detectCloudFolder(path.join(sync, 'Docs'), env), 'Nextcloud')
  fs.rmSync(path.join(sync, '.sync_5f3a9c1d2e4b.db'))
  fs.mkdirSync(path.join(dir, 'st'))
  fs.mkdirSync(path.join(dir, 'st', '.stfolder'))
  assert.equal(cloudFolders.detectCloudFolder(path.join(dir, 'st', 'x'), env), 'Syncthing')
  // ~/Documents is a symlink into a Dropbox folder.
  fs.mkdirSync(path.join(dir, 'Dropbox', 'Documents'), { recursive: true })
  fs.symlinkSync(path.join(dir, 'Dropbox', 'Documents'), path.join(dir, 'Documents'))
  assert.equal(cloudFolders.detectCloudFolder(path.join(dir, 'Documents'), env), 'Dropbox')
})

test('system search: Documents in a cloud folder moves the sidecars to a local folder and removes the old ones', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp()
  const vault = path.join(dir, 'My Vault')
  fs.mkdirSync(vault)
  const userData = path.join(dir, 'ud')
  const home = path.join(dir, 'home')
  const docs = path.join(home, 'Dropbox', 'Documents')
  fs.mkdirSync(docs, { recursive: true })
  const make = (documentsDir) => main.createOsSearch({ userData, documentsDir, dataHome: path.join(dir, 'data'), home, platform: 'linux', command: process.execPath, sourceDir: __dirname, runCommand: async () => {}, cloud: { env: {} } })
  const on = { osSearchEnabled: true }
  // An earlier version wrote into the cloud folder.
  const previous = store.createSidecarStore({ dir: store.vaultFolder(docs, 'My Vault', require('./vault-exclusions.cjs').vaultKey(vault)), vaultId: require('./vault-exclusions.cjs').vaultKey(vault), vaultName: 'My Vault' })
  await previous.apply({ upserts: [doc('A/x.md', 'x', 'secret text')] })
  assert.ok(fs.existsSync(path.join(docs, 'FaNotes Search')))
  const osSearch = make(docs)
  await osSearch.apply(on, vault)
  assert.equal(fs.existsSync(path.join(docs, 'FaNotes Search')), false, 'the plain-text files left the synced folder')
  const status = await osSearch.status(on, vault)
  assert.equal(status.warning, 'cloud-moved')
  assert.equal(status.cloud, 'Dropbox')
  assert.ok(status.folder.startsWith(path.join(home, 'FaNotes Search')))
  await osSearch.sync({ upserts: [doc('A/y.md', 'y', 'hello')] }, on, vault)
  assert.equal(fs.readdirSync(status.folder).filter((n) => n.endsWith('.fnsearch')).length, 1)
  assert.equal(fs.existsSync(path.join(docs, 'FaNotes Search')), false)
  // Without a Dropbox the default stays in Documents.
  const plain = path.join(dir, 'plain', 'Documents')
  fs.mkdirSync(plain, { recursive: true })
  const normal = main.createOsSearch({ userData: path.join(dir, 'ud2'), documentsDir: plain, dataHome: path.join(dir, 'data'), home, platform: 'linux', command: process.execPath, sourceDir: __dirname, runCommand: async () => {}, cloud: { env: {} } })
  await normal.apply(on, vault)
  const normalStatus = await normal.status(on, vault)
  assert.equal(normalStatus.warning, '')
  assert.ok(normalStatus.folder.startsWith(plain))
})

test('system search: stays off with a notice when every local place is synced too', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp()
  const vault = path.join(dir, 'Dropbox', 'My Vault')
  fs.mkdirSync(vault, { recursive: true })
  const home = path.join(dir, 'Dropbox')
  const osSearch = main.createOsSearch({ userData: path.join(dir, 'Dropbox', 'ud'), documentsDir: path.join(home, 'Documents'), home, platform: 'linux', command: process.execPath, runCommand: async () => {}, cloud: { env: {} } })
  const on = { osSearchEnabled: true }
  await osSearch.apply(on, vault)
  const status = await osSearch.status(on, vault)
  assert.equal(status.warning, 'cloud-off')
  assert.equal(status.folder, '')
  assert.deepEqual(await osSearch.sync({ upserts: [doc('A/x.md', 'x', 'hello')] }, on, vault), { changed: 0, total: 0, off: true })
  assert.equal(fs.existsSync(path.join(home, 'FaNotes Search')), false)
  assert.equal(fs.existsSync(path.join(home, 'Documents', 'FaNotes Search')), false)
})

test('system search: a reload reads only the sidecars that changed (a sync must not make every launcher search rescan the folder)', () => {
  const dir = tmp()
  const file = (name, text) => {
    const target = path.join(dir, name + core.SIDECAR_EXTENSION)
    fs.writeFileSync(target, core.renderSidecar({ title: name, notePath: `A/${name}.md`, vaultId: VAULT, vaultName: 'V', units: [{ kind: 'note', source: 'text', text }] }))
    return target
  }
  const first = file('one', 'alpha beta')
  file('two', 'gamma delta')
  assert.equal(cli.loadFolder(dir).length, 2)
  const reads = []
  const readFileSync = fs.readFileSync
  fs.readFileSync = (target, ...rest) => { reads.push(String(target)); return readFileSync.call(fs, target, ...rest) }
  try {
    assert.equal(cli.loadFolder(dir).length, 2)
    assert.deepEqual(reads, [], 'nothing changed: no file is read again')
    file('three', 'epsilon')
    fs.writeFileSync(first, `${fs.readFileSync(first, 'utf8')}more text\n`)
    reads.length = 0
    const entries = cli.loadFolder(dir)
    assert.equal(entries.length, 3)
    assert.ok(entries.find((entry) => entry.body.includes('more text')), 'the changed file is read again')
    assert.equal(reads.filter((name) => name.endsWith('.fnsearch')).length, 2, 'only the new and the changed file are read')
  } finally {
    fs.readFileSync = readFileSync
  }
  fs.rmSync(path.join(dir, fs.readdirSync(dir).find((name) => name.startsWith('two'))))
  assert.equal(cli.loadFolder(dir).length, 2)
  fs.rmSync(dir, { recursive: true, force: true })
})

// ── N1-WI1: only real 8.3 aliases are rejected ───────────────────────────────

test('Windows: notes with ~<digit> in the name are valid; real 8.3 short-name aliases stay blocked (N1-WI1)', () => {
  for (const ok of ['Plan~2 final.md', 'Ideas ~1 draft.md', 'a~1b.md', 'Mathe~3 Notizen.md', 'Longername~1.md']) {
    assert.equal(core.validNotePath(ok, true), true, ok)
  }
  for (const bad of ['PROGRA~1.md', 'NOTES~2.MD', 'Sub/MATHE~1/Note.md', 'ABC~12.md', 'A~1.md', 'DOCUME~1/x.md', 'Sub~2/Note.md', 'x~1.y.md']) {
    assert.equal(core.validNotePath(bad, true), false, bad)
  }
  // non-Windows never blocks them
  assert.equal(core.validNotePath('PROGRA~1.md', false), true)
})

// ── N1-WI3: the vault id on Windows ──────────────────────────────────────────

test('Windows: the vault id ignores path case; the old id still resolves links and exclusions (N1-WI3)', () => {
  const ex = require('./vault-exclusions.cjs')
  const upper = 'C:\\Users\\Anna\\Notes'
  const lower = 'c:\\users\\anna\\notes'
  assert.equal(ex.vaultKey(upper, 'win32'), ex.vaultKey(lower, 'win32'))
  assert.notEqual(ex.vaultKey(upper, 'linux'), ex.vaultKey(lower, 'linux'))
  assert.ok(ex.vaultKeys(upper, 'win32').length === 2)
  // a list stored under the old (unfolded) id is found for either casing and moves to the new id on the next write
  const legacy = ex.vaultKeys(upper, 'win32')[1]
  const map = { [legacy]: { syncExcludedFolders: 'Private' } }
  assert.equal(ex.applyFor(map, lower, {}, 'win32').syncExcludedFolders, '')
  assert.equal(ex.applyFor(map, upper, {}, 'win32').syncExcludedFolders, 'Private')
  const next = ex.recordFor(map, upper, { syncExcludedFolders: 'Private' }, 'win32')
  assert.deepEqual(Object.keys(next), [ex.vaultKey(upper, 'win32')])
})

// ── N1-ES2: open links for notes in linked folders ───────────────────────────

test('open links resolve notes in a linked folder and keep the escape guard (N1-ES2)', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp()
  const vault = path.join(dir, 'vault')
  const linked = path.join(dir, 'outside')
  fs.mkdirSync(vault, { recursive: true })
  fs.mkdirSync(path.join(linked, 'sub'), { recursive: true })
  fs.writeFileSync(path.join(linked, 'sub', 'a.md'), 'x')
  fs.writeFileSync(path.join(dir, 'secret.md'), 'x')
  fs.symlinkSync(path.join(dir, 'secret.md'), path.join(linked, 'evil.md'))
  const folderLocations = require('./folder-locations.cjs')
  const map = { Linked: [linked] }
  const locate = (root, logical) => folderLocations.resolveLocated({ vault: root, logical, map, expected: 'file' }).catch(() => null)
  assert.equal(await core.resolveInsideVault(vault, 'Linked/sub/a.md', fsp), null, 'without locations the note is not inside the vault')
  assert.equal(await core.resolveInsideVault(vault, 'Linked/sub/a.md', fsp, (logical) => locate(vault, logical)), fs.realpathSync(path.join(linked, 'sub', 'a.md')))
  assert.equal(await core.resolveInsideVault(vault, 'Linked/evil.md', fsp, (logical) => locate(vault, logical)), null)
  assert.equal(await core.resolveInsideVault(vault, 'Linked/nope.md', fsp, (logical) => locate(vault, logical)), null)
})

test('system search: when the place changes back, the folder at the relocated place is removed (N1-WI2)', { skip: process.platform === 'win32' }, async () => {
  const dir = tmp()
  const vault = path.join(dir, 'My Vault')
  fs.mkdirSync(vault)
  const userData = path.join(dir, 'ud')
  const home = path.join(dir, 'home')
  const cloudDocs = path.join(home, 'Dropbox', 'Documents')
  const localDocs = path.join(home, 'Documents')
  fs.mkdirSync(cloudDocs, { recursive: true })
  fs.mkdirSync(localDocs, { recursive: true })
  const unrelated = path.join(home, 'FaNotes Search', 'Other (12345678)')
  const on = { osSearchEnabled: true }
  const make = (documentsDir) => main.createOsSearch({ userData, documentsDir, dataHome: path.join(dir, 'data'), home, platform: 'linux', command: process.execPath, sourceDir: __dirname, runCommand: async () => {}, cloud: { env: {} } })
  const first = make(cloudDocs)
  await first.apply(on, vault)
  await first.sync({ upserts: [doc('A/x.md', 'x', 'secret text')] }, on, vault)
  const relocated = (await first.status(on, vault)).folder
  assert.ok(relocated.startsWith(path.join(home, 'FaNotes Search')) && fs.readdirSync(relocated).length > 0)
  fs.mkdirSync(unrelated, { recursive: true })
  fs.writeFileSync(path.join(unrelated, 'keep.txt'), 'not ours')
  // Dropbox goes away: Documents is local again, the relocated copy is removed, nothing else.
  const second = make(localDocs)
  await second.apply(on, vault)
  assert.equal(fs.existsSync(relocated), false)
  assert.equal(fs.readFileSync(path.join(unrelated, 'keep.txt'), 'utf8'), 'not ours')
  assert.ok((await second.status(on, vault)).folder.startsWith(localDocs))
})

'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { EVENTS, createAuditHost, memoryFigures } = require('./host.cjs')
const { journalFolder } = require('./journal.cjs')
const { createPseudonyms, loadKey } = require('./pseudonyms.cjs')

const KEY = `sk-${'proj-Ab3De6Gh9Jk2Mn5Pq8'}`
const NOTE = 'Ordner von Lena/Geheimplan Zürich.fanote'
const BAD = ['Lena', 'Geheimplan', 'Zürich', 'Ordner von', 'Frage', 'Antwort', 'lena', KEY, 'Sommer2026', 'OwnerKey77', 'share/']

const setup = (context, settings = {}, options = {}) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-audit-'))
  context.after(() => fs.rmSync(profile, { recursive: true, force: true }))
  let end
  const host = createAuditHost({ userData: () => profile, appRoots: [__dirname], version: '1.0.0', getSettings: () => settings, gauges: () => memoryFigures([{ type: 'Browser', memory: { workingSetSize: 204800 } }]), onExit: (quit) => { end = quit }, ...options })
  const read = () => {
    end()
    const folder = journalFolder(profile)
    const names = fs.existsSync(folder) ? fs.readdirSync(folder) : []
    const text = (part) => names.filter((name) => name.startsWith('metrics') === part).map((name) => fs.readFileSync(path.join(folder, name), 'utf8')).join('')
    for (const bad of BAD) assert.ok(!`${text(false)}${text(true)}`.includes(bad), `${bad} in ${text(false)}`)
    return { lines: text(false).split('\n').filter(Boolean).map((line) => JSON.parse(line)), figures: text(true).split('\n').filter(Boolean).map((line) => JSON.parse(line)) }
  }
  const ipc = (name, args, result) => host.ipcDone(`fanotes:${name}`, args, performance.now() - 5, result)
  const fail = (name, args, error, ms = 5) => host.ipcDone(`fanotes:${name}`, args, performance.now() - ms, undefined, error, true)
  return { profile, host, read, ipc, fail, note: (value) => createPseudonyms(loadKey(profile)).note(value) }
}

test('saves, opened notes and changes in the vault: who, how long, how big, never what', (context) => {
  const { host, ipc, read, note } = setup(context)
  host.open()
  ipc('write-file', [NOTE, 'Geheimplan '.repeat(100)], null)
  ipc('save-drawing', [{ noteRelativePath: NOTE, strokes: [{ text: 'Geheimplan' }] }], {})
  ipc('rename-entry', [NOTE, 'Lena.fanote'], 'Ordner von Lena/Lena.fanote')
  ipc('create-note', ['Ordner von Lena'], { relativePath: NOTE })
  ipc('import-pdf-note', [''], null)
  ipc('convert-famd-notes', [], { converted: 3, skipped: 1, failed: 0, names: ['Geheimplan'] })
  ipc('merge-note-text-fields', [NOTE, { upserts: [], deletes: [] }], {})
  ipc('ai-ask', [{ connection: { provider: 'openai', apiKey: KEY }, question: 'Frage von Lena', text: 'Geheimplan' }], { text: 'Antwort' })
  ipc('search', ['Geheimplan'], [])
  ipc('audit-journal', ['status'], {})
  host.settingsChanged({ theme: 'dark', lastOpenNotePath: '', openAiApiKey: '', syncDeviceName: 'a', gone: 1 }, { theme: 'light', lastOpenNotePath: NOTE, openAiApiKey: KEY, syncDeviceName: 'Lenas Laptop', gone: 'Geheimplan' })
  const { lines, figures } = read()
  const of = (area, event) => lines.find((line) => line.a === area && line.e === event)
  assert.equal(of('save', 'text').n, note(NOTE))
  assert.equal(of('save', 'text').b, 1100)
  assert.ok(of('save', 'text').ms >= 5)
  assert.equal(of('save', 'ink').n, note(NOTE))
  assert.equal(of('vault', 'renamed').d.to, note('Ordner von Lena/Lena.fanote'))
  assert.equal(of('vault', 'note-created').n, note(NOTE))
  assert.ok(!of('import', 'pdf'), 'a dialog that was closed is no import')
  assert.ok(!of('save', 'text-boxes'), 'a merge without changes only reads')
  assert.deepEqual(of('convert', 'run').d, { converted: 3, skipped: 1, failed: 0 })
  assert.deepEqual(of('ai', 'ask').d, { provider: 'openai' })
  assert.equal(of('open', 'note').n, note(NOTE))
  assert.deepEqual(lines.filter((line) => line.a === 'settings').map((line) => line.d), [{ key: 'theme', value: 'light' }, { key: 'openAiApiKey' }, { key: 'syncDeviceName' }, { unclassified: true }])
  assert.ok(figures[0].m['ipc.search'] && figures[0].m['ipc.write-file'] && !figures[0].m['ipc.audit-journal'])
  assert.deepEqual(figures[0].g, { 'memory.main': 200, 'memory.window': 0, 'memory.gpu': 0, 'memory.helpers': 0 })
})

test('failures: code and place, not the message; a missing file is an answer, not a fault', (context) => {
  const { host, ipc, fail, read, note } = setup(context, { openCodePassword: 'Sommer2026' })
  host.open()
  fail('write-file', [NOTE, 'x'], Object.assign(new Error(`ENOSPC: no space left on device, write '/home/lena/${NOTE}'`), { code: 'ENOSPC', syscall: 'write' }))
  fail('read-file', [NOTE], Object.assign(new Error('x'), { code: 'ENOENT' }))
  fail('rename-entry', [NOTE, 'Lena'], new Error('Der Name Geheimplan ist vergeben.'))
  fail('get-tree', [], new Error(`Sommer2026 ${KEY}`))
  host.ipcDone('fanotes:read-page-text', [NOTE], performance.now() - 900, {})
  host.ipcDone('fanotes:import-files', [], performance.now() - 90_000, null)
  host.ipcDone('fanotes:render-pdf-page', [NOTE], performance.now() - 900, {})
  ipc('read-file', [NOTE], 'x')
  const { lines } = read()
  const [first, disk, rename, tree, slow] = lines
  assert.deepEqual([first.l, first.a, first.e, first.c, first.n, first.d.syscall, first.d.call], ['warn', 'save', 'failed', 'ENOSPC', note(NOTE), 'write', 'write-file'])
  assert.deepEqual([disk.l, disk.a, disk.e, disk.c], ['error', 'disk', 'write-failed', 'ENOSPC'])
  assert.match(rename.d.at[0], /^host\.test\.cjs:\d+/u)
  assert.equal(tree.a, 'ipc')
  assert.deepEqual([slow.a, slow.e, slow.d.call, slow.n], ['ipc', 'slow', 'read-page-text', note(NOTE)])
  assert.deepEqual(lines.slice(5).map((line) => `${line.a}.${line.e}`), ['import.files', 'app.quit'], 'what waits for a person is not slow')
})

test('a text of the window is cleaned before it is cut: no part of a secret on the edge', (context) => {
  const secret = 'geheimWort7788xyzABCD'
  const { host, read } = setup(context, { openAiApiKey: secret })
  host.open()
  // Around every length at which something is cut: 300 in the journal, 400 before.
  for (const edge of [290, 300, 390, 400]) for (let before = edge - 8; before < edge + 4; before += 3) {
    const text = `${'wort '.repeat(100).slice(0, before - 1)} ${secret} Ende`
    host.fromWindow({ k: 'error', shown: true, class: 'Error', hash: '0123456789ab', msg: text })
    host.fromWindow({ k: 'sync', level: 'warn', msg: text, values: { c1: text } })
  }
  host.fromWindow({ k: 'sync', level: 'warn', msg: 'x'.repeat(5_000_000) })
  assert.equal(JSON.stringify(read().lines).includes(secret.slice(0, 4)), false)
})

test('what the window sends is checked field by field', (context) => {
  const { host, read, note } = setup(context)
  host.open()
  const frames = [{ file: 'index-AbCd1234.js', line: 3, col: 7 }, { file: 'Geheimplan.js', line: 1 }, { file: '/home/lena/index-AbCd1234.js', line: 1 }]
  host.fromWindow({ k: 'error', class: 'TypeError', hash: '0123456789ab', msg: 'Geheimplan von Lena', frames })
  host.fromWindow({ k: 'error', class: 'TypeError', hash: '0123456789ab', msg: "Cannot read properties of null (reading 'path')", frames: 'x' })
  host.fromWindow({ k: 'error', shown: true, class: 'Error', hash: '0123456789ab', code: 'EACCES', msg: 'Die Notiz konnte nicht gespeichert werden.' })
  host.fromWindow({ k: 'error', class: 'Geheimplan', hash: '0123456789ab' })
  host.fromWindow({ k: 'sync', level: 'warn', msg: 'Konflikt bei „{p1}“: die lokale Fassung liegt jetzt unter „{p2}“.', values: { p1: NOTE, p2: `${NOTE}.md`, n1: 3, x9: 'Geheimplan', c1: 'Der Server ist nicht erreichbar.' } })
  host.fromWindow({ k: 'sync', level: 'Geheimplan', msg: 'Angemeldet als {p1}.', values: { p1: 'Lena' } })
  host.fromWindow({ k: 'sync', level: 'error', code: 'ENOSPC' })
  host.fromWindow({ k: 'freeze', ms: 812, phase: 'sync' })
  host.fromWindow({ k: 'freeze', ms: 812, phase: 'Geheimplan' })
  host.fromWindow({ k: 'figures', name: 'pen.delay', sum: 30, max: 9, buckets: [0, 1, 1, 1, ...new Array(11).fill(0)] })
  host.fromWindow({ k: 'figures', name: 'Geheimplan', sum: 1, max: 1, buckets: new Array(15).fill(1) })
  for (const odd of [null, 1, 'x', [], {}, { k: 'sync', values: null, msg: 4 }, { k: 'error', class: {}, hash: [] }, { k: 'freeze', ms: 'x' }]) host.fromWindow(odd)
  const { lines, figures } = read()
  assert.deepEqual(lines[0].d.at, ['index-AbCd1234.js:3:7'])
  assert.equal(lines[1].d.msg, "Cannot read properties of null (reading 'path')")
  assert.deepEqual([lines[2].e, lines[2].l, lines[2].c, lines[2].d.msg], ['error-shown', 'warn', 'EACCES', 'Die Notiz konnte nicht gespeichert werden.'])
  assert.deepEqual([lines[3].a, lines[3].n, lines[3].d.p1, lines[3].d.p2, lines[3].d.n1, lines[3].d.c1], ['conflict', note(NOTE), note(NOTE), note(`${NOTE}.md`), 3, 'Der Server ist nicht erreichbar.'])
  assert.match(lines[4].d.p1, /^x-/u)
  assert.equal(lines[4].l, 'info')
  assert.deepEqual([lines[5].l, lines[5].d.code], ['error', 'ENOSPC'])
  assert.deepEqual([lines[6].e, lines[6].d.during, lines[7].e], ['freeze', 'sync', 'message'])
  assert.deepEqual(figures[0].m['pen.delay'], [3, 30, 9, { 1: 1, 2: 1, 3: 1 }])
})

test('crashes are on the disk before the call returns', (context) => {
  const { profile, host } = setup(context)
  host.open()
  const onDisk = () => fs.readdirSync(journalFolder(profile)).map((name) => fs.readFileSync(path.join(journalFolder(profile), name), 'utf8')).join('')
  host.crashed('exception', new Error(`Geheimplan ${KEY}`))
  assert.ok(onDisk().includes('"e":"exception"') && !onDisk().includes('Geheimplan') && !onDisk().includes(KEY))
  host.processGone('window', { reason: 'oom', exitCode: 137 })
  assert.ok(onDisk().includes('"reason":"oom"'))
  host.processGone('helper', { reason: 'clean-exit', type: 'GPU' })
  host.processGone('helper', { reason: 'Geheimplan von Lena', type: 'GPU', exitCode: 1 })
  assert.ok(onDisk().includes('"reason":"other"') && !onDisk().includes('Geheimplan'))
})

test('the settings page: switch, delete, folder', async (context) => {
  const { profile, host } = setup(context)
  host.open()
  host.started({ version: '1.0.0' })
  assert.equal((await host.control('status')).on, true)
  assert.equal((await host.control('off')).on, false)
  host.crashed('exception', new Error('x'))
  assert.ok(!fs.readFileSync(path.join(journalFolder(profile), fs.readdirSync(journalFolder(profile))[0]), 'utf8').includes('exception'))
  const cleared = await host.control('clear')
  assert.deepEqual([cleared.bytes, cleared.files, cleared.since], [0, 0, null])
  assert.deepEqual(fs.readdirSync(path.join(profile, '.audit')), [])
  assert.ok(fs.existsSync(path.join(profile, '.journal-choice.json')), 'only the choice is left')
  let opened = ''
  await host.control('folder', async (folder) => { opened = folder; return '' })
  assert.equal(opened, journalFolder(profile))
  await assert.rejects(host.control('folder', async () => 'no program'))
  await assert.rejects(host.control('Geheimplan'))
})

test('a journal that cannot start or a hostile argument never reaches the app', async (context) => {
  const broken = createAuditHost({ userData: () => { throw new Error('no profile') }, getSettings: () => { throw new Error('locked') } })
  broken.open()
  broken.started({})
  broken.ipcDone('fanotes:write-file', [NOTE, 'x'], 0, null)
  broken.crashed('exception', { get stack() { throw new Error('no') } })
  broken.quit()
  const { host } = setup(context)
  host.open()
  for (const args of [[], [null], [{ get noteRelativePath() { throw new Error('no') } }], [Symbol('x')]]) for (const name of Object.keys(EVENTS)) host.ipcDone(`fanotes:${name}`, args, Number.NaN, undefined)
  host.settingsChanged(null, undefined)
  host.processGone('window', null)
})

test('without a journal, what goes to a tool is cleaned all the same', (context) => {
  // The journal cannot even be made.
  const { host } = setup(context, { openAiApiKey: KEY }, { limits: { get days() { throw new Error('broken') } } })
  assert.equal(host.live.active(), false)
  const said = JSON.stringify(host.live.clean({ error: `Bearer ${KEY}`, rows: [{ path: `Mathe/${KEY}.md` }] }))
  assert.ok(said.includes('Mathe/') && !said.includes(KEY.slice(0, 14)), said)
})

test('every channel in the table exists', () => {
  const main = `${fs.readFileSync(path.join(__dirname, '../main.cjs'), 'utf8')}${fs.readFileSync(path.join(__dirname, '../sync.cjs'), 'utf8')}`
  assert.deepEqual(Object.keys(EVENTS).filter((name) => !main.includes(`'fanotes:${name}'`)), [])
})

test('a setting somebody typed is only "changed", even letter by letter', (context) => {
  const { host, read } = setup(context)
  host.open()
  let typed = ''
  for (const letter of 'Klasse Lena') { host.settingsChanged({ dateFormat: typed }, { dateFormat: typed + letter }); typed += letter }
  const texts = ['uiFont', 'editorFont', 'aiProviderOrder', 'aiCliProviders', 'whatsNewSeenVersion', 'channelAutoStableDoneAt', 'profileOwnerId', 'customCss', 'defaultFolder']
  for (const key of texts) host.settingsChanged({}, { [key]: 'Lena' })
  // Only a value the schema knows: the settings may come from a damaged file.
  host.settingsChanged({}, { theme: 'Lena', accent: 'Lena', compactMode: 'Lena', editorFontSize: 'Lena' })
  host.settingsChanged({}, { theme: 'dark', accent: '#112233', compactMode: true, editorFontSize: 17 })
  host.ipcDone('fanotes:ai-ask', [{ provider: 'Lena' }], 0, 'x')
  const { lines } = read()
  const values = lines.filter((line) => line.a === 'settings').map((line) => line.d)
  assert.equal(values.length, 11 + texts.length + 8)
  assert.deepEqual(values.filter((item) => 'value' in item), [{ key: 'theme', value: 'dark' }, { key: 'accent', value: '#112233' }, { key: 'compactMode', value: true }, { key: 'editorFontSize', value: 17 }])
})

test('a freeze is written once it is sure that the computer did not sleep', async (context) => {
  const switched = []
  const { host, read } = setup(context, {}, { freezeWaitMs: 40, onSwitch: (on) => switched.push(on) })
  host.open()
  host.frozen(900, 'write')
  host.frozen(700, 'read')
  host.notFrozen([{ ms: 700, op: 'read' }])
  await new Promise((resolve) => setTimeout(resolve, 120))
  host.frozen(1200, 'sync')
  await host.control('off')
  await host.control('on')
  host.frozen(1300, 'tree')
  const { lines, figures } = read()
  const freezes = lines.filter((line) => line.e === 'freeze')
  assert.deepEqual(freezes.map((line) => [line.ms, line.d.during]), [[900, 'write'], [1200, 'sync'], [1300, 'tree']])
  assert.ok(lines[1].t >= freezes[0].t)
  assert.deepEqual(switched, [true, false, true])
  assert.equal(figures.reduce((sum, line) => sum + (line.m?.['main.freeze']?.[0] ?? 0), 0), 3)
})

test('freezes are measured for the journal without anything to send', (context) => {
  const { createDiagnosticsService } = require('../diagnostics.cjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-lag-'))
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  let delay = 0
  let running = 0
  const clock = { mono: 0, wall: 1e12 }
  const seen = []
  const settings = { diagnosticsEnabled: false, diagnosticsPerf: false, diagnosticsSettingsVersion: 1 }
  const service = createDiagnosticsService({
    dir, testRun: true, appRoots: [], appInfo: () => ({}), getSettings: () => settings, isVisible: () => true, isOnline: () => false, isIdle: () => false,
    lagClocks: { mono: () => clock.mono, wall: () => clock.wall },
    lagHistogram: () => { running += 1; return { get max() { return delay * 1e6 }, count: 1, percentile: () => 0, reset() { delay = 0 }, disable() { running -= 1 } } },
    onFreeze: (ms, op) => seen.push([ms, op]), onNoFreeze: (events) => seen.push(['slept', events.length]),
  })
  const freeze = () => { clock.mono += 1000; clock.wall += 1000; delay = 900; service.enter('fanotes:read-file') }
  service.applySettings(settings)
  assert.equal(running, 0)
  service.watchFreezes(true)
  service.applySettings(settings)
  assert.equal(running, 1)
  freeze()
  service.resume()
  assert.deepEqual(seen.map((item) => item[0]), [900, 'slept'])
  service.flush()
  assert.deepEqual(fs.readdirSync(dir), [], 'nothing is collected for sending')
  service.applySettings({ ...settings, diagnosticsEnabled: true })
  freeze()
  service.flush()
  assert.ok(!fs.readdirSync(dir).some((name) => fs.readFileSync(path.join(dir, name), 'utf8').includes('"under-1s":1')), 'nor with only the performance switch off')
  service.watchFreezes(false)
  assert.equal(running, 0)
})

test('the freeze monitor wakes less often for the journal alone, and changes its step with the switch', (context) => {
  const { createDiagnosticsService } = require('../diagnostics.cjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-lag-'))
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const clock = { mono: 0, wall: 1e12 }
  const steps = []
  const seen = []
  let running = 0
  let delay = 0
  const off = { diagnosticsEnabled: false, diagnosticsPerf: false, diagnosticsSettingsVersion: 1 }
  const on = { ...off, diagnosticsEnabled: true, diagnosticsPerf: true }
  const service = createDiagnosticsService({
    dir, testRun: true, appRoots: [], appInfo: () => ({}), getSettings: () => off, isVisible: () => true, isOnline: () => false, isIdle: () => false,
    lagClocks: { mono: () => clock.mono, wall: () => clock.wall }, onFreeze: (ms) => seen.push(ms),
    lagHistogram: (step) => { steps.push(step); running += 1; delay = 0; return { get max() { return delay * 1e6 }, count: 0, percentile: () => 0, reset() { delay = 0 }, disable() { running -= 1 } } },
  })
  service.applySettings(off)
  service.watchFreezes(true)
  service.applySettings(on)
  service.applySettings(on)
  // A freeze nobody had looked at yet when the switch went off is still the journal's.
  clock.mono += 1000; clock.wall += 1000; delay = 800
  service.applySettings(off)
  assert.deepEqual([steps, running, seen], [[250, 100, 250], 1, [800]])
  service.watchFreezes(false)
  service.applySettings(on)
  assert.deepEqual([steps, running], [[250, 100, 250, 100], 1])
  service.applySettings(off)
  assert.equal(running, 0)
  assert.ok(!fs.readdirSync(dir).some((name) => fs.readFileSync(path.join(dir, name), 'utf8').includes('"under-1s":1')))
})

test('the longer step finds every freeze from 500 ms on, also one right after another', async (context) => {
  // The real histogram, with blocks at different places between two of its steps.
  const { createLagMonitor } = require('../main-lag.cjs')
  const seen = []
  const monitor = createLagMonitor({ histogram: () => { const histogram = require('node:perf_hooks').monitorEventLoopDelay({ resolution: 250 }); histogram.enable(); return histogram }, gapMs: 250, onLag: ({ ms }) => seen.push(ms) })
  context.after(() => monitor.stop())
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  monitor.start()
  // 0 and 90: within the first step after the freeze before was written down, which the histogram leaves out.
  for (const wait of [0, 90, 400, 560]) {
    await pause(wait)
    const before = seen.length
    const until = performance.now() + 510
    while (performance.now() < until) { /* blocked */ }
    await pause(20)
    monitor.look()
    assert.equal(seen.length, before + 1, `a block after ${wait} ms`)
    assert.ok(seen.at(-1) >= 509, `${seen.at(-1)} ms`)
  }
})

test('with the performance switch turned on, only what came after it is sent', (context) => {
  const { createDiagnosticsService } = require('../diagnostics.cjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-lag-'))
  context.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const clock = { mono: 0, wall: 1e12 }
  const settings = { diagnosticsEnabled: true, diagnosticsPerf: false, diagnosticsSettingsVersion: 1 }
  const seen = []
  /** Like the real one: every histogram begins empty. */
  let delays = []
  const service = createDiagnosticsService({
    dir, testRun: true, appRoots: [], appInfo: () => ({ version: '1.0.0', platform: 'linux', arch: 'x64', language: 'de' }), getSettings: () => settings, isVisible: () => true, isOnline: () => false, isIdle: () => false,
    lagClocks: { mono: () => clock.mono, wall: () => clock.wall },
    lagHistogram: () => { delays = []; const own = delays; return { get max() { return Math.max(0, ...own) * 1e6 }, get count() { return own.length }, percentile: () => Math.max(0, ...own) * 1e6, reset() { own.length = 0 }, disable() {} } },
    onFreeze: (ms) => seen.push(ms),
  })
  const delay = (ms, look = true) => { delays.push(ms); clock.mono += 1000; clock.wall += 1000; if (look) service.enter('fanotes:read-file') }
  service.applySettings(settings)
  service.watchFreezes(true)
  delay(750)
  delay(450)
  delay(1500, false)
  service.applySettings({ ...settings, diagnosticsPerf: true })
  service.recordRenderer({ k: 'pen', samples: [1] })
  delay(300)
  service.flush()
  const lag = JSON.parse(fs.readFileSync(service.paths.queuePath, 'utf8')).lag
  assert.equal(lag.p95Ms, 300)
  assert.equal(lag.maxMs, 0)
  assert.deepEqual(seen, [750, 1500], 'the journal has all of it')
  // Other settings that are saved meanwhile do not start it again.
  delay(400)
  service.applySettings({ ...settings, diagnosticsPerf: true })
  service.flush()
  assert.equal(JSON.parse(fs.readFileSync(service.paths.queuePath, 'utf8')).lag.p95Ms, 400)
})

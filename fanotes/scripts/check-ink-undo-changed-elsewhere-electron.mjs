// Undo steps are kept in the note, as places in its list of strokes. The tablet and older versions keep that field as it is when
// they add or erase strokes: back on the computer the first Ctrl+Z took away the tablet's stroke together with the last one of
// the computer, and after an erase the places named the wrong strokes (2026-12-26). The steps count only for exactly the strokes
// they were stored with; for others, or stored without their mark, the note opens with nothing to undo.
// Real desktop app: drawn, closed, changed as another device does it (or by a sync while the note is closed), opened again:
// Ctrl+Z, Ctrl+Shift+Z, one more stroke, saved, opened once more. `.famd`, `.fanote` and a PDF note.
// Run: npx vite build && node scripts/check-ink-undo-changed-elsewhere-electron.mjs (needs Xvfb; ONLY=famd|fanote|pdf for one)
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { createProfile, createReporter, sleep, until } from './lib/desktop-flow.mjs'
import { plainPdf } from './lib/pdf-mark-fixtures.mjs'
import { Device } from './lib/share-device.mjs'

const require = createRequire(import.meta.url)
const { emptyFamdPayload, parseFamd, serializeFamd } = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')
const { ok, failed } = createReporter()
const AT = '2026-12-01T10:00:00.000Z'

/** A stroke is known by the times of its samples, which nothing changes: neither a grown page nor another device. */
const rhythm = (stroke) => stroke.points.slice(0, 12).map(({ t }) => Math.round((t ?? 0) * 10)).join(',')
const tablet = { color: '#0050c0', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 21 }, (_, k) => ({ x: 0.2 + k * 0.004, y: 0.42 + (k % 4) * 0.002, t: k * 7 + 3, pressure: 0.4 })) }
const added = (ink) => ({ ...ink, strokes: [...ink.strokes, tablet] })
const erased = (ink) => ({ ...ink, strokes: ink.strokes.filter((_, index) => index !== 1) })
/** `steps`: how many of the computer's own steps may still be undone. */
const CASES = [
  { name: 'Gleich', what: 'nothing changed elsewhere', change: null, steps: 4 },
  { name: 'Dazu', what: 'the tablet added a stroke', change: added, steps: 0 },
  { name: 'Weg', what: 'the tablet erased a stroke', change: erased, steps: 0 },
  { name: 'Beides', what: 'the tablet erased one and added one', change: (ink) => added(erased(ink)), steps: 0 },
  { name: 'Sync', what: 'a sync added a stroke while the note was closed', change: added, steps: 0, running: true },
  { name: 'Frueher', what: 'stored by an older FaNotes, without a mark', change: ({ inkHistory: { page: _page, ...inkHistory }, ...ink }) => ({ ...ink, inkHistory }), steps: 0 },
  // A page of more than 8000 samples is handed over packed and read stroke by stroke.
  { name: 'Vollalt', what: 'a full page, nothing changed elsewhere', change: null, steps: 4, base: 600, only: 'famd' },
  { name: 'Vollneu', what: 'a full page, the tablet added a stroke', change: added, steps: 0, base: 600, only: 'famd' },
]
const full = (count) => Array.from({ length: count }, (_, index) => ({ color: '#1d3557', baseWidth: 2, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 16 }, (_point, k) => ({ x: 0.06 + (index % 30) * 0.029 + k * 0.0012, y: 0.62 + Math.floor(index / 30) * 0.017 + (k % 3) * 0.002, t: index * 1000 + k * 8, pressure: 0.5 })) }))

const run = async (format) => {
  const profile = createProfile('ink-undo-', { theme: 'light', shapeSnapSensitivity: 0, diagnosticsNoticeSeen: true, experimentalFanoteFormat: format === 'fanote' })
  const cases = CASES.filter(({ name, only }) => (!only || only === format) && (!process.env.CASE || process.env.CASE.split(',').includes(name)))
  const seed = (name, text, strokes) => fs.writeFileSync(path.join(profile.vault, `${name}.famd`), serializeFamd(text, { ...emptyFamdPayload(AT), ink: { schemaVersion: 1, title: name, paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes }, paperStyle: 'plain', textFields: [] }))
  for (const { name, base = 0 } of cases) {
    if (format === 'pdf') fs.writeFileSync(path.join(profile.vault, `${name}.pdf`), await plainPdf())
    else seed(name, `# ${name}\n\n`, full(base))
  }
  fs.writeFileSync(path.join(profile.vault, 'Andere.md'), '# Andere\n')
  const file = (name) => path.join(profile.vault, `${name}.${format === 'fanote' ? 'fanote' : 'famd'}`)
  const archiveOf = async (name) => (await store.readFanoteFile(file(name))).archive
  const read = async (name) => {
    const text = format === 'fanote' ? Buffer.from(await (await archiveOf(name)).read('note.famd')).toString('utf8') : fs.readFileSync(file(name), 'utf8')
    return { text, ink: parseFamd(text).payload?.ink }
  }
  /** What another device leaves in the file: other strokes, and every field it does not know as it was. */
  const changeFile = async (name, change) => {
    const { text } = await read(name)
    const { payload } = parseFamd(text)
    const body = text.slice(0, text.indexOf('<!-- fanotes-famd'))
    const next = serializeFamd(body, { ...payload, ink: { ...change(payload.ink), updatedAt: new Date().toISOString() }, updatedAt: new Date().toISOString() })
    if (format !== 'fanote') { fs.writeFileSync(`${file(name)}.neu`, next); fs.renameSync(`${file(name)}.neu`, file(name)); return }
    const archive = await archiveOf(name)
    const entries = {}
    for (const [entry, bytes] of await archive.readAll()) if (!['mimetype', 'manifest.json', 'preview.pdf'].includes(entry) && !entry.startsWith('assets/')) entries[entry] = bytes
    const { bytes } = await store.core.writeFanote({ kind: archive.kind, title: name, created: AT, modified: new Date().toISOString(), generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'android' }, entries: { ...entries, 'note.famd': Buffer.from(next, 'utf8') } })
    await store.writeFanoteFile(file(name), bytes)
  }
  const device = new Device(profile, [])
  const onBoard = async () => (await device.page.evaluate(() => (window.__beautifyStrokes?.() ?? []).map(({ points }) => ({ points: points.slice(0, 12).map(({ t }) => ({ t })) })))).map(rhythm)
  const inFile = async (name) => ((await read(name)).ink?.strokes ?? []).map(rhythm)
  const press = async (keys, times) => { for (let index = 0; index < times; index += 1) { await device.page.keyboard.press(keys); await sleep(150) } await sleep(300) }
  const enter = async (name) => { await device.open(name); await device.pen(true); await sleep(500) }
  const leave = async () => { await device.open('Andere'); await sleep(1500) }
  const same = (left, right) => left.length === right.length && left.every((entry, index) => entry === right[index])
  /** The strokes as letters: the computer's A to D and F, the tablet's T. */
  const letters = (list, names) => { const text = list.map((entry) => names.get(entry) ?? '?').join(''); const before = text.length - text.replaceAll('.', '').length; return `${before ? `${before}+` : ''}${text.replaceAll('.', '')}` || '-' }
  const drawn = new Map()
  const stored = new Map()
  const last = new Map()
  try {
    await device.start()
    if (format === 'fanote') await until(() => cases.every(({ name }) => fs.existsSync(file(name))), 'the notes in the new format', 60_000)
    for (const { name, base = 0 } of cases) {
      await enter(name)
      // On a busy computer the first stroke can come before the board takes it.
      for (let turn = 0; turn < 12 && (await onBoard()).length < base + 4; turn += 1) await device.draw(420 + (turn % 4) * 46, 420 + Math.floor(turn / 4) * 60, 1)
      const names = new Map((await onBoard()).map((entry, index) => [entry, index < base ? '.' : 'ABCD'[index - base] ?? '?']))
      names.set(rhythm(tablet), 'T')
      drawn.set(name, names)
      await until(async () => (await inFile(name).catch(() => [])).length === base + 4, `${name}: four strokes in the file`, 40_000)
      await leave()
      const { ink } = await read(name)
      if (names.size !== base + 5 || !(ink.inkHistory?.undo?.length >= 4)) throw new Error(`${name}: not set up (${names.size} strokes, ${ink.inkHistory?.undo?.length} steps)`)
    }
    await device.end()
    for (const { name, change, running } of cases) if (change && !running) await changeFile(name, change)
    await device.start()
    for (const { name, what, change, steps, running } of cases) {
      const label = (text) => `${format}, ${what}: ${text}`
      const names = drawn.get(name)
      if (running) { await device.open('Andere'); await changeFile(name, change); await sleep(4000) }
      const page = await inFile(name)
      stored.set(name, page)
      await enter(name)
      const opened = await onBoard()
      ok(label('the page opens with what is in the file'), same(opened, page), `${letters(opened, names)}, in the file ${letters(page, names)}`)
      const seen = []
      for (let turn = 0; turn < 5; turn += 1) { await press('Control+z', 1); seen.push(letters(await onBoard(), names)) }
      const wanted = Array.from({ length: 5 }, (_, turn) => letters(page.slice(0, page.length - Math.min(turn + 1, steps)), names))
      ok(label(steps ? 'Ctrl+Z takes back the own strokes, one by one' : 'Ctrl+Z takes nothing away'), seen.join() === wanted.join(), `${letters(page, names)} -> ${seen.join(' ')}`)
      await press('Control+Shift+z', 5)
      const redone = await onBoard()
      ok(label('Ctrl+Shift+Z gives the page back'), same(redone, page), letters(redone, names))
      for (let turn = 0; turn < 4 && (await onBoard()).length === redone.length; turn += 1) await device.draw(420, 620 + turn * 20, 1)
      const more = (await onBoard()).filter((entry) => !names.has(entry))
      if (more[0]) names.set(more[0], 'F')
      await press('Control+z', 1)
      const back = await onBoard()
      ok(label('one more stroke and Ctrl+Z: only that one goes'), more.length === 1 && same(back, redone), letters(back, names))
      await press('Control+Shift+z', 1)
      last.set(name, await onBoard())
      await leave()
    }
    await device.end()
    await device.start()
    for (const { name, what } of cases) {
      const names = drawn.get(name)
      const want = [...stored.get(name), ...last.get(name).filter((entry) => names.get(entry) === 'F')]
      await enter(name)
      const [board, saved] = [await onBoard(), await inFile(name)]
      ok(`${format}, ${what}: saved and opened again, no stroke is gone`, want.length === stored.get(name).length + 1 && same(board, want) && same(saved, want), `${letters(board, names)}, in the file ${letters(saved, names)}, wanted ${letters(want, names)}`)
      await press('Control+z', 1)
      ok(`${format}, ${what}: and the last stroke can be taken back`, same(await onBoard(), want.slice(0, -1)), letters(await onBoard(), names))
      await press('Control+Shift+z', 1)
      await leave()
    }
  } catch (error) {
    ok(`${format}: ran to its end`, false, String(error?.message ?? error).split('\n')[0])
    await device.shoot(`${format}.png`)
  } finally {
    await device.kill().catch(() => undefined)
    profile.dispose()
  }
}

const only = process.env.ONLY
for (const format of ['famd', 'fanote', 'pdf']) if (!only || only === format) await run(format)
console.log(failed() ? `ink undo changed elsewhere: ${failed()} failed` : 'ink undo changed elsewhere ok')
process.exit(failed() ? 1 : 0)

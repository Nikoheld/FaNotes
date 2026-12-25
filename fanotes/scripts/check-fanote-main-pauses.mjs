// How long the main process stands still while a handwritten `.fanote` is opened, saved, compared and merged. Under X11 the
// window gets no pen points while the main process is blocked, so a save in the middle of a stroke turned the curve into
// straight pieces (FN-06), and big ink was unpacked in JavaScript on the main thread (FN-11).
// Two notes: a page with 2,500 strokes and one with a 15 MB ink entry. For every step the longest time in which no timer
// of this process could run is measured. What a step must leave behind (every byte of ink) is checked as well.
//   FANOTES_PAUSES_BASELINE=1        report only
//   FANOTES_PAUSES_MAX_MS=60         limit for one pause
// Synthetic ink in a temp directory, plain Node (no window). Run: node scripts/check-fanote-main-pauses.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fsp from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
const famd = require('../electron/famd.cjs')
const zipPool = require('../electron/fanote-zip-pool.cjs')
const { FanoteSessions } = require('../electron/fanote-sessions.cjs')
const { FanoteVault } = require('../electron/fanote-mount.cjs')
const { core } = store

const baseline = process.env.FANOTES_PAUSES_BASELINE === '1'
const MAX_MS = Number(process.env.FANOTES_PAUSES_MAX_MS || 60)
const ROUNDS = 3
const AT = '2026-12-01T08:00:00.000Z'
const LATER = '2026-12-01T09:00:00.000Z'
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

const stroke = (seed) => {
  const random = (n) => { const value = Math.sin(seed * 12.9898 + n * 78.233) * 43758.5453; return value - Math.floor(value) }
  const x0 = 0.05 + random(1) * 0.8
  const y0 = 0.02 + random(2) * 0.95
  return { id: `s-${seed}`, color: '#1d3557', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 60 }, (_, k) => ({ x: x0 + Math.sin(k / 7 + seed) * 0.01 + k * 0.0012, y: y0 + Math.cos(k / 5) * 0.006 + random(k) * 0.0004, t: k * 8.333, pressure: 0.3 + random(k + 100) * 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })) }
}
/** The text of note.famd; `views` only changes the page statistics, which is no edit. */
const inkText = (strokes, views, at = AT) => famd.serializeFamd('# Blatt\n', {
  updatedAt: at,
  pageStats: { views, readMs: views * 1000, writeMs: 0, firstOpenedAt: AT, lastOpenedAt: at },
  ink: { strokes, schemaVersion: 1, title: 'Blatt', sourceWidth: 980, sourceHeight: 1400, createdAt: AT, updatedAt: at },
}, 'v2')

const textsOf = (strokeCount) => {
  const strokes = Array.from({ length: strokeCount }, (_, index) => stroke(index + 1))
  const edited = [...strokes, stroke(strokeCount + 1)]
  return { first: inkText(strokes, 1), looked: inkText(strokes, 2, LATER), edited: inkText(edited, 2, LATER), editedLooked: inkText(edited, 9, LATER), elsewhere: inkText([...strokes, stroke(strokeCount + 2)], 3, LATER) }
}
// The ink is made in a process of its own: its half a million points would be garbage in the process that is measured.
if (process.argv[2] === '--ink') {
  for (const [name, text] of Object.entries(textsOf(Number(process.argv[3])))) writeFileSync(path.join(process.argv[4], name), text)
  process.exit(0)
}

const scratch = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanote-pauses-'))

/** Runs `step` and returns its result with the longest pause: the largest gap between two turns of a 1 ms timer. */
const watched = async (step) => {
  let last = performance.now()
  let longest = 0
  const look = () => { const now = performance.now(); longest = Math.max(longest, now - last); last = now }
  const timer = setInterval(look, 1)
  await sleep(20)
  longest = 0
  last = performance.now()
  const startedAt = last
  const value = await step()
  look()
  const tookMs = performance.now() - startedAt
  clearInterval(timer)
  return { value, longest, tookMs }
}

const table = []
const problems = []
const measure = async (label, strokeCount, least) => {
  const inkDirectory = mkdtempSync(path.join(scratch, 'ink-'))
  const made = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--ink', String(strokeCount), inkDirectory], { encoding: 'utf8' })
  assert.equal(made.status, 0, made.stderr)
  const texts = Object.fromEntries(['first', 'looked', 'edited', 'editedLooked', 'elsewhere'].map((name) => [name, new Uint8Array(readFileSync(path.join(inkDirectory, name)))]))
  assert.ok(texts.first.length >= least, `${label}: the ink entry has ${texts.first.length} bytes`)
  const pauses = new Map()
  const note = (step, { longest, tookMs }) => {
    const known = pauses.get(step) ?? { runs: [], took: [] }
    known.runs.push(longest)
    known.took.push(tookMs)
    pauses.set(step, known)
  }
  for (let round = 0; round < ROUNDS; round += 1) {
    const vault = path.join(scratch, `${strokeCount}-${round}`, 'vault')
    await fsp.mkdir(vault, { recursive: true })
    const file = path.join(vault, 'Blatt.fanote')
    const archiveOf = async (text) => (await zipPool.writeFanote(core, {
      kind: 'famd', title: 'Blatt', created: AT, modified: AT, generator: store.generatorFor('0.0.0-check'),
      entries: new Map([['note.famd', text], ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
    })).bytes
    await fsp.writeFile(file, await archiveOf(texts.first))
    const history = Object.assign(Object.create(FanoteVault.prototype), { options: {}, lastSnapshotAt: new Map() })
    const logged = []
    const sessions = new FanoteSessions({
      workRoot: path.join(scratch, `${strokeCount}-${round}`, 'work'), appVersion: '0.0.0-check', deviceName: 'Test', timings: { tickMs: 1_000_000 }, log: (message, detail) => logged.push(`${message} ${detail?.error ?? ''}`),
      snapshotPrevious: (archivePath, bytes, manifest, options) => history.snapshotPrevious(vault, archivePath, bytes, manifest, options),
    })
    const opened = await watched(() => sessions.open(file))
    note('open', opened)
    const session = opened.value
    const inkFile = sessions.entryPath(session, 'note.famd')
    const onDisk = async () => Buffer.from(await (await store.readFanoteFile(file)).archive.read('note.famd'))

    // Only looked at: the statistics moved on, the archive must stay as it is.
    const before = sha(await fsp.readFile(file))
    await fsp.writeFile(inkFile, texts.looked)
    await sessions.markEdited(file)
    const looked = await watched(() => sessions.pack(file))
    note('save without an edit', looked)
    assert.equal(looked.value.written, false, 'statistics alone never rewrite the archive')
    assert.equal(sha(await fsp.readFile(file)), before, 'the archive is byte-identical')

    // A stroke more.
    await fsp.writeFile(inkFile, texts.edited)
    await sessions.markEdited(file)
    const saved = await watched(() => sessions.pack(file, { reason: 'close' }))
    note('save with a new stroke', saved)
    assert.equal(saved.value.written, true)
    assert.equal(sha(await onDisk()), sha(texts.edited), 'every byte of the ink is in the archive')

    // Another device wrote the archive, here only the statistics moved: its version is taken.
    await fsp.writeFile(file, await archiveOf(texts.elsewhere))
    await fsp.writeFile(inkFile, texts.editedLooked)
    await sessions.markEdited(file)
    const merged = await watched(() => sessions.pack(file))
    note('merge with another device', merged)
    assert.ok(!merged.value.conflictPath, 'statistics are no conflict')
    assert.equal(sha(await fsp.readFile(inkFile)), sha(texts.elsewhere), 'the working copy has the stroke of the other device')
    assert.deepEqual(logged, [], 'nothing went wrong on the way')
    sessions.stop()
  }
  for (const [step, { runs, took }] of pauses) {
    // The middle of three runs: one run can meet a garbage collection or a busy machine.
    const middle = runs.toSorted((a, b) => a - b)[Math.floor(runs.length / 2)]
    table.push({ note: label, step, 'longest pause (ms)': Math.round(middle), runs: runs.map(Math.round).join(' / '), 'whole step (ms)': Math.round(took.toSorted((a, b) => a - b)[Math.floor(took.length / 2)]) })
    if (middle > MAX_MS) problems.push(`${label}, ${step}: the main process stood still for ${Math.round(middle)} ms (limit ${MAX_MS})`)
  }
}

try {
  await measure('2,500 strokes', 2500, 4 * 1024 * 1024)
  await measure('15 MB of ink', 6000, 15 * 1024 * 1024)
} finally {
  await zipPool.close()
  rmSync(scratch, { recursive: true, force: true })
}
console.table(table)
if (problems.length && !baseline) {
  for (const problem of problems) console.error(`FAIL ${problem}`)
  process.exit(1)
}
console.log(`fanote main pauses: ${problems.length ? `${problems.length} over the limit (report only)` : 'ok'}`)

// The app is killed (SIGKILL) at every single file operation of a normal sequence on an open .fanote: strokes, undo,
// saves that only change statistics, packs, a write while a pack runs, side pages, deleted pictures. The next start
// must find the last save or the one under way: no conflict copy, no lost edit, no deletion undone, nothing left over.
// Synthetic data in temp directories only. Run: node scripts/check-fanote-kill.mjs [--copy]
//   --copy   the PDF and the picture count as big: a pack copies them out of the old archive (fanote-copy-pack.test.cjs)
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
const { FanoteSessions } = require('../electron/fanote-sessions.cjs')
const famd = require('../electron/famd.cjs')

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const utf8 = (text) => new TextEncoder().encode(text)
const page = (strokes, updatedAt = '2026-01-01T00:00:00.000Z') => utf8(famd.serializeFamd('', {
  updatedAt, ink: { version: 1, strokes: Array.from({ length: strokes }, (_, index) => ({ id: `s${index}`, points: [[index, 0]] })) },
}))
const PICTURE = 'pictures/0f9a1c2e-1111-4222-8333-944455556666.png'
const RECORD = 'pictures/0f9a1c2e-1111-4222-8333-944455556666.json'
const SIDE = 'side-pages.famd'
const FAMD = 'note.famd'
const START = { 'document.pdf': new Uint8Array(40_000).fill(7), [FAMD]: page(50), [SIDE]: page(9), [PICTURE]: new Uint8Array(9_000).fill(5), [RECORD]: utf8('{"id":"x"}') }
const STEPS = [
  ['save', FAMD, page(51)], ['save', FAMD, page(50)], ['pack'],
  ['save', FAMD, page(54)], ['save while packing', FAMD, page(50)], ['pack'],
  ['save', FAMD, page(50, '2026-03-03T00:00:00.000Z')], ['pack'],
  ['save', FAMD, page(52)], ['save while packing', FAMD, page(53)], ['save', SIDE, page(3)], ['pack'],
  ['remove', PICTURE], ['remove', RECORD], ['remove', SIDE], ['save', FAMD, page(20)], ['pack'], ['save', FAMD, page(21)],
]
const COPY = process.argv.includes('--copy')
const manager = (directory) => new FanoteSessions({ ...(COPY ? { copyStoredBytes: 1_000 } : {}), workRoot: path.join(directory, 'work'), appVersion: 'test', deviceName: 'Test', timings: { tickMs: 1_000_000 } })
const NOTE = 'vault/Note.fanote'

if (process.argv[2] === '--child') {
  const [, , , directory, killAt] = process.argv
  let operations = 0
  let armed = false
  const hit = () => { if (armed && ++operations === Number(killAt)) process.kill(process.pid, 'SIGKILL') }
  for (const name of ['open', 'rename', 'unlink', 'rm', 'writeFile', 'mkdir', 'link']) {
    const original = fsp[name].bind(fsp)
    fsp[name] = async (...args) => { hit(); const result = await original(...args); hit(); return result }
  }
  const sessions = manager(directory)
  const note = path.join(directory, NOTE)
  const session = await sessions.open(note)
  armed = true
  const target = (name) => path.join(session.entriesDir, ...name.split('/'))
  // The writes of main.cjs (atomicWrite through saveEntry).
  const write = async (name, data) => {
    const temporary = path.join(path.dirname(target(name)), `.fanotes-${process.pid}.${sha(`${operations}`).slice(0, 20)}.tmp`)
    const handle = await fsp.open(temporary, 'w')
    await handle.writeFile(data)
    await handle.sync()
    await handle.close()
    await fsp.rename(temporary, target(name))
  }
  for (const [step, [what, name, data]] of STEPS.entries()) {
    fs.writeSync(1, `${step}\n`)
    if (what === 'save') await sessions.saveEntry(note, name, () => write(name, data))
    else if (what === 'remove') await sessions.removeEntry(note, name, () => fsp.unlink(target(name)))
    else if (what === 'pack') await sessions.pack(note)
    else await Promise.all([sessions.pack(note), write(name, data)])
  }
  fs.writeSync(1, `${STEPS.length}\noperations ${operations}\n`)
  process.exit(0)
}

const scratch = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanote-kill-'))
const { bytes } = await store.core.writeFanote({
  kind: 'pdf', title: 'Note', created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z',
  generator: { app: 'FaNotes', version: 'test', platform: 'linux' },
  entries: new Map([...Object.entries(START), ['preview.pdf', utf8('%PDF-1.4 preview')]]), preview: 'current',
})
// Statistics and times are no content (a pack does not write them).
const contentOf = (name, data) => (name.endsWith('.famd') ? famd.famdLogicalText(Buffer.from(data).toString('utf8')) : data)
const describe = (state) => Object.keys(state).sort().map((name) => `${name} ${sha(contentOf(name, state[name]))}`).join('\n')
const states = [START]
for (const [what, name, data] of STEPS) {
  const next = { ...states.at(-1) }
  if (what === 'remove') delete next[name]
  else if (name) next[name] = data
  states.push(next)
}
const expected = states.map(describe)
const problems = []

/** Kills the sequence at one operation and checks the next start. Returns the number of operations of a whole run. */
const killAt = async (point) => {
  const directory = path.join(scratch, String(point))
  fs.mkdirSync(path.join(directory, 'vault'), { recursive: true })
  fs.writeFileSync(path.join(directory, NOTE), bytes)
  const child = await new Promise((resolve) => {
    const started = spawn(process.execPath, [fileURLToPath(import.meta.url), '--child', directory, String(point), ...(COPY ? ['--copy'] : [])])
    const output = { out: '', error: '' }
    started.stdout.on('data', (chunk) => { output.out += chunk })
    started.stderr.on('data', (chunk) => { output.error += chunk })
    started.on('close', (code, signal) => resolve({ ...output, code, signal }))
  })
  if (child.signal !== 'SIGKILL') {
    if (child.code) throw new Error(child.error)
    return Number(/operations (\d+)/u.exec(child.out)[1])
  }
  const step = Number(child.out.trim().split('\n').at(-1))
  const problem = (text) => problems.push(`killed at operation ${point} (step ${step}: ${STEPS[step]?.slice(0, 2).join(' ') ?? 'end'}): ${text}`)
  const next = manager(directory)
  await next.recoverAll()
  next.stop()
  const notes = fs.readdirSync(path.join(directory, 'vault')).filter((name) => !name.startsWith('.'))
  if (notes.length !== 1) problem(`notes: ${notes.join(', ')}`)
  const { archive } = await store.readFanoteFile(path.join(directory, NOTE))
  const found = {}
  for (const name of archive.names) if (name !== 'preview.pdf') found[name] = await archive.read(name)
  const content = describe(found)
  if (content !== expected[step] && content !== expected[Math.min(step + 1, STEPS.length)]) problem(`the note is neither the last save nor the one under way: ${Object.keys(found).join(', ')}`)
  const left = fs.existsSync(path.join(directory, 'work')) ? fs.readdirSync(path.join(directory, 'work')) : []
  if (left.length) problem(`left over: ${left.join(', ')}`)
  fs.rmSync(directory, { recursive: true, force: true })
  return 0
}

const operations = await killAt(1_000_000)
let point = 1
await Promise.all(Array.from({ length: 4 }, async () => { while (point <= operations) await killAt(point++) }))
fs.rmSync(scratch, { recursive: true, force: true })
for (const text of problems) console.log(`FAIL ${text}`)
console.log(`${COPY ? 'copying: ' : ''}${operations} kill points, ${problems.length} problems`)
process.exit(problems.length || operations < 100 ? 1 : 0)

// Text boxes changed on several devices at the same time: they all end with the same text and stop writing.
//
// Random runs of two or three devices with one or two windows each, clocks up to days off, saves, syncs and re-reads in
// any order. A window merges with the file of its device (mergeNoteTextFields, applyNoteTextFieldOps), a device with the
// server through the real sync merge of the real .famd bytes (mergeNoteStrict; when it refuses, the device keeps its
// version as a conflict copy, as the sync does). Checked for every run:
//   - after the last key everything comes to rest: a whole round without a write, the same boxes everywhere;
//   - nothing typed is there twice, no emoji is cut;
//   - nothing typed is lost, unless both sides changed the same place of the text: then the newer edit won, as before.
// The same runs with devices that still have the old rule (the newer edit wins the whole text): they come to rest too,
// nothing is there twice, and beside a new device no more is lost than among old ones.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const file = new URL('../electron/noteTextFieldMerge.mjs', import.meta.url)
const now = await import(file)
const famd = createRequire(import.meta.url)('../electron/famd.cjs')
// The rule of earlier versions and of a tablet that was not updated: the same module without the joined text.
const source = fs.readFileSync(file, 'utf8')
const line = 'const both = mergeNoteTextFieldTexts(base.text, local.text, remote.text)'
assert.equal(source.split(line).length, 2, 'the joined text is made in one place')
const old = await import(`data:text/javascript;base64,${Buffer.from(source.replace(line, 'const both = null')).toString('base64')}`)
const vite = await createServer({ root, configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true }, appType: 'custom' })
const { mergeNoteStrict } = await vite.ssrLoadModule('/src/lib/sync/autoMerge.ts')

const RUNS = Math.max(1, Number(process.env.FANOTES_RUNS) || 3000)
const HOUR = 3_600_000
const START = 1_800_000_000_000
const random = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const TEXT = 'Einkauf für Zürich 🍎\n- [ ] Äpfel 👩‍👩‍👧 kaufen\n- [x] Brot\n\n| Größe | Wert 😀 |\n| --- | --- |\n| eins | 1 |\n| zwei | 2 |\n\nEnde 😀😀'
const TOKEN = /«[^«»]*»/gu
const tokensOf = (text) => text.match(TOKEN) ?? []
const encode = (state) => famd.serializeFamd('Text\n', { ...famd.emptyFamdPayload('2026-01-01T00:00:00.000Z'), textFields: state.fields, textFieldTombstones: state.tombstones }, 'v1')
const decode = (text) => { const { payload } = famd.parseFamd(text); return { fields: payload.textFields ?? [], tombstones: payload.textFieldTombstones ?? [] } }
const bytes = (text) => new TextEncoder().encode(text)
const shown = (fields) => JSON.stringify([...fields].sort((a, b) => (a.id < b.id ? -1 : 1)).map(({ updatedAt: _stamp, ...rest }) => Object.entries(rest).sort()))

/** One run. `rules` holds the merge module of each device. */
const simulate = (seed, rules) => {
  const roll = random(seed)
  const pick = (list) => list[Math.floor(roll() * list.length)]
  let clock = START
  let typed = 0
  const all = new Set()
  /** Typed text that a later edit deleted, and typed text that lost the same place to a newer edit. */
  const deleted = new Set()
  const overwritten = new Set()
  const copies = []
  const tick = () => { clock += Math.floor(roll() * 1500) + 1; return clock }
  /** What the rule gives up: both sides changed the same text and it was not joined. */
  const watch = (base, local, remote, result) => {
    for (const before of base ?? []) {
      const [l, r, m] = [local, remote, result].map((list) => list.find((box) => box.id === before.id)?.text)
      if (l === undefined || r === undefined || m === undefined || l === before.text || r === before.text || l === r) continue
      if (now.mergeNoteTextFieldTexts(before.text, l, r) !== null) continue
      const kept = new Set(tokensOf(m))
      for (const token of [...tokensOf(l), ...tokensOf(r)]) if (!kept.has(token)) overwritten.add(token)
    }
  }
  const first = { fields: [{ id: 'a', page: 1, x: 0.1, y: 0.1, width: 0.3, text: TEXT, fontSize: 16, updatedAt: START - HOUR }, { id: 'b', page: 1, x: 0.5, y: 0.5, width: 0.3, text: 'Zweiter Kasten\nmit zwei Zeilen', fontSize: 16, updatedAt: START - HOUR }], tombstones: [] }
  let server = encode(first)
  const devices = rules.map((rule) => {
    const device = { rule, disk: server, synced: server, offset: pick([0, 0, 0, 3 * HOUR, -5 * HOUR, -48 * HOUR, 2000]), windows: [] }
    for (let count = roll() < 0.3 ? 2 : 1; count; count -= 1) { const boxes = decode(server).fields; device.windows.push({ base: boxes, live: boxes }) }
    return device
  })
  const time = (device) => tick() + device.offset
  let writes = 0
  const absorb = (device, window, known, stored) => {
    const { rule } = device
    const merged = rule.mergeNoteTextFields(known, window.live, stored)
    watch(known, window.live, stored, merged)
    window.live = merged
    window.base = rule === old ? stored : rule.noteTextFieldsKnown(known, merged, stored)
  }
  const refresh = (device, window) => absorb(device, window, window.base, decode(device.disk).fields)
  const save = (device, window) => {
    const { rule } = device
    const at = time(device)
    const persist = rule.persistableNoteTextFields(window.live, window.base)
    const ops = famd.parseNoteTextFieldOps(JSON.parse(JSON.stringify(rule.diffNoteTextFields(window.base, persist, at))))
    if (!ops.upserts.length && !ops.deletes.length) return
    const disk = decode(device.disk)
    const merged = rule.applyNoteTextFieldOps(disk.fields, disk.tombstones, ops, at)
    watch(window.base, persist, disk.fields, merged.fields)
    const next = encode({ fields: merged.fields, tombstones: merged.tombstones })
    if (next !== device.disk) { device.disk = next; writes += 1 }
    absorb(device, window, persist, decode(device.disk).fields)
  }
  const sync = (device) => {
    if (device.disk === server) { device.synced = server; return }
    if (device.disk === device.synced) { device.disk = server; device.synced = server; return }
    if (server === device.synced) { server = device.disk; device.synced = server; writes += 1; return }
    const merged = mergeNoteStrict(bytes(device.synced), bytes(device.disk), bytes(server))
    if (merged) { device.disk = new TextDecoder().decode(merged); device.synced = server; if (device.disk !== server) writes += 1; return }
    copies.push(device.disk)
    device.disk = server
    device.synced = server
  }
  const edit = (device, window) => {
    if (!window.live.length) return
    const box = pick(window.live)
    const { text } = box
    const lines = text.split('\n')
    const row = Math.floor(roll() * lines.length)
    const token = () => { typed += 1; const mark = `«${pick(['ä', 'ß', '😀', '👩‍👩‍👧', 'x', '🍎'])}${typed}»`; all.add(mark); return mark }
    const chars = [...text]
    const patch = { }
    const kind = roll()
    if (kind < 0.4) {
      // Keys at the places people type at: start, end, end of a line, or anywhere (never inside another key's mark).
      const place = pick([0, chars.length, [...lines.slice(0, row + 1).join('\n')].length, Math.floor(roll() * (chars.length + 1))])
      const before = chars.slice(0, place).join('')
      if ((before.match(/«/gu) ?? []).length !== (before.match(/»/gu) ?? []).length) return
      patch.text = before + token() + chars.slice(place).join('')
    } else if (kind < 0.55) { lines.splice(row, 0, pick(['- [ ] ', '| ', '']) + token() + pick([' ', ' | 3 |'])); patch.text = lines.join('\n')
    } else if (kind < 0.7) { lines.splice(row, 1 + Math.floor(roll() * 2)); patch.text = lines.join('\n')
    } else if (kind < 0.8) { const at = lines.findIndex((entry, index) => index >= row && /^- \[[ x]\]/u.test(entry)); if (at < 0) return; lines[at] = lines[at].replace(/\[([ x])\]/u, (_all, mark) => (mark === 'x' ? '[ ]' : '[x]')); patch.text = lines.join('\n')
    } else if (kind < 0.88) { const at = lines.findIndex((entry, index) => index >= row && /^\| (eins|zwei).* \|$/u.test(entry)); if (at < 0) return; lines[at] = lines[at].replace(/ \|$/u, `${token()} |`); patch.text = lines.join('\n')
    } else if (kind < 0.95) Object.assign(patch, pick([{ x: Math.round(roll() * 700) / 1000 }, { width: 0.4 }, { color: '#c62f4a' }, { fontSize: 20 }]))
    else {
      // Deleted here: what was typed into it goes too, except by who had not seen it deleted.
      for (const mark of tokensOf(text)) deleted.add(mark)
      window.live = window.live.filter((entry) => entry !== box)
      return
    }
    if (patch.text !== undefined) { const kept = new Set(tokensOf(patch.text)); for (const mark of tokensOf(text)) if (!kept.has(mark)) deleted.add(mark) }
    window.live = window.live.map((entry) => (entry === box ? { ...box, ...patch, ...(roll() < 0.8 ? { updatedAt: time(device) } : {}) } : entry))
  }
  for (let step = 0; step < 30; step += 1) {
    const device = pick(devices)
    const window = pick(device.windows)
    const kind = roll()
    if (kind < 0.45) edit(device, window)
    else if (kind < 0.65) save(device, window)
    else if (kind < 0.8) refresh(device, window)
    else sync(device)
  }
  // The last key is typed. Everybody saves, syncs and re-reads, in any order, until nothing is written any more.
  let rounds = 0
  for (;;) {
    rounds += 1
    writes = 0
    for (const device of [...devices].sort(() => roll() - 0.5)) {
      for (const window of device.windows) save(device, window)
      sync(device)
      for (const window of [...device.windows].sort(() => roll() - 0.5)) refresh(device, window)
    }
    if (!writes && devices.every((device) => device.disk === server)) break
    assert.ok(rounds < 12, `run ${seed}: still writing after ${rounds} rounds`)
  }
  const last = decode(server).fields
  // An empty box that is not stored stays in its window until it is typed in.
  const visible = (window) => window.live.filter((box) => box.text.trim() || last.some((entry) => entry.id === box.id))
  for (const device of devices) for (const window of device.windows) assert.equal(shown(visible(window)), shown(last), `run ${seed}: a window shows something else than the file`)
  const kept = [...last.map((box) => box.text), ...copies.flatMap((copy) => decode(copy).fields.map((box) => box.text))]
  for (const text of kept) {
    assert.ok(text.isWellFormed(), `run ${seed}: half an emoji in ${JSON.stringify(text)}`)
    const marks = tokensOf(text)
    assert.equal(new Set(marks).size, marks.length, `run ${seed}: typed once, there twice: ${JSON.stringify(text)}`)
  }
  const inNote = new Set(last.flatMap((box) => tokensOf(box.text)))
  const inCopy = new Set(kept.flatMap(tokensOf))
  const result = { rounds, typed: all.size, copies: copies.length, note: 0, copy: 0, deleted: 0, overwritten: 0, lost: [] }
  for (const mark of all) {
    if (inNote.has(mark)) result.note += 1
    else if (inCopy.has(mark)) result.copy += 1
    else if (deleted.has(mark)) result.deleted += 1
    else if (overwritten.has(mark)) result.overwritten += 1
    else result.lost.push(mark)
  }
  return result
}

const series = (label, rulesOf, oldRule = false) => {
  const total = { rounds: 0, typed: 0, note: 0, copy: 0, deleted: 0, overwritten: 0, lost: 0 }
  for (let seed = 1; seed <= RUNS; seed += 1) {
    const result = simulate(seed, rulesOf(seed))
    if (!oldRule) assert.deepEqual(result.lost, [], `${label}, run ${seed}: typed text is gone though nobody deleted or overwrote it`)
    total.rounds = Math.max(total.rounds, result.rounds)
    for (const key of ['typed', 'note', 'copy', 'deleted', 'overwritten']) total[key] += result[key]
    total.lost += result.lost.length
  }
  assert.equal(total.note + total.copy + total.deleted + total.overwritten + total.lost, total.typed)
  console.log(`ok  ${label}: ${RUNS} runs, at rest after at most ${total.rounds} rounds. ${total.typed} inputs: ${total.note} in the note, ${total.copy} only in a conflict copy, ${total.deleted} deleted by a later edit, ${total.overwritten} at a place both sides changed (newer edit won), ${total.lost} gone without a reason`)
  return total
}

try {
  // The rule alone: the same answer from both sides, and again from the answer.
  const roll = random(7)
  const marks = ['ä', '😀', 'x', '\n', '🍎', '| ', '- [ ] ']
  let joined = 0
  for (let run = 0; run < RUNS * 5; run += 1) {
    const change = () => { const chars = [...TEXT]; const at = Math.floor(roll() * (chars.length + 1)); chars.splice(at, Math.floor(roll() * 6), ...Array.from({ length: Math.floor(roll() * 4) }, () => marks[Math.floor(roll() * marks.length)])); return chars.join('') }
    const [here, there] = [change(), change()]
    const both = now.mergeNoteTextFieldTexts(TEXT, here, there)
    assert.equal(both, now.mergeNoteTextFieldTexts(TEXT, there, here))
    if (both === null) continue
    joined += 1
    assert.ok(both.isWellFormed(), JSON.stringify([here, there, both]))
    assert.equal(both.length - TEXT.length, here.length - TEXT.length + there.length - TEXT.length, 'both edits in full')
  }
  assert.ok(joined > RUNS)
  console.log(`ok  the joined text does not depend on the side (${joined} of ${RUNS * 5} pairs of edits joined)`)
  assert.equal(now.mergeNoteTextFieldTexts('ab', 'aXb', 'aYb'), null, 'two inputs at one place are not joined')
  assert.equal(now.mergeNoteTextFieldTexts('x'.repeat(7999), `a${'x'.repeat(7999)}`, `${'x'.repeat(7999)}b`), null, 'a joined text that would be cut is not made')
  const one = { id: 'a', page: 1, x: 0, y: 0, width: 0.3, fontSize: 16, text: 'neu A\n\nEnde', updatedAt: 5 }
  const two = { ...one, text: 'Anfang\n\nneu B', updatedAt: 9 }
  assert.equal(now.mergeNoteTextFields([], [one], [two])[0].text, two.text, 'without the common text the newer edit wins')
  assert.equal(now.applyNoteTextFieldOps([two], [], { upserts: [one], deletes: [] }, 100).fields[0].text, two.text)
  console.log('ok  without the common text nothing is joined')

  const devices = (seed) => 2 + (seed % 2)
  const fresh = series('all devices with this version', (seed) => Array.from({ length: devices(seed) }, () => now))
  const before = series('all devices with the old rule', (seed) => Array.from({ length: devices(seed) }, () => old), true)
  const mixed = series('one device with this version beside the old rule', (seed) => Array.from({ length: devices(seed) }, (_, index) => (index ? old : now)), true)
  assert.ok(fresh.overwritten < before.overwritten, 'less is overwritten than with the old rule')
  assert.ok(mixed.overwritten + mixed.lost <= before.overwritten + before.lost, 'an old device beside a new one loses no more than two old ones')
} finally { await vite.close() }
console.log('note text field convergence: ok')
process.exit(0)

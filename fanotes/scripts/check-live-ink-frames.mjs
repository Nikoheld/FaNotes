// The strokes of a live note are fractions of a page, and a page that grows moves every fraction, on each device at another
// moment. A device that joins again (the app restarted, the note opened again) must know its own strokes in the document:
// main took them for new ones and every stroke was there twice, on all devices and in all files (2026-12-23).
// Two devices with a board that moves its points in place when its page grows (as DrawingBoard does), a file that rounds, and
// an app from before the page was written down. Runs on the older liveInk.ts too, where it shows the fault.
import assert from 'node:assert/strict'
import { createServer } from 'vite'
import * as Y from 'yjs'

globalThis.window = Object.assign(Object.create(null), { setTimeout, clearTimeout, addEventListener: () => undefined, removeEventListener: () => undefined, fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' } })
const vite = await createServer({ appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const { LiveInk } = await vite.ssrLoadModule('/src/lib/collab/liveInk.ts')
const { LiveInk: OldLiveInk } = await vite.ssrLoadModule('/scripts/fixtures/liveInk-2026.12.1.ts')
const problems = []
const test = async (name, body) => { try { await body(); console.log(`PASS  ${name}`) } catch (error) { problems.push(name); console.log(`FAIL  ${name}: ${String(error.message).split('\n')[0]}`) } }

let seed = Number(process.env.SEED) || 7
const random = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
let clock = 5000
const page = (h = 1273, w = 1154) => ({ w, h, ox: 0, oy: 0 })
/** A pen stroke given in px of the paper; `timed: false` as in an old note or an import. */
const pen = (frame, x, y, { timed = true, points = 18, ...more } = {}) => {
  const [a, b, c] = [6 + random() * 14, 4 + random() * 10, random() * 6]
  clock += 300 + Math.round(random() * 500)
  return { color: '#112233', baseWidth: 3, ...more, points: Array.from({ length: points }, (_, k) => ({ x: (x + frame.ox + k * 1.6 + Math.sin(k / 2 + c) * a / 3) / frame.w, y: (y + frame.oy + Math.cos(k / 3 + c) * a + (k % 4) * b / 5) / frame.h, pressure: 0.4, t: timed ? clock + k * 8.33 : 0 })) }
}
const line = (frame, x, y, length = 120) => ({ color: '#112233', baseWidth: 2, points: [{ x: x / frame.w, y: y / frame.h, pressure: 0.5, t: 0 }, { x: (x + length) / frame.w, y: y / frame.h, pressure: 0.5, t: 0 }] })

/** The document of a live note; updates go to every device that is there. */
class Room {
  doc = new Y.Doc()
  devices = new Set()
}
class Device {
  /** `old`: the app of v2026.12.1 and v2026.12.2-beta.4, which does not say which page a stroke belongs to. */
  constructor(room, frame, { old = false } = {}) { Object.assign(this, { room, frame: { ...frame }, old, strokes: [], file: null, ink: null }) }
  /** The page grows (at the right, below, or with new paper at the left and the top): the points move in place, nobody is told. */
  grow({ w = this.frame.w, h = this.frame.h, padX = 0, padY = 0 }) {
    const before = this.frame
    this.frame = { w: w + padX, h: h + padY, ox: before.ox + padX, oy: before.oy + padY }
    for (const stroke of this.strokes) for (const point of stroke.points) {
      point.x = (point.x * before.w + padX) / this.frame.w
      point.y = (point.y * before.h + padY) / this.frame.h
    }
  }
  /** What a file keeps: no ids of the document, positions rounded, a whole-pixel page box. */
  save(change = (strokes) => strokes) {
    const round = (value) => Math.round(value * 65535) / 65535
    const { __j: _j, ...box } = { ...this.frame }
    this.file = { frame: { ...box, w: Math.round(box.w), h: Math.round(box.h) }, strokes: change(this.strokes).map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, x: round(point.x), y: round(point.y) })) })) }
  }
  open(frame = this.file?.frame ?? this.frame) {
    this.frame = { ...frame }
    this.strokes = (this.file?.strokes ?? []).map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point })) }))
    this.doc = new Y.Doc()
    Y.applyUpdate(this.doc, Y.encodeStateAsUpdate(this.room.doc), 'net')
    this.send = (update, origin) => { if (origin !== 'net') { Y.applyUpdate(this.room.doc, update); for (const other of this.room.devices) if (other !== this) Y.applyUpdate(other.doc, update, 'net') } }
    this.doc.on('update', this.send)
    this.room.devices.add(this)
    const locate = (list, targets) => this.ink.locate(list, targets)
    this.ink = new (this.old ? OldLiveInk : LiveInk)(this.doc, (change) => {
      const [gone, moved] = [locate(this.strokes, change.removed), locate(this.strokes, change.replaced.map((entry) => entry.from))]
      this.strokes = [...this.strokes.filter((stroke) => !gone.has(stroke)).map((stroke) => (moved.has(stroke) ? change.replaced.find((entry) => entry.from === stroke || this.ink.idOf(entry.from) === this.ink.idOf(stroke)).to : stroke)), ...change.added]
      this.ink.acknowledge(this.strokes)
    }, undefined, this.old ? undefined : { frame: () => this.frame })
    this.strokes = this.ink.attach(this.strokes)
    this.ink.acknowledge(this.strokes)
    return this
  }
  draw(...strokes) { this.strokes.push(...strokes); this.ink.push(this.strokes); return this }
  set(strokes) { this.strokes = strokes; this.ink.push(this.strokes) }
  quit() { this.save(); this.ink.destroy(); this.doc.off('update', this.send); this.room.devices.delete(this) }
  restart() { this.quit(); return this.open() }
  /** Where the strokes lie on the paper, px. */
  spots() { return this.strokes.map(({ points: [first] }) => [first.x * this.frame.w - this.frame.ox, first.y * this.frame.h - this.frame.oy]) }
}
const pair = (frames = [page(), page()], options = [{}, {}]) => { const room = new Room(); return [new Device(room, frames[0], options[0]).open(), new Device(room, frames[1], options[1]).open()] }
const settle = () => new Promise((resolve) => setTimeout(resolve, 5))
const count = (label, devices, expected) => {
  const seen = devices.map((device) => [device.strokes.length, device.ink.size])
  assert.ok(seen.flat().every((value) => value === expected), `${label}: ${expected} expected, on the board and in the document ${JSON.stringify(seen)}`)
}
const near = (device, spots, limit = 1.2) => {
  const left = device.spots()
  for (const spot of spots) { const at = left.findIndex((other) => Math.hypot(other[0] - spot[0], other[1] - spot[1]) <= limit); assert.ok(at >= 0, `a stroke at ${spot.map(Math.round)} is not there: ${JSON.stringify(left.map((item) => item.map(Math.round)))}`); left.splice(at, 1) }
}
/** With an older app in the note its strokes can still be there twice after it started again. None is lost, and all are where they were. */
const kept = (label, devices, spots, least) => {
  const seen = devices.map((device) => [device.strokes.length, device.ink.size])
  assert.ok(new Set(seen.flat()).size === 1 && seen[0][0] >= least, `${label}: at least ${least} expected, the same on all, on the board and in the document ${JSON.stringify(seen)}`)
  for (const device of devices) if (!device.old) near(device, spots)
}
const both = (a, b) => { a.draw(...[0, 1, 2, 3].map((k) => pen(a.frame, 200 + k * 60, 300 + k * 90))); b.draw(...[0, 1, 2].map((k) => pen(b.frame, 700 + k * 40, 340 + k * 120))) }

await test('the page grew after the strokes were written, the owner starts again: every stroke once, at its place', async () => {
  const [a, b] = pair(); both(a, b)
  a.grow({ h: 1384 }); b.grow({ h: 1384 })
  const spots = a.spots()
  a.restart(); await settle()
  count('strokes', [a, b], 7); near(a, spots); near(b, spots)
  b.restart(); a.restart(); await settle()
  count('strokes after both started again', [a, b], 7); near(b, spots)
})
await test('it grew several times, in between more was written', async () => {
  const [a, b] = pair(); const spots = []
  for (const h of [1273, 1384, 1500, 1812]) { a.grow({ h }); if (h !== 1500) b.grow({ h }); both(a, b) }
  spots.push(...a.spots())
  a.restart(); b.restart(); await settle()
  count('strokes', [a, b], 28); near(a, spots); near(b, spots)
})
await test('it grew at the top and at the side', async () => {
  const [a, b] = pair(); both(a, b); a.grow({ h: 1300, padX: 80, padY: 120 }); const spots = a.spots()
  a.draw(pen(a.frame, 20, -60)); spots.push(a.spots().at(-1))
  a.restart(); await settle(); count('strokes', [a, b], 8); near(a, spots); near(b, spots)
})
await test('two windows of another width: a stroke lies at the same place of the paper on both', async () => {
  const [a, b] = pair([page(1273, 1154), page(1500, 1420)]); both(a, b)
  near(b, a.spots(), 0.1); a.restart(); b.restart(); await settle(); count('strokes', [a, b], 7); near(a, b.spots())
})
await test('a document written by older apps (no page in it): the owner updates and starts again', async () => {
  const [a, b] = pair(undefined, [{ old: true }, { old: true }]); both(a, b)
  a.grow({ h: 1384 }); const spots = a.spots()
  a.quit(); a.old = false; a.open(); await settle()
  count('strokes', [a, b], 7); near(a, spots)
  a.restart(); await settle(); count('strokes', [a, b], 7); near(a, spots)
})
await test('an old note: no ids, no times, dots and ruler lines too', async () => {
  const [a, b] = pair(undefined, [{ old: true }, { old: true }])
  a.draw(...Array.from({ length: 9 }, (_, k) => pen(a.frame, 150 + (k % 3) * 200, 200 + k * 95, { timed: false })), line(a.frame, 200, 400), line(a.frame, 200, 700), pen(a.frame, 500, 500, { timed: false, points: 1 }))
  a.grow({ h: 1400 }); const spots = a.spots(); a.quit(); a.old = false; a.open(); await settle()
  count('strokes', [a, b], 12); near(a, spots)
})
await test('a file saved squeezed (the page box of another height)', async () => {
  const [a, b] = pair(); both(a, b); a.quit()
  a.file.frame.h = 1100
  a.open(); await settle(); count('strokes', [a, b], 7)
})
await test('the tablet saved the file: its page is taller, its strokes have ids', async () => {
  const [a, b] = pair(); both(a, b); a.quit()
  const { frame, strokes } = a.file
  const scale = frame.h / 1700
  a.file = { frame: { ...frame, h: 1700 }, strokes: [...strokes.map((stroke, index) => ({ ...stroke, id: `tab-${index}`, points: stroke.points.map((point) => ({ ...point, y: point.y * scale })) })), { ...pen(page(1700), 300, 1500), id: 'tab-new' }] }
  a.open(); await settle(); count('strokes', [a, b], 8); a.restart(); await settle(); count('strokes', [a, b], 8)
})
await test('a stroke drawn twice stays twice, also when the page grew', async () => {
  const [a, b] = pair(); const stroke = pen(a.frame, 300, 400)
  const copy = (dx, dy) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, x: point.x + dx / a.frame.w, y: point.y + dy / a.frame.h })) })
  a.draw({ ...stroke, points: stroke.points.map((point) => ({ ...point })) }, copy(0, 0), copy(90, 0), copy(0, 60)); a.grow({ h: 1384 }); const spots = a.spots()
  a.restart(); await settle(); count('strokes', [a, b], 4); near(a, spots); near(b, spots)
  // One more copy made while the app was away from the note.
  a.quit(); const extra = a.file.strokes[0]; a.file.strokes.push({ ...extra, points: extra.points.map((point) => ({ ...point, x: point.x + 0.2 })) })
  a.open(); await settle(); count('strokes', [a, b], 5)
  // The document has one of two equal strokes.
  a.quit(); a.file.strokes.push({ ...extra, points: extra.points.map((point) => ({ ...point })) }); a.open(); await settle(); count('strokes', [a, b], 6)
})
await test('erased by the other one while the app was closed, the page has grown there: it stays erased', async () => {
  const [a, b] = pair(); both(a, b); a.quit(); b.grow({ h: 1500 })
  b.set(b.strokes.filter((_stroke, index) => index !== 2)); a.open(); await settle()
  count('strokes', [a, b], 6)
})
await test('moved by the other one while the app was closed: the new place counts', async () => {
  const [a, b] = pair(); both(a, b); a.quit(); b.grow({ h: 1500 })
  b.set(b.strokes.map((stroke, index) => (index ? stroke : { ...stroke, points: stroke.points.map((point) => ({ ...point, x: point.x + 0.1 })) }))); const spots = b.spots()
  a.open(); await settle(); count('strokes', [a, b], 7); near(a, spots)
})
await test('written while the app was closed: joins, nothing else does', async () => {
  const [a, b] = pair(); both(a, b); a.grow({ h: 1384 }); a.quit()
  a.file.strokes.push(pen(a.file.frame, 100, 1200)); a.open(); await settle(); count('strokes', [a, b], 8)
})
await test('a page that only grew writes nothing into the document', async () => {
  const [a, b] = pair(); both(a, b); let bytes = 0
  a.grow({ h: 1384 }); a.doc.on('update', (update) => { bytes += update.length })
  a.set(a.strokes.map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point })) }))); await settle()
  assert.equal(bytes, 0); void b
})
await test('the friend has an older app: the owner starts again', async () => {
  const [a, b] = pair(undefined, [{}, { old: true }]); both(a, b); a.grow({ h: 1384 }); b.grow({ h: 1500 }); const spots = a.spots()
  a.restart(); await settle(); count('strokes', [a, b], 7); near(a, spots)
  b.draw(pen(b.frame, 100, 900)); a.draw(pen(a.frame, 120, 960)); await settle(); count('strokes', [a, b], 9)
  const all = a.spots(); a.restart(); b.restart(); await settle(); kept('after both started again', [a, b], all, 9)
  const now = a.strokes.length; a.restart(); a.restart(); await settle(); count('the owner starts twice more', [a, b], now)
})
await test('the friend has an older app and starts it again: nothing is lost or moved', async () => {
  const [a, b] = pair(undefined, [{}, { old: true }]); both(a, b); a.grow({ h: 1384 }); b.grow({ h: 1500 }); const spots = a.spots()
  b.restart(); await settle(); kept('strokes', [a, b], spots, 7)
  const now = a.strokes.length; b.draw(pen(b.frame, 100, 900)); a.draw(pen(a.frame, 120, 960)); await settle(); count('strokes', [a, b], now + 2)
  a.restart(); await settle(); count('the owner started again', [a, b], now + 2); near(a, spots)
})
await test('the friend with an older app starts while the owner is away', async () => {
  const [a, b] = pair(undefined, [{}, { old: true }]); both(a, b); a.grow({ h: 1384 }); b.grow({ h: 1500 }); const spots = a.spots()
  a.quit(); b.restart(); a.open(); await settle(); kept('strokes', [a, b], spots, 7)
})
await test('a word the friend copied with an older app, away from the note, is not taken for a second page', async () => {
  const [a, b] = pair(undefined, [{}, { old: true }]); both(a, b); b.quit()
  const word = b.file.strokes.slice(0, 4).map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, x: point.x + 0.12, y: point.y + 0.05 })) }))
  b.file.strokes.push(...word); b.open(); await settle(); count('strokes', [a, b], 11)
})
await test('and a word it copied straight down or across, or a single stroke, neither', async () => {
  for (const [dx, dy, from, to] of [[0, 0.05, 0, 4], [0.1, 0, 0, 4], [0, 0.03, 4, 7], [0, 0.2, 2, 3]]) {
    const [a, b] = pair(undefined, [{}, { old: true }]); both(a, b); b.quit()
    b.file.strokes.push(...b.file.strokes.slice(from, to).map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, x: point.x + dx, y: point.y + dy })) })))
    b.open(); await settle(); count(`${dx} ${dy}`, [a, b], 7 + to - from); a.restart(); await settle(); count(`${dx} ${dy}, the owner started again`, [a, b], 7 + to - from)
  }
})
await test('two older apps doubled the note before: the updated app neither adds nor removes any', async () => {
  const [a, b] = pair(undefined, [{ old: true }, { old: true }]); both(a, b); a.grow({ h: 1384 }); b.grow({ h: 1384 })
  a.restart(); await settle(); assert.equal(a.strokes.length, 14); b.quit(); a.quit(); a.old = false; b.old = false
  a.open(); b.open(); await settle(); count('strokes', [a, b], 14); a.grow({ h: 1500 }); a.restart(); b.restart(); await settle(); count('strokes', [a, b], 14)
})
await test('an older friend starts again and again while the page grows: nothing is lost or moved', async () => {
  const [a, b] = pair(undefined, [{}, { old: true }]); let least = 0
  for (const h of [1384, 1500, 1700, 1812]) { both(a, b); least += 7; b.grow({ h }); if (h !== 1500) a.grow({ h }); const spots = a.spots(); b.restart(); await settle(); if (h === 1700) { a.restart(); await settle() } kept(`at ${h}`, [a, b], spots, least) }
})
await test('a friend who only opens the note writes nothing, and has every stroke once', async () => {
  const [a, b] = pair(undefined, [{ old: true }, {}]); a.draw(...[0, 1, 2, 3, 4].map((k) => pen(a.frame, 200 + k * 90, 300 + k * 90)))
  b.grow({ h: 1384 }); b.quit(); let bytes = 0; a.doc.on('update', (update) => { bytes += update.length })
  b.open(); await settle(); assert.equal(bytes, 0); count('strokes', [a, b], 5)
  b.quit(); a.grow({ h: 1500 }); a.restart(); await settle(); const now = a.strokes.length; bytes = 0; a.doc.on('update', (update) => { bytes += update.length }); b.open(); await settle(); assert.equal(bytes, 0); assert.equal(b.strokes.length, now)
})
await test('a PDF note: the sheet gets wider around its pages', async () => {
  const pdf = (w, h) => ({ w, h, ox: (w - 794) / 2, oy: 0, pdf: [794, 40, 24, 1] })
  const [a, b] = pair([pdf(1154, 2300), pdf(1400, 2300)]); const at = (device) => device.draw(...[0, 1, 2, 3].map((k) => pen(device.frame, 100 + k * 90, 300 + k * 400)))
  at(a); at(b); const spots = a.spots(); near(b, spots); a.restart(); b.restart(); await settle(); count('strokes', [a, b], 8); near(a, spots); near(b, spots)
})
// ── A stroke somebody changed while the other one was away: the document has the newer one, whatever app changed it ──
const change = {
  move: (stroke, frame) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, x: point.x + 60 / frame.w, y: point.y + 150 / frame.h })) }),
  resize: ({ points: [first], ...stroke }, frame, points) => ({ ...stroke, points: points.map((point) => ({ ...point, x: first.x + (point.x - first.x) * 1.4, y: first.y + (point.y - first.y) * 1.4 })) }),
  rotate: ({ points: [first], ...stroke }, frame, points) => ({ ...stroke, points: points.map((point) => ({ ...point, x: first.x - (point.y - first.y) * frame.h / frame.w, y: first.y + (point.x - first.x) * frame.w / frame.h })) }),
  recolour: (stroke) => ({ ...stroke, color: '#cc0000', points: stroke.points.map((point) => ({ ...point })) }),
}
const onPaper = ({ points }, frame) => points.map((point) => [point.x * frame.w - frame.ox, point.y * frame.h - frame.oy])
const alike = (device, stroke, frame) => { const spots = onPaper(stroke, frame); return device.strokes.filter((other) => other.color === stroke.color && other.points.length === spots.length && onPaper(other, device.frame).every(([x, y], k) => Math.hypot(x - spots[k][0], y - spots[k][1]) < 2)).length }
for (const [name, options] of [['a friend with this app', [{}, {}]], ['a friend with an older app', [{}, { old: true }]], ['a friend with an older app, the owner updated meanwhile', [{ old: true }, { old: true }]]]) {
  await test(`${name} moves, resizes, turns or recolours a stroke while the owner is away: that counts`, async () => {
    for (const [what, make] of Object.entries(change)) for (const h of [0, 1384]) for (const index of [1, 5]) {
      const [a, b] = pair(undefined, options); both(a, b); await settle()
      // Index 1 is a stroke of the owner, 5 one of the friend itself.
      const at = b.strokes.findIndex((stroke) => Math.abs(b.spots()[b.strokes.indexOf(stroke)][1] - a.spots()[index][1]) < 1 && stroke.points[0].t === a.strokes[index].points[0].t)
      assert.ok(at >= 0)
      if (h) { a.grow({ h }); b.grow({ h }) }
      a.quit(); a.old = false
      b.set(b.strokes.map((stroke, k) => (k === at ? make(stroke, b.frame, stroke.points) : stroke)))
      const [wanted, frame] = [{ ...b.strokes[at], points: b.strokes[at].points.map((point) => ({ ...point })) }, { ...b.frame }]
      a.open(); await settle()
      const label = `${what}${h ? ', the page grew' : ''}, stroke ${index}`
      count(label, [a, b], 7)
      assert.deepEqual([alike(a, wanted, frame), alike(b, wanted, frame)], [1, 1], `${label}: the change is on both`)
      a.restart(); b.restart(); await settle(); assert.ok(alike(a, wanted, frame) >= 1 && alike(b, wanted, frame) >= 1, `${label}: still after both started again`)
    }
  })
}
await test('a smaller or larger copy a friend made away from the note is no second page: every stroke stays', async () => {
  for (const old of [false, true]) for (const scale of [0.7, 0.8, 1.05, 1.3]) for (const [some, from] of [[2, 0], [3, 0], [4, 0], [7, 0], [3, 4]]) {
    const [a, b] = pair(undefined, [{}, { old }]); both(a, b); await settle(); b.quit()
    b.file.strokes.push(...b.file.strokes.slice(from, from + some).map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, x: 0.15 + (point.x - 0.15) * scale, y: 0.2 + (point.y - 0.2) * scale })) })))
    b.open(); await settle(); const label = `${some} of 7 at ${scale}, ${old ? 'older' : 'this'} app`; count(label, [a, b], 7 + some)
    const spots = a.spots(); a.restart(); await settle(); count(`${label}, the owner started again`, [a, b], 7 + some); near(a, spots)
  }
})
await test('both copied the same word while one was away: every copy stays, and a copy that was moved meanwhile is there once', async () => {
  const copyOf = (list, frame, dx, dy) => list.map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, x: point.x + dx / frame.w, y: point.y + dy / frame.h })) }))
  for (const old of [false, true]) for (const timed of [true, false]) {
    const [a, b] = pair(undefined, [{}, { old }]); a.draw(...[0, 1, 2, 3].map((k) => pen(a.frame, 200 + k * 60, 300 + k * 90, { timed }))); await settle(); a.quit()
    a.file.strokes.push(...copyOf(a.file.strokes.slice(0, 3), a.file.frame, 54, 0)); b.draw(...copyOf(b.strokes.slice(0, 2), b.frame, 0, 30))
    const label = `${old ? 'older' : 'this'} app, ${timed ? 'timed' : 'no times'}`
    const spots = [...b.spots(), ...a.file.strokes.slice(4).map(({ points: [first] }) => [first.x * a.file.frame.w, first.y * a.file.frame.h])]
    a.open(); await settle(); count(label, [a, b], 9); near(a, spots)
  }
  const [a, b] = pair(); both(a, b); a.draw(...copyOf(a.strokes.slice(0, 3), a.frame, 54, 0)); await settle(); a.quit()
  b.set(b.strokes.map((stroke, k) => (k === 8 ? copyOf([stroke], b.frame, 40, 25)[0] : stroke))); const spots = b.spots()
  a.open(); await settle(); count('a moved copy', [a, b], 10); near(a, spots); a.restart(); b.restart(); await settle(); count('after both started again', [a, b], 10); near(b, spots)
})
/** What the beautifier does: each point a little elsewhere, the same moments. */
const neater = (device, stroke) => ({ ...stroke, points: stroke.points.map((point, k) => ({ ...point, x: point.x + Math.sin(k) * 1.4 / device.frame.w, y: point.y + Math.cos(k * 1.7) * 1.8 / device.frame.h })) })
await test('strokes made neater after the document got them, and the page grew', async () => {
  const [a, b] = pair(); both(a, b); a.grow({ h: 1384 }); a.quit()
  a.file.strokes = a.file.strokes.map((stroke) => neater(a.file, stroke)); a.open(); await settle(); count('strokes', [a, b], 7)
})
await test('changed or erased here, and a stroke of the other one arrives before that is sent', async () => {
  const [a, b] = pair(); both(a, b)
  a.strokes = a.strokes.map((stroke, index) => (index === 1 ? neater(a, stroke) : stroke)); const spots = a.spots()
  b.draw(pen(b.frame, 100, 100)); a.ink.push(a.strokes); await settle(); count('strokes', [a, b], 8); near(b, spots)
  a.strokes = a.strokes.filter((_stroke, index) => index !== 2)
  b.draw(pen(b.frame, 100, 200)); a.ink.push(a.strokes); await settle(); count('one erased, one new', [a, b], 8)
  a.strokes.push(pen(a.frame, 500, 90)); b.draw(pen(b.frame, 100, 300)); a.ink.push(a.strokes); await settle(); count('two new', [a, b], 10)
})
await test('one shape many times, a page of copies', async () => {
  for (const timed of [true, false]) {
    const [a, b] = pair(undefined, [{ old: true }, { old: true }]); const stroke = pen(a.frame, 0, 0, { timed })
    a.draw(...Array.from({ length: 30 }, (_, k) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, x: point.x + (100 + (k % 5) * 90) / a.frame.w, y: point.y + (90 + Math.floor(k / 5) * 100) / a.frame.h })) })))
    a.grow({ h: 1450 }); const spots = a.spots(); a.quit(); a.old = false; a.open(); await settle(); count('strokes', [a, b], 30); near(a, spots)
  }
})
await test('ruler lines at equal distances, an old note', async () => {
  const [a, b] = pair(undefined, [{ old: true }, { old: true }]); a.draw(...Array.from({ length: 12 }, (_, k) => line(a.frame, 200, 100 + k * 100, 700)), pen(a.frame, 300, 500, { timed: false }), pen(a.frame, 300, 800, { timed: false }))
  a.grow({ h: 1400.3 }); const spots = a.spots(); a.quit(); a.old = false; a.open(); await settle(); count('strokes', [a, b], 14); near(a, spots)
})
await test('a big note joins quickly', async () => {
  const [a, b] = pair(undefined, [{ old: true }, {}]); const many = Array.from({ length: 6000 }, (_, k) => pen(a.frame, 60 + (k % 50) * 20, 40 + Math.floor(k / 50) * 10, { timed: k % 3 > 0 }))
  a.draw(...many); a.grow({ h: 1500 }); a.quit(); b.quit(); a.old = false; const cpu = () => { const { user, system } = process.cpuUsage(); return (user + system) / 1000 }; const start = cpu(); a.open(); const took = cpu() - start; b.file = null; b.open(); await settle()
  count('strokes', [a, b], 6000); assert.ok(took < 9000, `${Math.round(took)} ms`); console.log(`      ${Math.round(took)} ms of work for 6000 strokes`)
})
// An erased or moved stroke is known by its drawing (place and pen times, or the exact points), never by the place alone.
await test('erased by the friend and written anew at the same spot away from the note: the new one stays, a dot too', async () => {
  for (const old of [false, true]) for (const timed of [true, false]) for (const [what, points] of [['a dot', () => 1], ['2 to 4 points', () => 2 + Math.floor(random() * 3)], ['a letter', () => 12 + Math.floor(random() * 28)]]) for (const jitter of [1, 2, 5]) {
    // An older app only marks where a stroke begins; for letters that counts as before, see the next test.
    if (old && what === 'a letter') continue
    let lost = 0
    for (let run = 0; run < 40; run += 1) {
      const [a, b] = pair(undefined, [{}, { old }]); const at = [100 + random() * 900, 100 + random() * 1000]
      a.draw(pen(a.frame, 60, 60), pen(a.frame, ...at, { points: points(), timed })); a.quit(); b.set(b.strokes.slice(0, 1))
      a.file.strokes = [a.file.strokes[0], pen(a.file.frame, at[0] + (random() * 2 - 1) * jitter, at[1] + (random() * 2 - 1) * jitter, { points: points(), timed })]
      a.open(); if (a.strokes.length !== 2 || b.strokes.length !== 2) lost += 1
      a.ink.destroy(); b.ink.destroy()
    }
    assert.equal(lost, 0, `${what} within ${jitter} px, ${timed ? 'timed' : 'no times'}, ${old ? 'older' : 'this'} app: ${lost} of 40 lost`)
  }
})
await test('erased by a friend with an older app while the note was closed: stays erased; 500 letters written anew within 2 and 5 px stay', async () => {
  for (const [mine, theirs] of [[false, true], [false, false], [true, true]]) for (const timed of [true, false]) {
    const [a, b] = pair(undefined, [{ old: mine }, { old: theirs }]); a.draw(...[0, 1, 2, 3, 4, 5, 6].map((k) => pen(a.frame, 200 + k * 60, 300 + k * 90, { timed }))); await settle()
    a.quit(); b.set(b.strokes.slice(0, 3)); await settle(); a.open(); await settle(); count(`4 of 7 erased, ${theirs ? 'older' : 'this'} app, ${timed ? 'timed' : 'no times'}`, [a, b], 3)
  }
  const before = seed; let lost = 0
  for (const jitter of [2, 5]) for (let run = 0; run < 250; run += 1) {
    seed = run * 977 + 5; const points = () => 12 + Math.floor(random() * 28)
    const [a, b] = pair(undefined, [{}, { old: true }]); const at = [100 + random() * 900, 100 + random() * 1000]
    a.draw(pen(a.frame, 60, 60)); a.draw(pen(a.frame, ...at, { points: points() })); a.quit(); b.set(b.strokes.slice(0, 1))
    a.file.strokes = [a.file.strokes[0], pen(a.file.frame, at[0] + (random() * 2 - 1) * jitter, at[1] + (random() * 2 - 1) * jitter, { points: points() })]
    a.open(); if (a.strokes.length !== 2) lost += 1
    a.ink.destroy(); b.ink.destroy()
  }
  seed = before; assert.equal(lost, 0, `${lost} of 500 letters lost`)
})
await test('a copied word moved, then put at its old place again away from the note: all stay; a file from before the move adds nothing', async () => {
  const copyOf = (stroke, frame, dx, dy) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, x: point.x + dx / frame.w, y: point.y + dy / frame.h })) })
  for (const old of [false, true]) for (const timed of [true, false]) for (const again of [true, false]) {
    const [a, b] = pair(undefined, [{}, { old }]); a.draw(pen(a.frame, 300, 300, { timed })); await settle(); a.draw(copyOf(a.strokes[0], a.frame, 24, 24)); await settle()
    if (!again) b.quit()
    a.set([a.strokes[0], copyOf(a.strokes[1], a.frame, 200, 90)]); await settle(); const label = `${old ? 'older' : 'this'} app, ${timed ? 'timed' : 'no times'}`
    if (again) { a.quit(); a.file.strokes.push(copyOf(a.file.strokes[0], a.file.frame, 24, 24)); a.open(); await settle(); count(`${label}, put there again`, [a, b], 3) }
    else if (timed && !old) { b.open(); await settle(); count(`${label}, the file from before`, [a, b], 2) }
  }
})
await test('one of two copies erased: the file has more of them than the document, so nothing is dropped; a single stroke stays erased', async () => {
  const copyOf = (stroke, frame, dx, dy) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, x: point.x + dx / frame.w, y: point.y + dy / frame.h })) })
  const [a, b] = pair(); a.draw(pen(a.frame, 300, 300)); await settle(); a.draw(copyOf(a.strokes[0], a.frame, 24, 24)); await settle()
  a.set(a.strokes.slice(0, 1)); await settle(); a.quit(); a.file.strokes.push(copyOf(a.file.strokes[0], a.file.frame, 24, 24)); a.open(); await settle(); count('put there again', [a, b], 2)
  for (const timed of [true, false]) {
    const [c, d] = pair(); c.draw(pen(c.frame, 300, 300, { timed }), pen(c.frame, 500, 300, { timed })); await settle(); d.quit()
    c.set(c.strokes.slice(0, 1)); d.open(); await settle(); count(`one erased, ${timed ? 'timed' : 'no times'}`, [c, d], 1)
  }
})
// A file keeps a position as one of 65535 steps of the page: at 145,200 px that is 2.2 px, more than any fixed tolerance.
await test('a very tall page: every stroke once after each app started again, also when the page grew, and what was erased stays away', async () => {
  for (const [from, to] of [[60_500, 61_000], [145_200, 145_200], [145_200, 145_900], [145_200, 152_000]]) for (const old of [false, true]) for (const timed of [true, false]) {
    const [a, b] = pair([page(from), page(from)], [{ old }, { old }]); const label = `${from} to ${to} px, ${old ? 'a document of the older app' : 'this app'}, ${timed ? 'timed' : 'no times'}`
    a.draw(...Array.from({ length: 300 }, (_, k) => pen(a.frame, 60 + (k % 6) * 170 + random() * 40, 50 + Math.floor(k / 6) * (from - 200) / 50 + random() * 60, { timed })))
    await settle(); a.grow({ h: to }); const spots = a.spots(); a.quit(); b.quit(); a.old = false; b.old = false
    a.open(); b.open(); await settle(); count(label, [a, b], 300); near(a, spots, 5); near(b, spots, 5)
    a.restart(); b.restart(); await settle(); count(`${label}, once more`, [a, b], 300); near(a, spots, 5)
    // One more written and one erased while the other app was closed, whose file still has the erased one.
    b.quit(); const gone = a.spots()[150]; a.set(a.strokes.filter((_stroke, index) => index !== 150)); a.draw(pen(a.frame, 1000, 500, { timed }))
    b.open(); await settle(); a.restart(); await settle(); count(`${label}, one erased and one new`, [a, b], 300)
    assert.ok(!b.spots().some((spot) => Math.hypot(spot[0] - gone[0], spot[1] - gone[1]) < 5), `${label}: the erased stroke is back`)
  }
})
await vite.close()
if (problems.length) { console.error(`live ink frames: ${problems.length} failed`); process.exit(1) }
console.log('live ink frames ok')
process.exit(0)

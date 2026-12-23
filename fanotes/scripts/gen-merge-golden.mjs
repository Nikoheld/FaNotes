// Golden merge cases shared by the desktop and the Android sync client (2026-12-08 hunt).
// The desktop `mergeNoteStrict` (src/lib/sync/autoMerge.ts) is the reference: this script runs it over a list of
// cases and writes input and result of each to fanotes/scripts/fixtures/merge-golden.json. The Kotlin port
// (android/core/.../sync/AutoMerge.kt) must give the identical bytes, and must refuse (null) exactly where the desktop
// refuses. The text boxes of an open note have their own cases (lib/text-box-golden.mjs, text-box-merge-golden.json).
// `node scripts/gen-merge-golden.mjs --check` fails when the file is out of date.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { textBoxGoldenCases } from './lib/text-box-golden.mjs'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const target = fileURLToPath(new URL('./fixtures/merge-golden.json', import.meta.url))
const archiveTarget = fileURLToPath(new URL('./fixtures/fanote-merge-golden.json', import.meta.url))
const textBoxTarget = fileURLToPath(new URL('./fixtures/text-box-merge-golden.json', import.meta.url))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const merge = await vite.ssrLoadModule('/src/lib/sync/autoMerge.ts')
const famd = await vite.ssrLoadModule('/src/lib/famd.ts')
const fanote = await vite.ssrLoadModule('/src/lib/fanote/index.ts')
const fanoteMerge = await vite.ssrLoadModule('/src/lib/sync/fanoteMerge.ts')

const enc = new TextEncoder()
const dec = new TextDecoder()
const stamp = (n) => `2026-12-0${n}T10:00:00.000Z`
const stroke = (n, extra = {}) => ({ tool: 'pen', color: '#1b1b1b', width: 2, points: [{ x: n / 100, y: 0.25, t: 0, p: 0.5 }, { x: n / 100 + 0.01, y: 0.3, t: 8, p: 0.5 }], ...extra })
const ink = (strokes, extra = {}) => ({ strokes, sourceWidth: 1000, sourceHeight: 1400, updatedAt: stamp(1), ...extra })
const doc = (md, payload = {}, encoding = 'v1') => famd.serializeFamd(md, { schema: 'fanotes-famd-v1', updatedAt: stamp(1), ink: null, worksheets: [], ...payload }, encoding)
const box = (id, text, at = 1) => ({ id, page: 0, x: 0.1, y: 0.1, w: 0.3, h: 0.1, text, updatedAt: at })
const callout = (id, num, page, ly, lx) => ({ id, kind: 'callout', num, page, ly, lx, text: id, color: '#c00' })
const lines = (...items) => items.map((item) => `${item}\n`).join('')

const cases = []
const add = (name, base, local, remote) => cases.push({ name, base, local, remote })

// Text
const para = lines('# Title', '', 'one', 'two', 'three', 'four', 'five', 'six', 'seven')
add('text/one side only', para, para.replace('two', 'TWO'), para)
add('text/disjoint edits', para, para.replace('two', 'TWO'), para.replace('six', 'SIX'))
add('text/same edit both sides', para, para.replace('two', 'TWO'), para.replace('two', 'TWO'))
add('text/same line edited differently', para, para.replace('two', 'a'), para.replace('two', 'b'))
add('text/adjacent edits touch', para, para.replace('two\n', 'TWO\n'), para.replace('three\n', 'THREE\n'))
add('text/one line between', para, para.replace('two\n', 'TWO\n'), para.replace('four\n', 'FOUR\n'))
add('text/insert and delete', para, para.replace('one\n', 'one\nnew\n'), para.replace('six\n', ''))
add('text/crlf lines', para.replace(/\n/g, '\r\n'), para.replace(/\n/g, '\r\n').replace('two', 'TWO'), para.replace(/\n/g, '\r\n').replace('six', 'SIX'))
add('text/no final newline', 'a\nb\nc', 'A\nb\nc', 'a\nb\nC')
add('text/empty base', '', 'x\n', 'y\n')
add('text/unicode', lines('Grüße', 'Äpfel', '日本語', 'emoji 😀', 'end'), lines('Grüße!', 'Äpfel', '日本語', 'emoji 😀', 'end'), lines('Grüße', 'Äpfel', '日本語', 'emoji 😀', 'END'))
add('text/both add at the same place', para, para.replace('two\n', 'two\nlocal 1\nlocal 2\n'), para.replace('two\n', 'two\nremote\n'))
add('text/both append at the end', para, `${para}- local\n`, `${para}- remote 1\n- remote 2\n`)
add('text/both add the same first line then differ', para, `${para}same\nlocal\n`, `${para}same\nremote\n`)
const crlf = (text) => text.replace(/\n/g, '\r\n')
add('text/line endings rewritten locally, edit on the other side', para, `\uFEFF${crlf(para)}`, para.replace('two', 'TWO'))
add('text/edit locally, line endings rewritten on the other side', para, para.replace('two', 'TWO'), crlf(para))
add('text/line endings rewritten and an edit on one side, another edit on the other refuses', para, crlf(para.replace('two', 'TWO')), para.replace('six', 'SIX'))
add('text/one side went on from the other', para, `${para}typed\n`, `${para}typed\nand more\n`)
add('text/both add around a shared last line', para, para.replace('two\n', 'two\nlocal\nshared\n'), para.replace('two\n', 'two\nremote\nshared\n'))
add('text/add next to an edited line refuses', para, para.replace('two\n', 'two\nlocal\n'), para.replace('two\n', 'TWO\n'))
add('text/add where the other deleted refuses', para, para.replace('two\n', 'two\nlocal\n'), para.replace('three\n', ''))
add('text/both append without final newline', 'a\nb', 'a\nb\nlocal', 'a\nb\nremote')
add('text/both append without final newline, crlf', 'a\r\nb', 'a\r\nb\r\nlocal', 'a\r\nb\r\nremote 1\r\nremote 2')
add('text/final newline added on one side, line appended on the other', 'a\nb', 'a\nb\n', 'a\nb\nremote')
add('text/final newline removed on one side, line appended on the other', 'a\nb\n', 'a\nb', 'a\nb\nremote\n')
add('text/final newline added on one side, edit elsewhere on the other', 'a\nb\nc\nd', 'a\nb\nc\nd\n', 'A\nb\nc\nd')
add('text/last line without newline edited on both sides refuses', 'a\nb', 'a\nB1', 'a\nB2\n')
add('text/last line without newline edited on one side, line appended on the other refuses', 'a\nb', 'a\nB1', 'a\nb\nremote')
add('text/both fill an empty note without newlines', '', 'x', 'y')
add('text/only blank lines at the end differ', 'a\n', 'a\n\n', 'a\n\n\n')
add('text/fanotes marker without payload', `a\n<!-- fanotes-famd:v1 chars=2 -->\n{}\n`, `b\n<!-- fanotes-famd:v1 chars=2 -->\n{}\n`, `a\n<!-- fanotes-famd:v1 chars=2 -->\n{}\n`)

// Ink
const a = stroke(10)
const b = stroke(20)
const c = stroke(30)
const d = stroke(40)
const inkDoc = (strokes, extra, md = 'note\n', enc = 'v1') => doc(md, { ink: ink(strokes, extra) }, enc)
add('ink/both add', inkDoc([a]), inkDoc([a, b]), inkDoc([a, c]))
add('ink/one erases, other adds', inkDoc([a, b]), inkDoc([a, b, c]), inkDoc([a]))
add('ink/both erase different', inkDoc([a, b, c]), inkDoc([a, b]), inkDoc([a, c]))
add('ink/both add the same stroke', inkDoc([a]), inkDoc([a, b]), inkDoc([a, b]))
add('ink/one side only', inkDoc([a]), inkDoc([a, b]), inkDoc([a]))
add('ink/from empty', inkDoc([]), inkDoc([a]), inkDoc([b]))
add('ink/duplicate stroke refuses', inkDoc([a]), inkDoc([a, b, b]), inkDoc([a, c]))
add('ink/frame differs refuses', inkDoc([a]), inkDoc([a, b], { sourceWidth: 1200 }), inkDoc([a, c]))
add('ink/derived key differs refuses', inkDoc([a]), inkDoc([a, b], { transcript: 'x' }), inkDoc([a, c], { transcript: 'y' }))
// A real page: the transcript and its time, the device's recognition setting and the quality stamp are no drawing.
const real = (strokes, extra = {}, md = 'note\n', enc = 'v1') => inkDoc(strokes, { searchTranscript: 'first line', transcriptMode: 'text-and-math', transcriptUpdatedAt: stamp(1), recognitionPreference: 'auto', detectedRecognitionMode: 'text', mathSolverEnabled: false, mathSolverHistory: [], overlayQuality: 3, overlayQualityZoom: 4, ...extra }, md, enc)
add('ink/transcript-only save against a new stroke', real([a]), real([a, b], { updatedAt: stamp(3) }), real([a], { searchTranscript: 'first line\nread later', transcriptUpdatedAt: stamp(2), updatedAt: stamp(2) }))
add('ink/new stroke against a transcript-only save', real([a]), real([a], { searchTranscript: 'first line\nread later', transcriptUpdatedAt: stamp(2), updatedAt: stamp(2) }), real([a, c, b], { updatedAt: stamp(3) }))
add('ink/both add with their own transcripts', real([a]), real([a, b], { searchTranscript: 'first line\nlocal line', transcriptUpdatedAt: stamp(2) }), real([a, c], { searchTranscript: 'first line\n \nremote line\nlocal line', transcriptUpdatedAt: stamp(3) }))
add('ink/transcript from empty on both sides', real([a], { searchTranscript: '' }), real([a, b], { searchTranscript: '' , transcriptUpdatedAt: stamp(2) }), real([a, c], { searchTranscript: 'remote line' }))
add('ink/settings differ on both sides', real([a]), real([a, b], { recognitionPreference: 'math', detectedRecognitionMode: 'math', overlayQuality: 4, mathSolverEnabled: true }), real([a, c], { recognitionPreference: 'text', overlayQuality: 2 }))
add('ink/grown page against a transcript-only save', real([a]), real([stroke(10, { width: 3 }), b], { sourceHeight: 2800 }), real([a], { searchTranscript: 'read later', transcriptUpdatedAt: stamp(2) }))
add('ink/grown page on one side, stroke on the other refuses', real([a]), real([a, b], { sourceHeight: 2800 }), real([a, c], { searchTranscript: 'x' }))
add('ink/solver history unites', real([a]), real([a, b], { mathSolverHistory: [{ id: 'l' }] }), real([a, c], { mathSolverHistory: [{ id: 'r' }] }))
add('ink/transcript that is no text refuses', real([a]), real([a, b], { searchTranscript: { a: 1 } }), real([a, c], { searchTranscript: 'x' }))
add('ink/derived keys missing on one side', inkDoc([a]), real([a, b]), inkDoc([a, c], { searchTranscript: 'remote' }))
add('ink/v2 transcript-only save against a new stroke', real([a], {}, 'n\n', 'v2'), real([a, b], {}, 'n\n', 'v2'), real([a], { searchTranscript: 'read later' }, 'n\n', 'v2'))
add('ink/line endings of the prose rewritten on one side, stroke on the other', inkDoc([stroke(10)], {}, lines('x', 'y')), inkDoc([stroke(10)], {}, crlf(lines('x', 'y'))), inkDoc([stroke(10), stroke(20)], {}, lines('x', 'y')))
add('ink/history kept when list matches', inkDoc([a]), inkDoc([a, b], { inkHistory: [{ n: 1 }] }), inkDoc([a]))
add('ink/history dropped when list differs', inkDoc([a]), inkDoc([a, b], { inkHistory: [{ n: 1 }] }), inkDoc([a, c], { inkHistory: [{ n: 2 }] }))
add('ink/later updatedAt wins', inkDoc([a]), inkDoc([a, b], { updatedAt: stamp(2) }), inkDoc([a, c], { updatedAt: stamp(3) }))
add('ink/text and ink', inkDoc([a], {}, lines('x', 'y', 'z', 'w', 'v')), inkDoc([a, b], {}, lines('x', 'y', 'z', 'w', 'v')), inkDoc([a], {}, lines('X', 'y', 'z', 'w', 'v')))
add('ink/text conflict refuses', inkDoc([a], {}, 'x\n'), inkDoc([a, b], {}, 'y\n'), inkDoc([a], {}, 'z\n'))
add('ink/v2 both add', inkDoc([a], {}, 'n\n', 'v2'), inkDoc([a, b], {}, 'n\n', 'v2'), inkDoc([a, c], {}, 'n\n', 'v2'))
add('ink/mixed v1 and v2', inkDoc([a], {}, 'n\n', 'v1'), inkDoc([a, b], {}, 'n\n', 'v2'), inkDoc([a, c], {}, 'n\n', 'v1'))
add('ink/page stats ignored', doc('n\n', { ink: ink([a]), pageStats: { pages: 1 } }), doc('n\n', { ink: ink([a, b]), pageStats: { pages: 2 } }), doc('n\n', { ink: ink([a, c]) }))

// Payload shape
add('payload/payload missing on one side refuses', inkDoc([a]), inkDoc([a, b]), 'note\n')
add('payload/no payload anywhere merges text', lines('a', 'b', 'c', 'd', 'e'), lines('A', 'b', 'c', 'd', 'e'), lines('a', 'b', 'c', 'd', 'E'))
add('payload/paper style one side', doc('n\n', { paperStyle: 'grid' }), doc('n\n', { paperStyle: 'dots' }), doc('n\n', { paperStyle: 'grid' }))
add('payload/paper style both differ refuses', doc('n\n', { paperStyle: 'grid' }), doc('n\n', { paperStyle: 'dots' }), doc('n\n', { paperStyle: 'lines' }))
add('payload/note links list one side', doc('n\n', { noteLinks: [] }), doc('n\n', { noteLinks: [{ id: 'l1' }] }), doc('n\n', { noteLinks: [] }))
add('payload/unknown key', doc('n\n', { pdfFrame: { w: 1 } }), doc('n\n', { pdfFrame: { w: 1 }, extra: 1 }), doc('n\n', { pdfFrame: { w: 1 } }))

// Text boxes
const tf = (items, extra = {}) => doc('n\n', { textFields: items, ...extra })
add('boxes/each adds', tf([box('a', 'A')]), tf([box('a', 'A'), box('b', 'B')]), tf([box('a', 'A'), box('c', 'C')]))
add('boxes/edit different boxes', tf([box('a', 'A'), box('b', 'B')]), tf([box('a', 'A2', 5), box('b', 'B')]), tf([box('a', 'A'), box('b', 'B2', 6)]))
add('boxes/same box differently refuses', tf([box('a', 'A')]), tf([box('a', 'x', 5)]), tf([box('a', 'y', 6)]))
add('boxes/delete vs edit refuses', tf([box('a', 'A')]), tf([]), tf([box('a', 'y', 6)]))
add('boxes/delete one, edit other', tf([box('a', 'A'), box('b', 'B')]), tf([box('b', 'B')]), tf([box('a', 'A'), box('b', 'B3', 7)]))
add('boxes/same edit only stamp differs', tf([box('a', 'A')]), tf([box('a', 'x', 5)]), tf([box('a', 'x', 9)]))
add('boxes/duplicate id on one side', tf([box('a', 'A')]), tf([box('a', 'x', 5), box('a', 'q', 6)]), tf([box('a', 'A'), box('c', 'C')]))
add('boxes/tombstones unite', tf([box('a', 'A')], { textFieldTombstones: [{ id: 'z', deletedAt: 5 }] }), tf([box('a', 'A')], { textFieldTombstones: [{ id: 'z', deletedAt: 5 }, { id: 'y', deletedAt: 7 }] }), tf([box('a', 'A')], { textFieldTombstones: [{ id: 'z', deletedAt: 9 }, { id: 'x', deletedAt: 1 }] }))
add('boxes/malformed tombstone on one side', tf([box('a', 'A')], { textFieldTombstones: [] }), tf([box('a', 'A')], { textFieldTombstones: [{ id: 'z', deletedAt: 'late' }] }), tf([box('a', 'A')], { textFieldTombstones: [{ id: 'q', deletedAt: 2 }] }))

// One box both devices changed (part by part, as the editor merges it): a move here, typing there.
const pbox = (id, text, at, extra = {}) => ({ id, page: 1, x: 0.1, y: 0.2, width: 0.32, fontSize: 16, text, updatedAt: at, ...extra })
const base1 = tf([pbox('a', 'hello', 100)])
add('boxes/part: move vs type', base1, tf([pbox('a', 'hello', 200, { x: 0.4, y: 0.5 })]), tf([pbox('a', 'hello world', 300)]))
add('boxes/part: type vs move', base1, tf([pbox('a', 'hello world', 300)]), tf([pbox('a', 'hello', 200, { x: 0.4, y: 0.5 })]))
add('boxes/part: move newer than type', base1, tf([pbox('a', 'hello', 400, { x: 0.4, y: 0.5 })]), tf([pbox('a', 'hello world', 300)]))
add('boxes/part: restyle vs type', base1, tf([pbox('a', 'hello', 200, { color: '#c62f4a', bold: true, fontSize: 24 })]), tf([pbox('a', 'hello world', 300)]))
add('boxes/part: same part changed differently refuses', base1, tf([pbox('a', 'hello', 200, { x: 0.4 })]), tf([pbox('a', 'hello', 300, { x: 0.6 })]))
add('boxes/part: same text typed on both plus a move on one side', base1, tf([pbox('a', 'hello!', 200, { x: 0.4, y: 0.5 })]), tf([pbox('a', 'hello!', 300)]))
add('boxes/part: same move on both, typing on one', base1, tf([pbox('a', 'hello', 200, { x: 0.4 })]), tf([pbox('a', 'hello there', 300, { x: 0.4 })]))
add('boxes/part: size changed on one, text on the other, other box untouched', tf([pbox('a', 'hello', 100), pbox('b', 'B', 100)]), tf([pbox('a', 'hello', 200, { fontSize: 32 }), pbox('b', 'B', 100)]), tf([pbox('a', 'hi', 300), pbox('b', 'B', 100)]))
add('boxes/part: form fit moved vs typed', tf([pbox('a', 'hello', 100, { form: { kind: 'line', x: 0.1, y: 0.2, w: 0.3, h: 0.05, size: 12, baseline: 0.8 } })]), tf([pbox('a', 'hello', 200, { form: { kind: 'line', x: 0.1, y: 0.6, w: 0.3, h: 0.05, size: 12, baseline: 0.8 } })]), tf([pbox('a', 'hello world', 300, { form: { kind: 'line', x: 0.1, y: 0.2, w: 0.3, h: 0.05, size: 12, baseline: 0.8 } })]))
add('boxes/part: delete vs move refuses', base1, tf([]), tf([pbox('a', 'hello', 300, { x: 0.4 })]))
add('boxes/part: delete vs type refuses', base1, tf([]), tf([pbox('a', 'hello world', 300)]))
add('boxes/part: move vs delete refuses', base1, tf([pbox('a', 'hello', 300, { x: 0.4 })]), tf([]))
add('boxes/part: add vs add of one id refuses', tf([]), tf([pbox('a', 'mine', 200)]), tf([pbox('a', 'theirs', 300)]))
add('boxes/part: add vs add of the same box', tf([]), tf([pbox('a', 'same', 200)]), tf([pbox('a', 'same', 300)]))
add('boxes/part: no base for the box refuses', tf([pbox('z', 'Z', 1)]), tf([pbox('z', 'Z', 1), pbox('a', 'mine', 200, { x: 0.3 })]), tf([pbox('z', 'Z', 1), pbox('a', 'mine', 300)]))
add('boxes/part: fractional numbers keep their form', tf([pbox('a', 'hello', 100, { x: 0.1, y: 0.30000000000000004 })]), tf([pbox('a', 'hello', 200, { x: 0.25, y: 0.30000000000000004 })]), tf([pbox('a', 'hello world', 1700000000123, { x: 0.1, y: 0.30000000000000004 })]))

// Annotations
const an = (items) => doc('n\n', { annotations: items })
add('annotations/each adds', an([callout('a', 1, 0, 0.1, 0.1)]), an([callout('a', 1, 0, 0.1, 0.1), callout('b', 2, 0, 0.5, 0.1)]), an([callout('a', 1, 0, 0.1, 0.1), callout('c', 2, 0, 0.3, 0.1)]))
add('annotations/same item differently refuses', an([callout('a', 1, 0, 0.1, 0.1)]), an([{ ...callout('a', 1, 0, 0.1, 0.1), text: 'x' }]), an([{ ...callout('a', 1, 0, 0.1, 0.1), text: 'y' }]))
add('annotations/edit and add', an([callout('a', 1, 0, 0.1, 0.1)]), an([{ ...callout('a', 1, 0, 0.1, 0.1), text: 'x' }]), an([callout('a', 1, 0, 0.1, 0.1), { id: 's', kind: 'stamp', stamp: 'ok', page: 0 }]))
add('annotations/delete vs edit refuses', an([callout('a', 1, 0, 0.1, 0.1)]), an([]), an([{ ...callout('a', 1, 0, 0.1, 0.1), text: 'y' }]))

const results = cases.map((item) => {
  const out = merge.mergeNoteStrict(enc.encode(item.base), enc.encode(item.local), enc.encode(item.remote))
  return { ...item, expected: out ? dec.decode(out) : null }
})
const file = `${JSON.stringify(results, null, 1)}\n`

// `.fanote` archives (src/lib/sync/fanoteMerge.ts): the result is compared byte for byte (same input, same archive).
const b64 = (bytes) => Buffer.from(bytes).toString('base64')
const generator = { app: 'FaNotes', version: '1.0.0', platform: 'test' }
const NOW = '2026-12-08T12:00:00.000Z'
const made = async (kind, title, entries, { modified = stamp(1), preview = null, extra = {} } = {}) => fanote.writeFanote({
  kind, title, created: stamp(1), modified, generator,
  entries: new Map(Object.entries(entries).map(([name, value]) => [name, typeof value === 'string' ? enc.encode(value) : value])),
  preview, ...extra,
})
const archiveCases = []
const archiveCase = async (name, base, local, remote) => {
  const baseSha = createHash('sha256').update(base.bytes).digest('hex')
  const baseRecord = fanoteMerge.buildFanoteBase(base.bytes, baseSha)
  const outcome = baseRecord ? await fanoteMerge.mergeFanote({ base: fanoteMerge.parseFanoteBase(baseRecord, baseSha), local: local.bytes, remote: remote.bytes, generator, now: new Date(NOW) }) : null
  archiveCases.push({
    name, baseSha, base: b64(base.bytes), baseRecord: baseRecord ? b64(baseRecord) : null, local: b64(local.bytes), remote: b64(remote.bytes), generator, now: NOW,
    expected: outcome === null ? null : outcome.kind === 'remote' ? { kind: 'remote' } : { kind: 'merged', bytes: b64(outcome.bytes) },
  })
}
const mdText = lines('# Title', '', 'one', 'two', 'three', 'four', 'five', 'six', 'seven')
const picture = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4])
const picture2 = new Uint8Array([137, 80, 78, 71, 9, 9, 9, 9])
const md = (text, extra = {}, opts = {}) => made('markdown', 'Note', { 'note.md': text, ...extra }, opts)
const fa = (strokes, extra = {}, opts = {}) => made('famd', 'Ink', { 'note.famd': inkDoc(strokes), ...extra }, opts)
await archiveCase('archive/markdown disjoint edits', await md(mdText), await md(mdText.replace('two', 'TWO'), {}, { modified: stamp(2) }), await md(mdText.replace('six', 'SIX'), {}, { modified: stamp(3) }))
await archiveCase('archive/markdown same line refuses', await md(mdText), await md(mdText.replace('two', 'a')), await md(mdText.replace('two', 'b')))
await archiveCase('archive/ink both add', await fa([a]), await fa([a, b], {}, { modified: stamp(2) }), await fa([a, c], {}, { modified: stamp(3) }))
await archiveCase('archive/ink one erases one adds', await fa([a, b]), await fa([a, b, c]), await fa([a]))
await archiveCase('archive/picture added on one side', await md(mdText), await md(mdText.replace('two', 'TWO'), { 'pictures/p.png': picture }), await md(mdText.replace('six', 'SIX')))
await archiveCase('archive/picture added on both sides differently refuses', await md(mdText), await md(mdText, { 'pictures/p.png': picture }), await md(mdText, { 'pictures/p.png': picture2 }))
await archiveCase('archive/picture edited vs deleted refuses', await md(mdText, { 'pictures/p.png': picture }), await md(mdText, { 'pictures/p.png': picture2 }), await md(mdText))
await archiveCase('archive/local change is in remote already', await md(mdText), await md(mdText.replace('two', 'TWO')), await md(mdText.replace('two', 'TWO').replace('six', 'SIX')))
await archiveCase('archive/title renamed on one side', await md(mdText), await made('markdown', 'Renamed', { 'note.md': mdText.replace('two', 'TWO') }), await md(mdText.replace('six', 'SIX')))
await archiveCase('archive/kind differs refuses', await md(mdText), await md(mdText.replace('two', 'TWO')), await made('famd', 'Ink', { 'note.famd': inkDoc([a]) }))
await archiveCase('archive/page stats only on one side', await fa([a]), await made('famd', 'Ink', { 'note.famd': doc('note\n', { ink: ink([a]), pageStats: { pages: 3 } }) }, { modified: stamp(2) }), await fa([a, b], {}, { modified: stamp(3) }))
await archiveCase('archive/preview on one side', await md(mdText), await md(mdText.replace('two', 'TWO'), { 'preview.pdf': enc.encode('%PDF-1.4 local') }, { preview: { source: 'a'.repeat(64) } }), await md(mdText.replace('six', 'SIX')))
await archiveCase('archive/unknown manifest keys kept', await md(mdText), await md(mdText.replace('two', 'TWO'), {}, { extra: { unknownKeys: { custom: { a: 1 } } } }), await md(mdText.replace('six', 'SIX'), {}, { extra: { unknownKeys: { other: 2 } } }))
const archiveFile = `${JSON.stringify(archiveCases, null, 1)}\n`
const textBoxCases = textBoxGoldenCases(await vite.ssrLoadModule('/src/lib/noteTextField.ts'))
const textBoxFile = `[\n${textBoxCases.map((item) => JSON.stringify(item)).join(',\n')}\n]\n`
await vite.close()
const targets = [[target, file], [archiveTarget, archiveFile], [textBoxTarget, textBoxFile]]
if (process.argv.includes('--check')) {
  for (const [path, content] of targets) if (readFileSync(path, 'utf8') !== content) { console.error(`${path} is out of date: run node scripts/gen-merge-golden.mjs`); process.exit(1) }
  console.log('merge golden files are current')
} else {
  for (const [path, content] of targets) writeFileSync(path, content)
  const count = (list, test) => list.filter(test).length
  console.log(`wrote ${results.length} note cases (${count(results, (item) => item.expected !== null)} merge) and ${archiveCases.length} archive cases (${count(archiveCases, (item) => item.expected?.kind === 'merged')} merged, ${count(archiveCases, (item) => item.expected?.kind === 'remote')} remote), ${textBoxCases.length} text box cases`)
}

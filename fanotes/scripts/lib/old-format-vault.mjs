// A synthetic vault with every kind of old-format note, and the points at which a run over it is killed. Shared by the
// checks of the conversion (check-fanote-convert.mjs) and of the importer (check-fanote-import.mjs).
import { createHash } from 'node:crypto'
import fsp from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const store = require('../../electron/fanote-store.cjs')
const famd = require('../../electron/famd.cjs')
const { core } = store

export const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
export const utf8 = (text) => Buffer.from(text, 'utf8')
export const T0 = Date.parse('2026-03-01T10:00:00.000Z')

/** Deterministic pseudo random bytes (a PDF stand-in that does not deflate away). */
export const noise = (length, seed) => {
  const out = Buffer.alloc(length)
  let state = (seed * 2654435761) >>> 0 || 1
  for (let i = 0; i < length; i += 1) { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; out[i] = state >>> 24 }
  return out
}
export const fakePdf = (length, seed) => Buffer.concat([Buffer.from('%PDF-1.4\n'), noise(length, seed), Buffer.from('\n%%EOF\n')])

export const ink = (n) => ({ version: 1, strokes: [{ id: `s${n}`, points: [[0, 0], [n, n]] }] })
export const famdFor = (markdown, payload) => famd.serializeFamd(markdown, { updatedAt: '2026-03-01T10:00:00.000Z', ...payload })

export const write = async (root, relative, data, ageDays = 0) => {
  const target = path.join(root, ...relative.split('/'))
  await fsp.mkdir(path.dirname(target), { recursive: true })
  await fsp.writeFile(target, data)
  const when = new Date(T0 - ageDays * 86_400_000 - (relative.length % 7) * 1000)
  await fsp.utimes(target, when, when)
}

/** One vault with every kind of note. Same call, same bytes and times (the reference runs depend on it). */
export const buildVault = async (root, { big = 0 } = {}) => {
  await fsp.mkdir(root, { recursive: true })
  const ws = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa'
  const ws2 = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb'
  await write(root, 'Zelle.md', utf8('# Zelle\n\nMembran und Kern.\n'), 9)
  await write(root, 'Zelle.famd', famdFor('# Zelle\n\nMembran und Kern.\n', { ink: ink(3) }), 8)
  await write(root, 'Aufsatz.markdown', utf8(`# Aufsatz\n\n<!-- fanotes-worksheet:${ws} -->\n\n<!-- fanotes-ink:ink-1 -->\n`), 7)
  await write(root, 'Zweit.md', utf8(`# Zweit\n\n<!-- fanotes-worksheet:${ws} -->\n`), 7)
  await write(root, `.fanotes/worksheets/${ws}.png`, noise(3000, 1), 20)
  await write(root, `.fanotes/worksheets/${ws}.json`, utf8('{"x":1}'), 20)
  await write(root, `.fanotes/worksheets/${ws2}.png`, noise(500, 2), 20)
  await write(root, '.fanotes/assets/ink-1.json', utf8('{"strokes":[]}'), 30)
  await write(root, '.fanotes/assets/ink-1.png', noise(800, 3), 30)
  await write(root, '.fanotes/assets/unused.json', utf8('{}'), 30)
  await write(root, 'Skizze.famd', famdFor('', { ink: ink(5), worksheets: [ws2] }), 6)
  await write(root, 'Fach/Bio.pdf', fakePdf(big || 20_000, 4), 5)
  await write(root, 'Fach/Bio.famd', famdFor('Notiz zum PDF', { ink: ink(7) }), 5)
  await write(root, '.fanotes/pdf-side/Fach/Bio.pdf.famd', famdFor('', { ink: ink(8) }), 5)
  await write(root, 'Roman.story/story.json', utf8('{"title":"Roman"}'), 4)
  await write(root, 'Roman.story/scenes/a1.md', utf8('Erste Szene\n'), 4)
  await write(root, 'Roman.story/bible/figur.md', utf8('Figur\n'), 4)
  await write(root, 'Roman.story/snapshots/s1.json', utf8('{"s":1}'), 4)
  await write(root, 'Hausaufgaben.md', utf8('# Hausaufgaben\n```json\n{"items":[]}\n```\n'), 3)
  await write(root, 'Kalender.md', utf8('# Kalender\n'), 3)
  await write(root, 'Mit mir geteilt/Geteilt.md', utf8('# Geteilt\n'), 3)
  await write(root, 'Zelle (Konflikt Laptop 2026-01-01 10-00).md', utf8('# Zelle alt\n'), 2)
  // Collisions: X.md + X.pdf (+ X.famd that mirrors the prose), and an existing X.fanote.
  await write(root, 'Dup.md', utf8('# Dup\n\nText\n'), 2)
  await write(root, 'Dup.pdf', fakePdf(900, 9), 2)
  await write(root, 'Dup.famd', famdFor('# Dup\n\nText\n', { ink: ink(9) }), 2)
  await write(root, 'Alt.md', utf8('# Alt (legacy)\n'), 2)
  const existing = await core.writeFanote({
    kind: 'markdown', title: 'Alt', created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z',
    generator: { app: 'FaNotes', version: 'x', platform: 'linux' },
    entries: new Map([['note.md', utf8('# Alt (archive)\n')], ['preview.pdf', store.placeholderPreviewPdf()]]), preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
  })
  await write(root, 'Alt.fanote', existing.bytes, 1)
  await write(root, 'Ordner/Tief/Notiz.md', utf8('Tief\n'), 1)
  // Never converted: attachments, hidden and temp files, trash, orphans.
  await write(root, 'bild.png', noise(400, 11), 1)
  await write(root, '.versteckt.md', utf8('hidden\n'), 1)
  await write(root, '~$Sperre.md', utf8('lock\n'), 1)
  await write(root, 'x.md.tmp', utf8('tmp\n'), 1)
  await write(root, '.trash/alt.md', utf8('trash\n'), 1)
  return { ws, ws2 }
}

export const walkFiles = async (root, relDir = '', skip = () => false) => {
  const out = []
  for (const entry of await fsp.readdir(path.join(root, relDir), { withFileTypes: true })) {
    const relative = relDir ? `${relDir}/${entry.name}` : entry.name
    if (skip(relative)) continue
    if (entry.isDirectory()) out.push(...await walkFiles(root, relative, skip))
    else if (entry.isFile()) out.push(relative)
  }
  return out.sort()
}
export const BOOKKEEPING = (relative) => relative.startsWith('.fanotes/legacy-backup') || relative.startsWith('.fanotes/fanote-migration.json') || relative === '.fanotes/fanote-aliases.json' || relative.endsWith('.tmp')
export const snapshot = async (root, skip = BOOKKEEPING) => {
  const result = {}
  for (const relative of await walkFiles(root, '', skip)) result[relative] = sha(await fsp.readFile(path.join(root, relative)))
  return result
}
export const LEGACY_FAMILY = (relative) => /\.(?:md|markdown|famd|pdf)$/u.test(relative) || relative.startsWith('.fanotes/worksheets/') || relative.startsWith('.fanotes/pdf-side/') || /\.story\//u.test(relative)
export const FAULTS = [
  { fn: 'link', when: 'before', n: 1 }, { fn: 'link', when: 'after', n: 3 }, { fn: 'link', when: 'before', n: 11 }, { fn: 'link', when: 'after', n: 25 },
  { fn: 'open', when: 'before', n: 2 }, { fn: 'open', when: 'after', n: 7 }, { fn: 'open', when: 'before', n: 20 },
  { fn: 'rename', when: 'before', n: 1 }, { fn: 'rename', when: 'after', n: 2 }, { fn: 'rename', when: 'before', n: 5 },
  { fn: 'preview', n: 1 }, { fn: 'preview', n: 4 }, { fn: 'preview', n: 9 },
  { fn: 'unlink', when: 'before', n: 1 }, { fn: 'unlink', when: 'after', n: 1 }, { fn: 'unlink', when: 'before', n: 6 }, { fn: 'unlink', when: 'after', n: 14 }, { fn: 'unlink', when: 'after', n: 30 },
  { fn: 'rmdir', when: 'before', n: 1 }, { fn: 'rmdir', when: 'after', n: 1 },
  { fn: 'batch', n: 1 }, { fn: 'batch', n: 3 },
]

/** In a child process: SIGKILL at the n-th call of one file system function, before or after it ran, or with half a copy written. */
export const armFault = (fault) => {
  const counters = {}
  const hit = (name, phase) => {
    if (fault.fn !== name || fault.when !== phase) return
    counters[`${name}:${phase}`] = (counters[`${name}:${phase}`] || 0) + 1
    if (counters[`${name}:${phase}`] === fault.n) process.kill(process.pid, 'SIGKILL')
  }
  for (const name of ['link', 'unlink', 'rename', 'open', 'copyFile', 'writeFile', 'rmdir', 'mkdir', 'rm']) {
    const original = fsp[name].bind(fsp)
    fsp[name] = async (...args) => {
      hit(name, 'before')
      if (name === 'copyFile' && fault.when === 'half' && (counters['copyFile:half'] ?? 0) + 1 === fault.n) {
        const bytes = await fsp.readFile(args[0])
        await fsp.writeFile(args[1], bytes.subarray(0, bytes.length >> 1))
      }
      hit(name, 'half')
      const result = await original(...args)
      hit(name, 'after')
      return result
    }
  }
  return counters
}

/** What the app puts into handwriting drawn on a PDF (docs/FANOTE_FORMAT.md 11.3, step 9). */
export const PDF_LAYOUT = Object.freeze({ column: 700, top: 24, gap: 18, border: 1 })
/**
 * Which note gets `Mix.famd` when several have that name: [files, the text in front of the handwriting, the owner, more of the
 * handwriting, more of the `.famd`]. An owner of null: nobody can say (11.3), so `UNCLEAR_WAITS` stay as they are. The same for
 * the conversion, the importer and the tablet (FanoteMigrationCompanionTest.kt).
 */
export const FAMD_OWNERS = (() => {
  const [md, markdown, pdf] = [{ 'Mix.md': utf8('# Eins\n') }, { 'Mix.markdown': utf8('# Zwei\n') }, { 'Mix.pdf': fakePdf(900, 32) }]
  const onPdf = { pdfLayout: PDF_LAYOUT }
  return [
    [{ ...md, ...markdown, ...pdf }, '# Eins\n', '.md'], [{ ...md, ...markdown, ...pdf }, '# Zwei\n', '.markdown'],
    // The text of a note, and the page layout of the PDF: older versions wrote that, so nobody can say.
    [{ ...md, ...markdown, ...pdf }, '# Eins\n', null, onPdf],
    [{ ...md, ...markdown, ...pdf }, '# Drei\n', null], [{ ...md, ...markdown, ...pdf }, '# Drei\n', null, onPdf],
    [{ ...md, ...markdown, ...pdf }, '', '.pdf', onPdf], [{ ...md, ...markdown, ...pdf }, '', null],
    [{ ...md, ...markdown }, '# Zwei\n', '.markdown'], [{ ...md, ...markdown }, '', '.md'],
    [{ 'Mix.md': utf8(''), ...pdf }, '', '.pdf', onPdf, { pdfFrame: 2 }], [{ 'Mix.md': utf8(''), ...pdf }, '', null, onPdf], [{ 'Mix.md': utf8(''), ...pdf }, '', null],
  ]
})()
/** The files that stay loose and byte for byte the same while nobody can say whose the handwriting is. */
export const UNCLEAR_WAITS = ['Mix.famd', 'Mix.md', 'Mix.pdf']
export const ownerOfNote = (note) => (note.kind === 'pdf' ? '.pdf' : note.manifest.legacyExtension ?? '.md')

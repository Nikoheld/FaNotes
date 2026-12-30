/**
 * Whose `X.famd` is when `X.pdf` and a text note have one name (docs/FANOTE_FORMAT.md 11.3), and what each of the two may do
 * then (11.6). Pure: the callers list, read and look twice (electron/famd-owner.cjs, src/lib/famdOwnerWeb.ts). The answers are
 * the cases of scripts/fixtures/famd-owner-cases.json, checked by scripts/check-fanote-owner.mjs.
 *
 * Input: `notes` [{ file, text }] (a `.fanote` is a typed archive and `text` its note.md), `famd` null or what `famdFacts`
 * returns, `pdf` its file name or null, `pending` files with a transfer under way, `unreadable` files ('.': the listing).
 */

const NOTE_ORDER = ['.md', '.markdown', '.fanote']
const splitName = (path) => {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? { stem: name.slice(0, dot), extension: name.slice(dot).toLowerCase() } : { stem: name, extension: '' }
}
export const extensionOfName = (path) => splitName(path).extension
/** The name two files share: Unicode form and case do not tell notes apart. */
export const nameKey = (path) => splitName(path).stem.normalize('NFC').toLowerCase()
/** One folder in two spellings: a disk may list its name in the other Unicode form, or in the case it was made with. */
export const folderKey = (dir) => dir.normalize('NFC').toLowerCase()

const plain = (text) => String(text).replace(/\r\n/gu, '\n').trim()
/** What somebody typed: the text without the app's own lines. */
export const typedText = (text) => plain(plain(text).replace(/<!--\s*fanotes-[\s\S]*?-->/gu, ''))
const inkLines = (text) => [...String(text).matchAll(/<!--\s*fanotes-ink:([a-zA-Z0-9_-]{1,96})\s*-->/gu)].map((match) => match[1])

const filled = (value) => Array.isArray(value) && value.length > 0
/** Strokes anywhere in an ink document, unpacked or in stored columns (as `inkHasMarks` in famd.cjs). */
const inked = (value, depth = 0) => {
  if (!value || depth > 24 || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some((item) => inked(item, depth + 1))
  return (typeof value.famdPts === 'string' && value.famdPts.length > 0) || filled(value.points) || filled(value.figurePaths)
    || [value.strokes, value.ink, value.hidden, value.sections].some((item) => inked(item, depth + 1))
}

/** What the rule needs of a `.famd`: `text` stands in front of the payload. `marks`: it holds something somebody drew or set. */
export const famdFacts = (text, payload, damaged = false) => {
  const ink = payload?.ink
  return {
    ...(damaged ? { damaged } : {}),
    text: String(text ?? ''),
    inkId: typeof ink?.id === 'string' ? ink.id : null,
    pdfLayout: Boolean(ink?.pdfLayout),
    pdfFrame: Boolean(payload?.pdfFrame),
    // A line that names a drawing counts: the web app keeps the strokes beside the `.famd`.
    marks: damaged || inked(ink) || inkLines(text ?? '').length > 0 || filled(payload?.textFields) || filled(payload?.annotations) || filled(payload?.noteLinks) || String(text ?? '').includes('<!-- fanotes-pdf-marks-'),
  }
}

/** A payload that a newer app version wrote whole: not understood here, and not damaged. */
const isNewer = (source, cut) => {
  const start = source.indexOf('\n{', cut)
  if (start < 0) return false
  try { return Number(/^fanotes-famd-v(\d+)$/u.exec(JSON.parse(source.slice(start)).schema)?.[1]) > 2 } catch { return false }
}

/** The same for a whole file, also with a header of a later version. */
export const newerFamd = (source) => {
  const cut = source.lastIndexOf('fanotes-famd:v')
  return cut >= 0 && isNewer(source, cut)
}

/**
 * `famdFacts` of a whole file with the caller's own parser (famd.cjs, src/lib/famd.ts). `damaged`: it was read, it names a
 * payload, and that cannot be understood. A failed read never gets here.
 */
export const readFamdFacts = (source, { parseFamd, stripFamdPayload }) => {
  const text = stripFamdPayload(source)
  // Zeros are what a power cut leaves of a file.
  if (source.includes('\0')) return famdFacts(text, null, true)
  let payload = null
  try { payload = parseFamd(source, { unpack: false }).payload } catch { /* looked at below */ }
  if (payload) return famdFacts(text, payload)
  // The sign by which a save refuses to write over it (famd.cjs `famdLooksStored`).
  const cut = Math.max(source.lastIndexOf('fanotes-famd:v1'), source.lastIndexOf('fanotes-famd:v2'))
  if (cut < 0) return famdFacts(text, null)
  return isNewer(source, cut) ? { ...famdFacts(text, null), marks: true } : famdFacts(text, null, true)
}

/** Whether the question is asked at all: every other note is read and written as ever. */
export const ownerAsked = ({ notes, pdf, famd, pending = [] }) => (
  notes.length > 0 && (pdf !== null || Boolean(famd?.pdfFrame) || Boolean(famd?.damaged) || pending.some((name) => extensionOfName(name) === '.pdf'))
)

const outcomeOf = ({ owner, noteSide }, { pdf, notes, famd, unreadable = [] }) => {
  if (unreadable.length) return 'unreadable'
  if (famd?.damaged && notes.length) return 'damaged'
  if (noteSide === 'note') return 'pending-claimed'
  if (owner === 'unclear') return 'unclear'
  if (owner === 'pdf') return pdf === null ? 'pdf-not-here' : notes.length ? 'pdf' : 'no-note'
  return pdf === null ? 'no-pdf' : 'note'
}

const decide = ({ notes, famd, pdf, pending = [], unreadable = [] }) => {
  const byKind = [...notes].sort((a, b) => NOTE_ORDER.indexOf(extensionOfName(a.file)) - NOTE_ORDER.indexOf(extensionOfName(b.file)))
  const note = (step, file) => ({ owner: 'note', note: file, step })
  const toPdf = (step) => ({ owner: 'pdf', step })
  const unclear = (step) => ({ owner: 'unclear', step })
  const ids = famd ? [...inkLines(famd.text), ...(famd.inkId ? [famd.inkId] : [])] : []
  // A damaged file is nobody's by its text: that would let somebody write into it.
  const claim = famd && !famd.damaged && (byKind.find(({ text }) => plain(text).length > 0 && plain(text) === plain(famd.text))
    ?? byKind.find(({ text }) => inkLines(text).some((id) => ids.includes(id))))
  if (unreadable.length) return unclear(1)
  // A transfer alone does not take the file on disk from the note that claims it.
  if (pending.length) return claim ? { ...unclear(1), noteSide: 'note', note: claim.file } : unclear(1)
  if (!famd) return byKind.length ? note(2, byKind[0].file) : toPdf(2)
  if (famd.damaged && byKind.length) return unclear(2)
  if (claim) return note(3, claim.file)
  if (!byKind.length) return pdf !== null ? toPdf(4) : note(4, famd.file)
  if (famd.pdfFrame && (!typedText(famd.text) || pdf === null)) return toPdf(5)
  if (pdf === null) return note(6, byKind[0].file)
  if (typedText(famd.text)) return unclear(7)
  if (byKind.some(({ text }) => !typedText(text))) return unclear(8)
  return famd.pdfLayout ? toPdf(9) : unclear(10)
}

/** The answer of 11.3 with what follows from it: a row of `FAMD_OUTCOMES`, and the sentence each side shows. */
export const famdOwner = (entry) => {
  const answer = decide(entry)
  const outcome = outcomeOf(answer, entry)
  const { owner } = answer
  const pdfHere = entry.pdf !== null
  return {
    ...answer,
    outcome,
    pdfSays: !pdfHere || owner === 'pdf' ? null : outcome === 'unreadable' || entry.famd?.marks ? 'maybe-hidden' : 'name-taken',
    noteSays: owner === 'pdf' && entry.notes.length ? (pdfHere ? 'pdf-has-name' : 'pdf-not-here') : null,
  }
}

const OPERATIONS = ['rename', 'move', 'delete', 'trash', 'duplicate', 'convert', 'import', 'share']
/** `files`: one answer for every operation, or the exceptions beside `all`. */
const side = (use, files) => ({ ...use, ...Object.fromEntries(OPERATIONS.map((name) => [name, typeof files === 'string' ? files : files[name] ?? files.all])) })
const full = side({ show: 'famd', writeText: 'md+famd', write: 'famd' }, 'with-famd')
const fullPdf = side({ show: 'famd', write: 'famd' }, 'with-famd')
const barePdf = (files) => side({ show: 'none', write: 'blocked' }, files)
const waits = { convert: 'waits', import: 'waits' }
const copied = { rename: 'copy-then-with-famd', move: 'copy-then-with-famd', delete: 'copy-then-with-famd', trash: 'copy-then-with-famd' }
const leftBehind = { all: 'alone', rename: 'copy-then-alone', move: 'copy-then-alone', ...waits }

/** What the note and the PDF may do for each answer: `outcomes` of the case file. */
export const FAMD_OUTCOMES = Object.freeze({
  note: { note: full, pdf: barePdf('alone') },
  pdf: { note: side({ show: 'record', writeText: 'md', write: 'blocked' }, 'alone'), pdf: fullPdf },
  'pdf-not-here': { note: side({ show: 'record', writeText: 'md', write: 'refused' }, 'alone'), pdf: null },
  unclear: { note: side({ show: 'famd', writeText: 'md', write: 'copy-then-famd' }, { all: 'with-famd', ...copied, ...waits }), pdf: barePdf(leftBehind) },
  'pending-claimed': { note: side({ show: 'famd', writeText: 'md+famd', write: 'famd' }, { all: 'with-famd', ...waits }), pdf: barePdf(leftBehind) },
  // Read, but the payload cannot be understood: it goes along byte for byte, and nobody writes into it.
  damaged: { note: side({ show: 'famd', writeText: 'md', write: 'refused' }, { all: 'copy-then-with-famd', ...waits }), pdf: barePdf(leftBehind) },
  unreadable: { note: side({ show: 'none', writeText: 'md', write: 'refused' }, { all: 'refused', ...waits }), pdf: barePdf({ all: 'alone', ...waits }) },
  'no-pdf': { note: full, pdf: null },
  'no-note': { note: null, pdf: fullPdf },
})
/** The second text note of the name: the file is not its own, whoever has it. Its own ink line still shows its own drawing. */
const OTHER_NOTE = side({ show: 'record', writeText: 'md', write: 'blocked' }, 'alone')

/** What `file` (a note of `entry.notes`, or the PDF) may do. */
export const rowOf = (answer, entry, file) => {
  const row = FAMD_OUTCOMES[answer.outcome]
  if (extensionOfName(file) === '.pdf') return row.pdf
  const first = [...entry.notes].sort((a, b) => NOTE_ORDER.indexOf(extensionOfName(a.file)) - NOTE_ORDER.indexOf(extensionOfName(b.file)))[0]
  const holder = answer.note ?? first?.file
  if (answer.owner !== 'pdf' && answer.outcome !== 'unreadable' && file !== holder) return OTHER_NOTE
  return row.note
}

/** `X (PDF).pdf`, `X (PDF 2).pdf`, ...: the names the button "Give the PDF its own name" tries in this order. */
export const ownPdfName = (pdfName, takenKeys) => {
  const { stem } = splitName(pdfName)
  for (let number = 1; number <= 10000; number += 1) {
    const candidate = `${stem} (PDF${number === 1 ? '' : ` ${number}`})`
    if (!takenKeys.has(candidate.normalize('NFC').toLowerCase())) return `${candidate}${pdfName.slice(stem.length)}`
  }
  return null
}

/** The name of a conflict copy: `hash` is the SHA-256 of its bytes in hex; `whole` when other bytes have the short name. */
export const conflictFamdName = (stem, hash, whole = false) => `${stem} (Konflikt ${whole ? hash : hash.slice(0, 8)}).famd`

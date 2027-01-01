/**
 * Whose `X.famd` is when `X.pdf` and a text note have one name (docs/FANOTE_FORMAT.md 11.3), and what each of the two may do
 * then (11.6). Pure: the callers list, read and look twice (electron/famd-owner.cjs, src/lib/famdOwnerWeb.ts). The answers are
 * the cases of scripts/fixtures/famd-owner-cases.json, checked by scripts/check-fanote-owner.mjs.
 *
 * Input: `notes` [{ file, text }] (a `.fanote` is a typed archive and `text` its note.md), `famd` null or what `famdFacts`
 * returns, `pdf` its file name or null, `pending` files with a transfer under way, `unreadable` files ('.': the listing).
 */

import { originalName } from './windowsNames.mjs'

const NOTE_ORDER = ['.md', '.markdown', '.fanote']
const splitName = (path) => {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? { stem: name.slice(0, dot), extension: name.slice(dot).toLowerCase() } : { stem: name, extension: '' }
}
export const extensionOfName = (path) => splitName(path).extension
/** The name two files share: Unicode form and case do not tell notes apart, nor does the name Windows needs (`.fnw1-Heft.pdf` is `Heft.pdf`). */
export const nameKey = (path) => splitName(originalName(path.slice(path.lastIndexOf('/') + 1))).stem.normalize('NFC').toLowerCase()
/** One folder in two spellings: a disk may list its name in the other Unicode form, or in the case it was made with. */
export const folderKey = (dir) => dir.normalize('NFC').toLowerCase()

const plain = (text) => String(text).replace(/\r\n/gu, '\n').trim()
/** What somebody typed: the text without the app's own lines. */
export const typedText = (text) => plain(plain(text).replace(/<!--\s*fanotes-[\s\S]*?-->/gu, ''))
const inkLines = (text) => [...String(text).matchAll(/<!--\s*fanotes-ink:([a-zA-Z0-9_-]{1,96})\s*-->/gu)].map((match) => match[1])

const filled = (value) => Array.isArray(value) && value.length > 0
/** Strokes anywhere in an ink document, unpacked or in stored columns (as `inkHasMarks` in famd.cjs). */
export const inked = (value, depth = 0) => {
  if (!value || depth > 24 || typeof value !== 'object') return false
  if (Array.isArray(value)) return value.some((item) => inked(item, depth + 1))
  return (typeof value.famdPts === 'string' && value.famdPts.length > 0) || filled(value.points) || filled(value.figurePaths)
    || [value.strokes, value.ink, value.hidden, value.sections].some((item) => inked(item, depth + 1))
}

/** What somebody set on the pages, beside the strokes. */
const MARK_LISTS = ['textFields', 'annotations', 'noteLinks']

/** What the rule needs of a `.famd`: `text` stands in front of the payload. `marks`: it holds something somebody drew or set. */
export const famdFacts = (text, payload, damaged = false) => {
  const ink = payload?.ink
  return {
    ...(damaged ? { damaged } : {}),
    text: String(text ?? ''),
    inkId: typeof ink?.id === 'string' ? ink.id : null,
    pdfLayout: Boolean(ink?.pdfLayout),
    pdfFrame: Boolean(payload?.pdfFrame),
    // A line that names a drawing counts: the web app keeps the strokes beside the `.famd`. So does the one of a picture or a sheet
    // put on the page: it is all that says that the picture is there.
    marks: damaged || inked(ink) || inkLines(text ?? '').length > 0 || /<!--\s*fanotes-worksheet:/u.test(String(text ?? '')) || MARK_LISTS.some((list) => filled(payload?.[list])) || String(text ?? '').includes('<!-- fanotes-pdf-marks-'),
  }
}

/** A payload that a newer app version wrote whole: not understood here, and not damaged. */
const isNewer = (source, cut) => {
  const start = source.indexOf('\n{', cut)
  if (start < 0) return false
  try { return Number(/^fanotes-famd-v(\d+)$/u.exec(JSON.parse(source.slice(start)).schema)?.[1]) > 2 } catch { return false }
}

/**
 * A header line of a kind no version up to this one writes (`fanotes-famd:v3`, or another word there): it counts its characters,
 * or a payload follows. Asked only of a file without a payload that can be read, so a sentence that names a header is text.
 */
export const unknownFamdHeader = (source) => (
  source.includes('fanotes-famd:') && /(?:^\uFEFF?|\n)<!--\s*fanotes-famd:(?!v[12]\b)[^\n]*?(?:\schars=\d|-->[^\S\n]*\r?\n\{)/u.test(source)
)

/** The same for a whole file, also with a header of a later version. */
export const newerFamd = (source) => {
  const cut = source.lastIndexOf('fanotes-famd:v')
  return (cut >= 0 && isNewer(source, cut)) || unknownFamdHeader(source)
}

/**
 * `famdFacts` of a whole file with the caller's own parser (famd.cjs, src/lib/famd.ts). `damaged`: it was read, it names a
 * payload, and that cannot be understood. `newer`: a later version wrote it. A failed read never gets here.
 */
export const readFamdFacts = (source, { parseFamd, stripFamdPayload }) => {
  const text = stripFamdPayload(source)
  // Zeros are what a power cut leaves of a file.
  if (source.includes('\0')) return famdFacts(text, null, true)
  let payload = null
  try { payload = parseFamd(source, { unpack: false }).payload } catch { /* looked at below */ }
  if (payload) return famdFacts(text, payload)
  if (newerFamd(source)) return { ...famdFacts(text, null), newer: true, marks: true }
  // The sign by which a save refuses to write over it (famd.cjs `famdLooksStored`).
  const cut = Math.max(source.lastIndexOf('fanotes-famd:v1'), source.lastIndexOf('fanotes-famd:v2'))
  return famdFacts(text, null, cut >= 0)
}

/** The app's own lines, without the way they are spaced. */
const appLines = (text) => (String(text).match(/<!--\s*fanotes-[\s\S]*?-->/gu) ?? []).map((line) => line.replace(/\s+/gu, ''))
/** The same whatever order the fields were written in: the board, a merge and the tablet each have their own. */
export const sorted = (value) => {
  if (Array.isArray(value)) return value.map(sorted)
  return value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])])) : value
}
// Where a link starts is the file it is in: the app writes that anew after a rename.
const markKeys = (list, items) => (Array.isArray(items) ? items : []).map((item) => `${list}:${JSON.stringify(sorted(item), (key, value) => (list === 'noteLinks' && key === 'sourcePath' ? undefined : value))}`)

/**
 * Whether `there` has all that makes up the `marks` of `mine`, and its typed text: only then may it take the place of `mine` without a
 * copy. In doubt it does not: strokes under a folded section are not looked for one by one, and in a damaged or newer file nobody can look.
 */
export const famdHolds = (there, mine, parser) => {
  if (there === mine) return true
  const facts = [there, mine].map((source) => readFamdFacts(source, parser))
  if (facts.some(famdClosed)) return false
  const [other, own] = [there, mine].map((source) => { try { return parser.parseFamd(source).payload } catch { return null } })
  const { strokes, ...rest } = own?.ink ?? {}
  if (inked(rest)) return false
  const known = new Set([...markKeys('strokes', other?.ink?.strokes), ...MARK_LISTS.flatMap((list) => markKeys(list, other?.[list])), ...appLines(facts[0].text)])
  // A drawing that is in this very file was compared stroke by stroke. Of any other, the line is all there is of it here.
  const drawings = new Set([...inkLines(facts[0].text), facts[0].inkId, ...(filled(strokes) ? [facts[1].inkId] : [])])
  return [...markKeys('strokes', strokes), ...MARK_LISTS.flatMap((list) => markKeys(list, own?.[list]))].every((mark) => known.has(mark))
    && inkLines(facts[1].text).every((id) => drawings.has(id))
    && appLines(facts[1].text).every((line) => line.startsWith('<!--fanotes-ink:') || known.has(line))
    && typedText(facts[0].text).includes(typedText(facts[1].text))
}

/** Read, but nobody here knows what is in it: it goes along byte for byte, and nobody writes into it. */
export const famdClosed = (famd) => Boolean(famd?.damaged || famd?.newer)

/** Names of text notes. */
export const isNoteName = (name) => NOTE_ORDER.includes(extensionOfName(name))

/** Whether the question is asked at all: every other note is read and written as ever. A text note on its way counts like one that is here. */
export const ownerAsked = ({ notes, pdf, famd, pending = [] }) => (
  (notes.length > 0 || pending.some(isNoteName)) && (pdf !== null || saysPdf(famd) || famdClosed(famd) || pending.some((name) => extensionOfName(name) === '.pdf'))
)

const outcomeOf = ({ owner, noteSide }, { pdf, notes, famd, unreadable = [] }, contradicts) => {
  if (unreadable.length) return 'unreadable'
  if (famdClosed(famd) && notes.length) return famd.damaged ? 'damaged' : 'newer'
  if (noteSide === 'note') return 'pending-claimed'
  if (owner === 'unclear') return contradicts ? 'contradiction' : 'unclear'
  if (owner === 'pdf') return pdf === null ? 'pdf-not-here' : notes.length ? 'pdf' : 'no-note'
  return pdf === null ? 'no-pdf' : 'note'
}

const inOrder = (notes) => [...notes].sort((a, b) => NOTE_ORDER.indexOf(extensionOfName(a.file)) - NOTE_ORDER.indexOf(extensionOfName(b.file)))

/** The text note that claims the `.famd`, whatever the answer is: the text it mirrors, else the ink line whose drawing it carries. */
const claimOf = ({ notes, famd }) => {
  // A damaged one is nobody's by its text: that would let somebody write into it. Of a later version it is judged by its text.
  if (!famd || famd.damaged) return undefined
  const ids = [...inkLines(famd.text), ...(famd.inkId ? [famd.inkId] : [])]
  const byKind = inOrder(notes)
  return byKind.find(({ text }) => plain(text).length > 0 && plain(text) === plain(famd.text))
    ?? byKind.find(({ text }) => inkLines(text).some((id) => ids.includes(id)))
}

/** The file says that it was made on a PDF. */
export const saysPdf = (famd) => Boolean(famd?.pdfFrame || famd?.pdfLayout)

/**
 * A note claims a `.famd` that says as well that it was made on the PDF, which is here or on its way. Typing into the note used
 * to write its text into the file of the PDF, so the claim proves nothing there. Without a PDF it holds: a note that was brought
 * back alone must not wait for ever. What a file of a later version says of the PDF cannot be read, so it may say it.
 */
export const famdContradicts = (entry) => (saysPdf(entry.famd) || Boolean(entry.famd?.newer)) && (entry.pdf !== null || (entry.pending ?? []).length > 0) && claimOf(entry) !== undefined

const decide = (entry) => {
  const { notes, famd, pdf, pending = [], unreadable = [] } = entry
  const byKind = inOrder(notes)
  const unclear = (step) => ({ owner: 'unclear', step })
  // Of a later version: its text tells the step, but beside a text note it is given to nobody, so nobody writes into it.
  const closed = Boolean(famd?.newer) && byKind.length > 0
  const note = (step, file) => (closed ? unclear(step) : { owner: 'note', note: file, step })
  const toPdf = (step) => (closed ? unclear(step) : { owner: 'pdf', step })
  const claim = claimOf(entry)
  const contradicts = famdContradicts(entry)
  if (unreadable.length) return unclear(1)
  // A transfer alone does not take the file on disk from the note that claims it.
  if (pending.length) return claim && !contradicts ? { ...unclear(1), noteSide: 'note', note: claim.file } : unclear(1)
  if (!famd) return byKind.length ? note(2, byKind[0].file) : toPdf(2)
  if (famd.damaged && byKind.length) return unclear(2)
  if (contradicts) return unclear(3)
  if (claim) return note(3, claim.file)
  if (!byKind.length) return pdf !== null ? toPdf(4) : note(4, famd.file)
  if (famd.pdfFrame && (!typedText(famd.text) || pdf === null)) return toPdf(5)
  // Without the PDF, `ink.pdfLayout` speaks as it does beside it: the PDF was never here, is still being sent, or was deleted.
  if (pdf === null && !famd.pdfLayout) return note(6, byKind[0].file)
  if (typedText(famd.text)) return unclear(7)
  if (byKind.some(({ text }) => !typedText(text))) return unclear(8)
  return famd.pdfLayout ? toPdf(9) : unclear(10)
}

/** The answer of 11.3 with what follows from it: a row of `FAMD_OUTCOMES`, and the sentence each side shows. */
export const famdOwner = (entry) => {
  const answer = decide(entry)
  const outcome = outcomeOf(answer, entry, famdContradicts(entry))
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
  // The handwriting is perhaps the PDF's, with the text of the note: it is given to nobody else.
  contradiction: { note: side({ show: 'famd', writeText: 'md', write: 'copy-then-famd' }, { all: 'with-famd', ...copied, ...waits, share: 'refused' }), pdf: barePdf({ ...leftBehind, share: 'refused' }) },
  'pending-claimed': { note: side({ show: 'famd', writeText: 'md+famd', write: 'famd' }, { all: 'with-famd', ...waits }), pdf: barePdf(leftBehind) },
  // Read, but the payload cannot be understood: it goes along byte for byte, and nobody writes into it.
  // Nor is it shared: nobody can say that it is not the handwriting of the other one.
  damaged: { note: side({ show: 'famd', writeText: 'md', write: 'refused' }, { all: 'with-famd', ...copied, ...waits, share: 'refused' }), pdf: barePdf({ ...leftBehind, share: 'refused' }) },
  // Of a later version: the same, and it is not duplicated either (11.3: no app that does not know the format copies it into a duplicate).
  newer: { note: side({ show: 'famd', writeText: 'md', write: 'refused' }, { ...copied, ...waits, duplicate: 'refused', share: 'refused' }), pdf: barePdf({ ...leftBehind, share: 'refused' }) },
  unreadable: { note: side({ show: 'none', writeText: 'md', write: 'refused' }, { all: 'refused', ...waits }), pdf: barePdf({ all: 'alone', ...waits, rename: 'refused', move: 'refused', share: 'refused' }) },
  'no-pdf': { note: full, pdf: null },
  'no-note': { note: null, pdf: fullPdf },
})
/** The second text note of the name: the file is not its own, whoever has it. Its own ink line still shows its own drawing. */
const OTHER_NOTE = side({ show: 'record', writeText: 'md', write: 'blocked' }, 'alone')

/** What `file` (a note of `entry.notes`, or the PDF) may do. */
export const rowOf = (answer, entry, file) => {
  const row = FAMD_OUTCOMES[answer.outcome]
  if (extensionOfName(file) === '.pdf') return row.pdf
  // Unclear: the note that claims it shows it and takes it along, else the first one.
  const holder = answer.note ?? (claimOf(entry) ?? inOrder(entry.notes)[0])?.file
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

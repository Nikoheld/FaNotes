/**
 * Asks "whose X.famd is" (famdOwner.mjs; docs/FANOTE_FORMAT.md 11.3 and 11.6) for the files of a vault, and keeps the
 * conflict copy that goes before a change nobody can be sure of. The app asks here before it shows, writes, renames, moves,
 * deletes or shares the handwriting of a note or PDF. Every other note costs one listing of its folder and is as ever.
 *
 * `createFamdOwners({ namesIn, statOf, readText, readBytes, archiveText, writeNew, pendingIn, ... })`, paths relative to the vault:
 *   namesIn(dir)             the file names of the folder; throws when it cannot be listed. The same array again only while they are the same
 *   statOf(relative)         { mtimeMs, size, ino } or null when it is certainly not there; throws otherwise
 *   readText(relative), readBytes(relative)
 *   archiveText(relative)    the text of the typed archive X.fanote, null for one of another kind; throws when unreadable
 *   pdfArchive(relative)     whether X.fanote is the archive of a PDF; throws when nobody can say now
 *   writeNew(relative, bytes)  creates the file, throws EEXIST when it is there
 *   factsOf(relative, info)  optional: `readFamdFacts` of the file made elsewhere (another thread), null to read it here
 *   pendingIn(dir)           names in this folder with a transfer under way
 * and from the caller's own modules: parseFamd, stripFamdPayload, sha256(bytes) in hex. Desktop: famd-owner.cjs, web: src/lib/famdOwnerWeb.ts.
 */

import { conflictFamdName, extensionOfName, famdClosed, famdContradicts, famdOwner, isNoteName, saysPdf, nameKey, ownerAsked, ownPdfName, readFamdFacts, rowOf, typedText } from './famdOwner.mjs'
import { changedName, isWindowsAlias, originalName } from './windowsNames.mjs'

const TEXT = ['.md', '.markdown']
const ASKED = [...TEXT, '.pdf', '.famd', '.fanote']
const MOST_KEPT = 400
/** What a conversion adds to the name of the PDF of `X.md` (11.3): `X (PDF).fanote`, `X (PDF 2).fanote`, `X (2).fanote`. */
const PDF_LABEL = /^(?: \((?:pdf(?: \d+)?|\d+)\))?$/u
const MOST_PLAIN = 20_000
/** What `conflictFamdName` adds to a name, as `nameKey` gives it. */
const KEPT_COPY = /^ \(konflikt [0-9a-f]{8,64}\)$/u

const PLAIN = /^[\x00-\x7f]*$/u
/** A quick no for most names of a big folder. Names mapped for Windows, and any with other than plain letters, are compared whole. */
const mayBegin = (...keys) => {
  if (!keys.every((key) => PLAIN.test(key))) return () => true
  return (other) => other.charCodeAt(0) === 46 || keys.some((key) => { const start = other.slice(0, key.length); return start.toLowerCase() === key || !PLAIN.test(start) })
}

const partsOf = (relative) => {
  const slash = relative.lastIndexOf('/')
  return { dir: slash < 0 ? '' : relative.slice(0, slash), name: relative.slice(slash + 1) }
}
const join = (dir, name) => (dir ? `${dir}/${name}` : name)
export const famdRefusal = (message, says) => Object.assign(new Error(message), { code: 'famd-owner', famdOwner: says })

const sameBytes = (one, other) => one.length === other.length && one.every((byte, at) => byte === other[at])

export function createFamdOwners({ namesIn, statOf, readText, readBytes, archiveText, pdfArchive = async () => false, writeNew, factsOf = async () => null, pendingIn = () => [], parseFamd, stripFamdPayload, sha256 }) {
  /** relative -> { signature, value }: large handwriting is read once per version. */
  const facts = new Map()
  /** `.famd` -> SHA-256 this app wrote after a copy: what the PDF may have drawn is in that copy. */
  const own = new Map()
  /** `.famd` -> signature: beside a text without a PDF, read once, and there was nothing to ask. */
  const plain = new Map()
  const signatureOf = (info) => `${info.mtimeMs}:${info.size}:${info.ino ?? ''}`

  const kept = async (relative, make) => {
    const info = await statOf(relative)
    if (!info) throw Object.assign(new Error(`ENOENT: ${relative}`), { code: 'ENOENT' })
    const signature = signatureOf(info)
    const known = facts.get(relative)
    if (known?.signature === signature) return known.value
    const value = await make(info)
    facts.delete(relative)
    facts.set(relative, { signature, value })
    while (facts.size > MOST_KEPT) facts.delete(facts.keys().next().value)
    return value
  }

  /** listing -> name -> what `matching` found: a caller that hands out one listing for several questions has it searched once. */
  const searched = new WeakMap()
  /** Among all names of a folder, those of the name (`same`) and the archives a conversion can have made of its PDF (`converted`). */
  const matching = (listed, name) => {
    if (!searched.has(listed)) searched.set(listed, { found: new Map(), byKey: null, archives: null })
    const seen = searched.get(listed)
    const known = seen.found.get(name)
    if (known) return known
    const key = nameKey(name)
    // By the original names: with the label a name may no longer have to be mapped for Windows (`.fnw1-CON.md`, `CON (PDF).fanote`).
    const whole = nameKey(originalName(name))
    // Asked for one name, most are left out at a glance; for many (a look through the whole folder), all are sorted once.
    if (seen.found.size > 2 && !seen.byKey) {
      seen.byKey = new Map()
      for (const other of listed) if (ASKED.includes(extensionOfName(other))) { const its = nameKey(other); seen.byKey.set(its, [...(seen.byKey.get(its) ?? []), other]) }
      seen.archives = listed.filter((other) => extensionOfName(other) === '.fanote')
    }
    const near = seen.byKey ? null : listed.filter(mayBegin(key, whole))
    const labelOf = (other) => { const otherKey = nameKey(originalName(other)); return otherKey.startsWith(whole) ? otherKey.slice(whole.length) : null }
    const found = {
      same: seen.byKey ? seen.byKey.get(key) ?? [] : near.filter((other) => nameKey(other) === key && ASKED.includes(extensionOfName(other))),
      converted: [...new Set(seen.archives ?? near)].filter((other) => extensionOfName(other) === '.fanote' && PDF_LABEL.test(labelOf(other) ?? 'x')).sort(),
    }
    seen.found.set(name, found)
    return found
  }

  /** The files of one name. One listing can lack a file: the usual names are looked up by themselves as well. */
  const filesOf = async (relative) => {
    const { dir, name } = partsOf(relative)
    const { same, converted } = matching(await namesIn(dir), name)
    const names = new Set(same)
    const stem = name.slice(0, -extensionOfName(name).length)
    await Promise.all([...TEXT, '.pdf'].map(async (extension) => {
      const usual = `${stem}${extension}`
      if (![...names].some((other) => extensionOfName(other) === extension) && await statOf(join(dir, usual))) names.add(usual)
    }))
    const all = [...names].sort()
    const pick = (extension) => (all.includes(`${stem}${extension}`) ? `${stem}${extension}` : all.find((other) => extensionOfName(other) === extension) ?? null)
    return { dir, name, all, converted, pdf: pick('.pdf'), famd: pick('.famd'), texts: all.filter((other) => TEXT.includes(extensionOfName(other))), archives: all.filter((other) => extensionOfName(other) === '.fanote') }
  }

  /**
   * Handwriting beside a text whose PDF is an archive already (11.3, "Handwriting beside a converted PDF", rule 1): without typed text,
   * and claimed by no note, it is that of the PDF, which waits to go into the archive. 'unreadable' when nobody can say now.
   */
  const ofConvertedPdf = async (dir, texts, converted, famd) => {
    if (!famd?.marks || famdClosed(famd) || famd.pdfFrame || typedText(famd.text)) return null
    try {
      const notes = await Promise.all(texts.map(async (file) => ({ file, text: stripFamdPayload(await readText(join(dir, file))) })))
      if (notes.length && famdOwner({ notes, famd, pdf: null }).step === 3) return null
      for (const archive of converted) if (await pdfArchive(join(dir, archive))) return 'pdf'
      return null
    } catch { return 'unreadable' }
  }

  const look = async (relative, operation = false) => {
    const { dir, name } = partsOf(relative)
    const key = nameKey(name)
    let pending = pendingIn(dir).filter((other) => nameKey(other) === key && ASKED.includes(extensionOfName(other)))
    let files
    try {
      files = await filesOf(relative)
    } catch {
      // The folder cannot be listed. Is a second file of the name certainly not there, the note is as ever; else nothing is known.
      const stem = name.slice(0, -extensionOfName(name).length)
      const isPdf = extensionOfName(name) === '.pdf' || (extensionOfName(name) === '.famd' && await statOf(join(dir, `${stem}.pdf`)).then(Boolean, () => true))
      const others = isPdf ? [...TEXT, '.fanote'] : ['.pdf']
      const there = await Promise.all(others.map((extension) => statOf(join(dir, `${stem}${extension}`)).then(Boolean, () => true)))
      if (!there.includes(true) && !pending.length) return null
      return { dir, entry: { notes: isPdf ? [] : [{ file: name, text: '' }], famd: null, pdf: isPdf ? `${stem}.pdf` : null, unreadable: ['.'] } }
    }
    const { pdf, famd, texts, archives, converted } = files
    // Announced by a sync that broke off, and here by now (somebody copied it): nothing is missing.
    if (pdf !== null) pending = pending.filter((other) => extensionOfName(other) !== '.pdf')
    // Nothing of a second kind: no question, no file is read.
    const mayPdf = pdf !== null || pending.some((other) => extensionOfName(other) === '.pdf')
    if ((!texts.length && !archives.length && !pending.some(isNoteName)) || (!mayPdf && !famd)) return null
    const unreadable = []
    const attempt = async (file, run) => {
      try { return await run() } catch { unreadable.push(file); return null }
    }
    const famdPath = famd && join(dir, famd)
    if (!mayPdf && !converted.length) {
      const info = await statOf(famdPath).catch(() => null)
      if (info && plain.get(famdPath) === signatureOf(info)) return null
    }
    const entry = { notes: [], famd: null, pdf, ...(pending.length ? { pending } : {}) }
    if (famd) {
      entry.famd = await attempt(famd, () => kept(famdPath, async (info) => ({ file: famd, ...(await factsOf(famdPath, info) ?? readFamdFacts(await readText(famdPath), { parseFamd, stripFamdPayload })) })))
      // A text beside handwriting without a PDF: only handwriting on a PDF, or a damaged file, raises the question. Nobody can read
      // it: whoever opens the note reads it as ever and says so, and a rename or delete waits.
      // Beside an archive with a name of the conversion it can be that of the PDF as well: not readable, nobody can say.
      const ofPdf = !mayPdf && texts.length && converted.length ? (entry.famd ? await ofConvertedPdf(dir, texts, converted, entry.famd) : 'unreadable') : null
      if (ofPdf === 'pdf') entry.famd = { ...entry.famd, pdfFrame: true }
      if (ofPdf === 'unreadable') unreadable.push('.')
      if (!mayPdf && !unreadable.includes('.') && !saysPdf(entry.famd) && !famdClosed(entry.famd) && (entry.famd || !operation)) {
        const known = facts.get(famdPath)
        facts.delete(famdPath)
        if (known && entry.famd && !converted.length) plain.set(famdPath, known.signature)
        while (plain.size > MOST_PLAIN) plain.delete(plain.keys().next().value)
        return null
      }
    }
    for (const text of texts) {
      const value = await attempt(text, () => kept(join(dir, text), async () => ({ text: stripFamdPayload(await readText(join(dir, text))) })))
      entry.notes.push({ file: text, text: value?.text ?? '' })
    }
    for (const archive of archives) {
      const value = await attempt(archive, () => kept(join(dir, archive), async () => ({ text: await archiveText(join(dir, archive)) })))
      if (value === null || value.text !== null) entry.notes.push({ file: archive, text: value?.text ?? '' })
    }
    if (unreadable.length) entry.unreadable = unreadable
    if (!ownerAsked(entry) && !unreadable.length) return null
    return { dir, entry }
  }

  /**
   * Null: the question is not asked, everything is as ever. Else `{ answer, entry, row, file, pdfPath, famdPath, dir }` for the
   * note or PDF `relative`; `row` is its line of the table in 11.6. The path of a `.famd` beside `X.pdf` stands for the PDF.
   * `was`: the text the note had before the save under way. The `.famd` still repeats that one, so it is asked with it.
   */
  const ask = async (relative, { was, operation = false } = {}) => {
    const extension = extensionOfName(relative)
    if (![...TEXT, '.pdf', '.famd'].includes(extension)) return null
    const seen = await look(relative, operation)
    if (!seen) return null
    const { dir } = seen
    const { name } = partsOf(relative)
    const entry = typeof was === 'string' ? { ...seen.entry, notes: seen.entry.notes.map((note) => (note.file === name ? { ...note, text: was } : note)) } : seen.entry
    if (extension === '.famd' && entry.pdf === null) return null
    const answer = famdOwner(entry)
    const typedArchive = TEXT.includes(extension) && !entry.notes.some((note) => note.file === name) ? entry.notes.find((note) => extensionOfName(note.file) === '.fanote') : null
    const file = extension === '.famd' ? entry.pdf : typedArchive?.file ?? name
    const row = rowOf(answer, entry, file)
    if (!row) return null
    const at = (other) => (other ? join(dir, other) : null)
    return { answer, entry, row, dir, file, archive: Boolean(typedArchive), pdfPath: at(entry.pdf), famdPath: at(entry.famd?.file) }
  }

  /**
   * The `.famd` of a note or PDF. Windows keeps `Heft.pdf` and `heft.famd` of another device apart: the PDF is `.fnw1-Heft.pdf`
   * there, and its handwriting has another name than the usual one. Everywhere else it is always the usual one.
   */
  const famdFor = async (relative) => {
    const { dir, name } = partsOf(relative)
    const usual = `${relative.slice(0, relative.length - extensionOfName(name).length)}.famd`
    if (extensionOfName(name) === '.famd') return relative
    try {
      if (await statOf(usual)) return usual
      const others = matching(await namesIn(dir), name).same.filter((other) => extensionOfName(other) === '.famd')
      return others.length === 1 && (isWindowsAlias(name) || isWindowsAlias(others[0])) ? join(dir, others[0]) : usual
    } catch { return usual }
  }

  /** Whether a conflict copy of `X.famd` lies beside it. */
  const copyBeside = async (dir, famdName) => {
    const stem = nameKey(originalName(famdName))
    return (await namesIn(dir)).some((other) => {
      const key = nameKey(originalName(other))
      return extensionOfName(other) === '.famd' && key.startsWith(stem) && KEPT_COPY.test(key.slice(stem.length))
    })
  }

  /**
   * The bytes of `X.famd` under their own name, on the disk and read back, before somebody changes or renames something.
   * `writing`: the note that claims the file and has such a copy already goes on writing without another one (11.6).
   */
  const keepCopy = async (asked, { writing = false } = {}) => {
    const { entry, famdPath, dir } = asked
    const pdfComes = entry.pdf !== null || (entry.pending ?? []).some((name) => extensionOfName(name) === '.pdf') || saysPdf(entry.famd)
    // Words count here as well: they can be somebody's only ones (a `.famd` that was opened as a note, one of another program).
    if (!famdPath || !(entry.famd?.marks || typedText(entry.famd?.text ?? '')) || !pdfComes) return null
    const bytes = await readBytes(famdPath)
    const hash = await sha256(bytes)
    if (own.get(famdPath) === hash) return null
    const { name } = partsOf(famdPath)
    if (writing && famdContradicts(entry) && await copyBeside(dir, name)) return null
    for (const whole of [false, true]) {
      const copy = join(dir, changedName(name, (original) => conflictFamdName(original.slice(0, -'.famd'.length), hash, whole)))
      await writeNew(copy, bytes).catch((error) => { if (error?.code !== 'EEXIST') throw error })
      if (sameBytes(await readBytes(copy), bytes)) return copy
    }
    throw new Error('The conflict copy of the handwriting could not be kept.')
  }

  /** After this app wrote `X.famd` following a copy: its bytes are no version of the PDF. */
  const wrote = async (famdPath) => {
    own.set(famdPath, await sha256(await readBytes(famdPath)))
    if (own.size > MOST_KEPT) own.delete(own.keys().next().value)
  }

  /** After any save of this app into `X.famd`: what was known of a file beside a text alone holds, so a save reads nothing for it. */
  const saved = async (famdPath) => {
    if (!plain.has(famdPath)) return
    const info = await statOf(famdPath).catch(() => null)
    if (info) plain.set(famdPath, signatureOf(info))
    else plain.delete(famdPath)
  }
  const isPlain = (famdPath) => plain.has(famdPath)

  /**
   * What a file operation on `relative` takes along: null (as ever), or `{ follow, asked }`. Keeps the copy first where the
   * table says so. Refuses with an error while a file of the name cannot be read.
   */
  const before = async (operation, relative) => {
    const asked = await ask(relative, { operation: true })
    if (!asked) return null
    const rule = asked.row[operation]
    if (rule === 'refused' && asked.answer.outcome === 'contradiction') throw famdRefusal('Es ist nicht sicher, ob die Handschrift zu dieser Notiz oder zum PDF mit demselben Namen gehört. Darum wird nichts geteilt.', 'contradiction')
    if (rule === 'refused' && asked.answer.outcome === 'damaged') throw famdRefusal('Die Handschrift unter diesem Namen lässt sich hier nicht lesen. Darum wird nichts geteilt.', 'damaged')
    if (rule === 'refused' && asked.answer.outcome === 'newer') throw famdRefusal(operation === 'duplicate'
      ? 'Die Handschrift dieser Notiz kommt von einer neueren Version der App. Darum wird die Notiz nicht dupliziert.'
      : 'Die Handschrift dieser Notiz kommt von einer neueren Version der App. Darum wird nichts geteilt.', 'newer')
    if (rule === 'refused') throw famdRefusal('Eine Datei mit diesem Namen ist gerade nicht lesbar. Nichts wurde geändert. Versuche es gleich noch einmal.', 'unreadable')
    if (rule.startsWith('copy-then')) await keepCopy(asked)
    return { follow: rule.endsWith('with-famd'), asked }
  }

  /** The free name for "Give the PDF its own name", or null when nothing is in the way of it (any more). */
  const pdfNameFor = async (pdfRelative) => {
    const { dir, name } = partsOf(pdfRelative)
    // As on this disk, and as the other devices know them.
    const taken = new Set([...(await namesIn(dir)).filter((other) => ASKED.includes(extensionOfName(other))), ...pendingIn(dir)].flatMap((other) => [nameKey(other), nameKey(originalName(other))]))
    const free = ownPdfName(originalName(name), taken)
    return free === null ? null : changedName(name, () => free)
  }

  return { ask, before, famdFor, isPlain, keepCopy, pdfNameFor, saved, wrote }
}

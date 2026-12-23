// Is the note here the one that was synced, although it was edited (or converted to an archive) since? Used for shares
// from before the vault of a share was noted, see `UserShareManager.vaultOf`. Unsure means no.
import { parseFamd, stripFamdPayload } from '../famd'
import { openFanote, type FanoteArchive } from '../fanote'
import { ENTRY_NOTE_FAMD, ENTRY_NOTE_MD } from '../fanote/manifest'
import { sha256Hex } from './crypto'
import { sharedTextMatches } from './share'
import { localizeTemplate, NOTE_TEMPLATES } from '../noteTemplates'

export type ProofFile = { path: string; bytes: Uint8Array }

/** Below this many bytes, equal files say nothing: two vaults can both hold an empty note or one with only a title. */
export const TELLING_BYTES = 64
/** The conversion writes this when it knows no date: it says nothing about which note it is. */
const NO_DATE = new Date(0).toISOString()

const archiveOf = (file: ProofFile): FanoteArchive | null => {
  if (!/\.fanote$/iu.test(file.path)) return null
  try { return openFanote(file.bytes) } catch { return null }
}

/** The texts of a note by kind: Markdown and handwriting are only compared with their own kind. */
const textsOf = async (file: ProofFile, archive: FanoteArchive | null): Promise<{ md?: string; famd?: string }> => {
  if (archive) {
    const read = async (name: string) => (archive.has(name) ? await archive.readText(name).catch(() => undefined) : undefined)
    return { md: await read(ENTRY_NOTE_MD), famd: await read(ENTRY_NOTE_FAMD) }
  }
  if (/\.(md|markdown)$/iu.test(file.path)) return { md: new TextDecoder().decode(file.bytes) }
  if (/\.famd$/iu.test(file.path)) return { famd: new TextDecoder().decode(file.bytes) }
  return {}
}

/**
 * What the lines of a note say about which note it is: headings and short labels say nothing, and dates and numbers are left
 * out, so a filled-in template line ("Datum: 22.12.") counts as the template's.
 */
const tellingLines = (text: string) => new Set(text.split(/\r\n?|\n/u).map((line) => line.trim())
  .filter((line) => !line.startsWith('#')).map((line) => line.replace(/[\d\s]+/gu, '')).filter((line) => line.length >= 12))

/** A stroke with fewer points (a dot, a comma) says nothing. */
const TELLING_POINTS = 4
/** So many different strokes of its own must be the same before handwriting tells a note. */
const TELLING_STROKES = 5

type Stroke = { key: string; y: number[] }

/**
 * The strokes of a handwriting page. `key`: every point's place across the page and its time, exactly as written; no two strokes
 * of a pen agree in that. `y` is in page units and compared apart: text typed above moves a stroke down as a whole.
 */
const strokesOf = (text: string | undefined): Stroke[] => {
  if (!text) return []
  let ink: { strokes?: unknown; sourceHeight?: unknown } | null | undefined
  try { ink = parseFamd(text).payload?.ink as typeof ink } catch { return [] }
  const height = Number(ink?.sourceHeight)
  if (!Array.isArray(ink?.strokes) || !(height > 0)) return []
  return ink.strokes.flatMap((stroke: { points?: Array<{ x: number; y: number; t?: number }> } | null) => {
    const points = Array.isArray(stroke?.points) ? stroke.points : []
    if (points.length < TELLING_POINTS || !points.every((point) => Number.isFinite(point?.x) && Number.isFinite(point.y))) return []
    return [{ key: points.map((point) => `${point.x},${point.t ?? ''}`).join(';'), y: points.map((point) => point.y * height) }]
  })
}

const sameShape = (a: Stroke, b: Stroke) => a.y.every((y, index) => Math.abs((y - a.y[0]) - (b.y[index] - b.y[0])) < 0.5)

/**
 * The same handwriting, for a note with hardly any words. Strokes that other notes hold too (pasted, a template) do not count.
 * `settled`: the shared version is the one last synced here. Then the note here is sent over it, so most of it must still be
 * here, as with a text. Otherwise both sides wrote since, and nothing is replaced without a copy: there it is enough that
 * more than half of the strokes here are the shared ones.
 */
const sameInk = (shared: string | undefined, here: string | undefined, settled: boolean, others: OtherNotes) => {
  const [before, now] = [shared, here].map((text) => strokesOf(text).filter((stroke) => !others.strokes.has(stroke.key)))
  const left = new Map<string, Stroke[]>()
  for (const stroke of now) left.set(stroke.key, [...left.get(stroke.key) ?? [], stroke])
  const different = new Set<string>()
  let same = 0
  for (const stroke of before) {
    const candidates = left.get(stroke.key) ?? []
    const index = candidates.findIndex((candidate) => sameShape(stroke, candidate))
    if (index < 0) continue
    candidates.splice(index, 1)
    different.add(stroke.key)
    same += 1
  }
  if (different.size < TELLING_STROKES) return false
  return same >= Math.ceil(before.length * 0.8) || (!settled && same * 2 > now.length)
}

/** What the other notes of the vault hold: a line, a stroke or an archive's creation time that is there too says nothing about this note. */
export type OtherNotes = { lines: Set<string>; strokes: Set<string>; created: Set<string> }

export const otherNotes = async (files: AsyncIterable<ProofFile>): Promise<OtherNotes> => {
  const others: OtherNotes = { lines: new Set(), strokes: new Set(), created: new Set() }
  const add = (text: string | undefined) => { if (text) for (const line of tellingLines(text)) others.lines.add(line) }
  for (const template of NOTE_TEMPLATES) for (const language of ['de', 'en'] as const) add(localizeTemplate(template, language).markdown)
  for await (const file of files) {
    const archive = archiveOf(file)
    if (archive) others.created.add(archive.manifest.created)
    const { md, famd } = await textsOf(file, archive)
    add(md)
    add(famd)
    for (const stroke of strokesOf(famd)) others.strokes.add(stroke.key)
  }
  return others
}

/** Enough lines for `sharedTextMatches`. */
const hasLinesToJudge = (text: string | undefined) => tellingLines(text ? stripFamdPayload(text) : '').size >= 3

/** At least one line of its own is in both texts. */
const sharesOwnLine = (shared: string, here: string, others: OtherNotes) => {
  const lines = tellingLines(here)
  return [...tellingLines(shared)].some((line) => lines.has(line) && !others.lines.has(line))
}

/** `exact`: the very same text, long enough to say something; otherwise most of its lines may do. Never a mere template. */
export const sameText = (shared: string | undefined, here: string | undefined, exact: boolean, others: OtherNotes) => {
  if (!shared?.trim() || here === undefined) return false
  const equal = shared.trimEnd() === here.trimEnd()
  if (exact ? !equal || shared.length < TELLING_BYTES : !sharedTextMatches(shared, here)) return false
  // A note of a few words has no line to judge by: there the whole text must be equal.
  return sharesOwnLine(shared, here, others) || (!exact && equal && tellingLines(shared).size === 0)
}

/** `settled`: `shared` is the version last synced here, see `sameInk`. */
export const recognisesNote = async (shared: ProofFile, here: ProofFile, exact: boolean, others: OtherNotes, settled = true): Promise<boolean> => {
  const sharedArchive = archiveOf(shared)
  const hereArchive = archiveOf(here)
  if (sharedArchive && hereArchive) {
    const { created } = sharedArchive.manifest
    // An archive keeps the moment it was created, to the millisecond, through every edit.
    if (created !== NO_DATE && created === hereArchive.manifest.created && !others.created.has(created)) return true
  } else if (hereArchive && shared.bytes.length >= (exact ? TELLING_BYTES : 1) && !/\.(md|markdown)$/iu.test(shared.path)) {
    // Converted: the ink or the PDF lies unchanged in the archive (a text is compared below).
    const sha256 = await sha256Hex(shared.bytes)
    if (Object.values(hereArchive.manifest.entries).some((entry) => entry.sha256 === sha256)) return true
  }
  const [before, now] = await Promise.all([textsOf(shared, sharedArchive), textsOf(here, hereArchive)])
  if (sameText(before.md, now.md, exact, others) || sameText(before.famd, now.famd, exact, others)) return true
  // Where there are enough words to judge by, they decide.
  return !exact && !hasLinesToJudge(before.famd) && sameInk(before.famd, now.famd, settled, others)
}

/** Whether a file that is here byte for byte says that this is the vault: not when it is small, or a note without a line of its own. */
export const isTelling = async (file: ProofFile, others: () => Promise<OtherNotes>) => {
  if (file.bytes.length < TELLING_BYTES) return false
  if (!/\.(md|markdown|famd)$/iu.test(file.path)) return true
  const text = new TextDecoder().decode(file.bytes)
  return sharesOwnLine(text, text, await others())
}

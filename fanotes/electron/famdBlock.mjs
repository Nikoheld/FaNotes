/**
 * The handwriting inside an old `X.md` ("the block"): what reading cuts off the end of the text, with the line breaks before it.
 * A save of the text and a write of the sync must not lose it. Pure, for the desktop and the web app, each with its own parser
 * (`{ parseFamd, stripFamdPayload }` of famd.cjs or src/lib/famd.ts).
 */
import { famdHolds, inked, sorted } from './famdOwner.mjs'

const filled = (value) => Array.isArray(value) && value.length > 0
/** What the app writes into every payload. Anything else in it is something somebody drew or set. */
const WITH_EVERY_SAVE = new Set(['schema', 'updatedAt', 'worksheets', 'pageStats'])
/** Statistics are small: a longer block is not parsed to find out that it holds more. */
const STATISTICS_MAX = 64 * 1024

/**
 * Where a block starts that reading leaves in the text, or -1: the last two lines are a header and its payload, of a later format
 * (`fanotes-famd:v3`) or behind other text on the header's line. A header in a sentence, or one without a payload, is text.
 */
const shownAt = (body) => {
  if (!body.includes('fanotes-famd:')) return -1
  const payloadAt = body.lastIndexOf('\n') + 1
  if (payloadAt === 0 || body[payloadAt] !== '{') return -1
  const ours = body.startsWith('{"schema":"fanotes-famd-v', payloadAt)
  const lineAt = body.lastIndexOf('\n', payloadAt - 2) + 1
  const line = body.slice(lineAt, payloadAt)
  const later = /^\uFEFF?<!-- fanotes-famd:v(?![12] )\d+ chars=\d+(?: [^\s=]+=\S+)* -->\r?\n$/u.test(line)
  if (!later && !(ours && /<!--\s*fanotes-famd:v[12]\s[^\n]*$/u.test(line))) return -1
  return lineAt + line.lastIndexOf('<!--')
}

/** `text`, then `shown` (a block that reading leaves in the text), then `hidden` (one it cuts off): together the file, without its byte order mark. */
const partsOf = (source, { stripFamdPayload }) => {
  const from = source.charCodeAt(0) === 0xfeff ? 1 : 0
  const body = Math.max(from, stripFamdPayload(source).length)
  const hidden = source.slice(body).trim() ? source.slice(body) : ''
  const at = shownAt(source.slice(0, body).trimEnd())
  const text = Math.max(from, at < 0 ? body : source.slice(0, at).trimEnd().length)
  return { text: source.slice(from, text), shown: at < 0 ? '' : source.slice(text, hidden ? body : source.length), hidden }
}

/** Certainly nothing but page statistics. One that is damaged may have held more. */
const statisticsOnly = (block, { parseFamd }) => {
  if (block.length > STATISTICS_MAX) return false
  try {
    const stored = JSON.parse(block.slice(block.indexOf('{')))
    return Object.entries(stored).every(([key, value]) => (
      WITH_EVERY_SAVE.has(key) || value === null || (Array.isArray(value) && !value.length)
      || (key === 'ink' && !inked(value) && ![value.strokes, value.sections, value.hidden].some(filled))
    )) && Boolean(parseFamd(block).payload)
  } catch { return false }
}

/** The block of a `.md` with the text in front of it (`partsOf`), or null when there is none, or only statistics. Plain notes are not looked through. */
export const blockOf = (source, parser) => {
  if (typeof source !== 'string' || !source.includes('fanotes-famd')) return null
  const parts = partsOf(source, parser)
  if (parts.hidden && statisticsOnly(parts.hidden, parser)) parts.hidden = ''
  return parts.shown || parts.hidden ? parts : null
}

const toLf = (text) => text.replace(/\r\n?/gu, '\n')

/**
 * `stored` with `text` as its new text and the block behind it, byte for byte, whether anybody can read it or not. null when it has
 * no block. The text gets the line endings of the one before, and the file keeps its byte order mark.
 */
export const textBesideBlock = (stored, text, parser) => {
  const block = blockOf(stored, parser)
  if (!block) return null
  const { shown, hidden } = block
  const first = shown || hidden
  // The line breaks of the text itself; in a note of one line, or none, those in front of the block.
  const before = block.text.includes('\n') ? block.text : first.slice(0, first.length - first.trimStart().length)
  const breaks = before.split('\n').length - 1
  const crlf = before.split('\r\n').length - 1 > breaks / 2
  const ended = (part) => (crlf ? toLf(part).replace(/\n/gu, '\r\n') : toLf(part))
  const next = toLf(text).replace(/^\uFEFF/u, '').trimEnd()
  // In a note without text the block has no line breaks in front.
  const behind = (part, kept) => `${ended(part)}${part && !block.text && !/^\s/u.test(kept) ? ended('\n\n') : ''}${kept}`
  let written
  const kept = shown.trim()
  // The window shows a block of a later format, so it comes back with the text. It is there once, in its own bytes.
  const at = shown ? next.lastIndexOf(toLf(kept)) : -1
  if (at >= 0) {
    const rest = next.slice(at + toLf(kept).length)
    written = `${ended(next.slice(0, at))}${kept}${rest ? ended(`${rest}\n`) : shown.slice(shown.trimEnd().length)}`
  } else written = behind(next, first)
  if (shown) written += hidden
  written = `${stored.charCodeAt(0) === 0xfeff ? '\uFEFF' : ''}${written}`
  // Read again, the block has to start where it was put. Otherwise part of the text, or the block, would be taken for the other.
  if (parser.stripFamdPayload(written) !== written.slice(0, written.length - hidden.length).trimEnd()) {
    throw new Error('Die Notiz konnte nicht gelesen werden und wurde nicht überschrieben.')
  }
  return written
}

/** Of a payload and of its `ink`: what never counts (FANOTE_FORMAT.md 11.7), and what `famdHolds` or the lines below compare. */
const NOT_COMPARED = {
  payload: new Set(['schema', 'updatedAt', 'pageStats', 'worksheets', 'noteBackups', 'ink', 'textFields', 'annotations', 'noteLinks']),
  ink: new Set(['updatedAt', 'strokes']),
}
const ORIGIN = ['sourceWidth', 'sourceHeight', 'sourceOriginX', 'sourceOriginY']
/** The payload as it stands in the file: the parsers leave out what they do not know. */
const rawOf = (block) => {
  const [header, chars] = /<!--[^\n]*?chars=(\d+)[^\n]*\n/u.exec(block)
  const start = block.indexOf(header) + header.length
  return JSON.parse(block.slice(start, start + Number(chars)))
}
const same = (left, right) => JSON.stringify(sorted(left ?? null)) === JSON.stringify(sorted(right ?? null))
/** Every other field of `mine`, known here or not, is in `there` with the same value. More may be there, but no other page. */
const sameFields = (there, mine) => {
  const backups = new Set((there.noteBackups ?? []).map((item) => JSON.stringify(sorted(item))))
  const held = (left, right, skip) => Object.keys(right ?? {}).every((key) => skip.has(key) || same(left?.[key], right[key]))
  return held(there, mine, NOT_COMPARED.payload) && held(there.ink, mine.ink, NOT_COMPARED.ink)
    && (!mine.ink || ORIGIN.every((key) => same(there.ink?.[key], mine.ink[key])))
    && (mine.noteBackups ?? []).every((item) => backups.has(JSON.stringify(sorted(item))))
}

/**
 * Whether `next` in the place of `here` takes something of the block away: a stroke, box, mark, link or any other field that is
 * missing or another one, or one of the two blocks cannot be read. In doubt it does. `compareUpTo`: blocks of more characters together count as
 * different without a look at their strokes, where that would hold up the window.
 */
export const blockGoes = (here, next, parser, compareUpTo = Infinity) => {
  const mine = blockOf(here, parser)
  if (!mine) return false
  const there = typeof next === 'string' ? blockOf(next, parser) : null
  if (!there) return true
  if (mine.shown.trim() === there.shown.trim() && mine.hidden.trim() === there.hidden.trim()) return false
  if (mine.shown || !there.hidden || mine.hidden.length + there.hidden.length > compareUpTo) return true
  const read = new Map()
  const once = { ...parser, parseFamd: (source) => { if (!read.has(source)) read.set(source, parser.parseFamd(source)); return read.get(source) } }
  try {
    return [there, mine].some(({ hidden }) => !once.parseFamd(hidden).payload) || !famdHolds(there.hidden, mine.hidden, once) || !sameFields(rawOf(there.hidden), rawOf(mine.hidden))
  } catch { return true }
}

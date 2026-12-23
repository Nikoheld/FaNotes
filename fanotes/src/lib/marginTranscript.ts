import { markCorrectedLine } from './pageReading'
import { parseTranscriptLine } from './searchInkAnchor'

const MARGIN_LINE_LIMIT = 80

export type MarginLine = {
  y: number | null
  text: string
}

/** Lines of the invisible transcript, in page order, for the margin. */
export const marginLinesFromTranscript = (transcript: string): MarginLine[] => (
  transcript.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
    const parsed = parseTranscriptLine(line)
    return { y: parsed.y, text: parsed.text }
  }).filter((line) => line.text).slice(0, MARGIN_LINE_LIMIT)
)

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

/**
 * Replace a word in the transcript. `lineIndex` is the index of the line in
 * `marginLinesFromTranscript` (the margin the user clicked in); only that line
 * changes; it keeps its page position and is marked as corrected (`isCorrectedLine`). `occurrence` picks which equal
 * word of that line (0 = first). Without `lineIndex` the first match anywhere
 * is replaced.
 */
export const replaceTranscriptWord = (
  transcript: string,
  from: string,
  to: string,
  lineIndex?: number,
  occurrence = 0,
) => {
  if (!from) return transcript
  const pattern = new RegExp(`(^|\\s)${escapeRegExp(from)}(?=\\s|$)`, 'gu')
  // A replacer function keeps `$&`, `$1` and friends in the correction literal.
  const replaceIn = (text: string, nth: number) => {
    let seen = -1
    return text.replace(pattern, (match, lead: string) => {
      seen += 1
      return seen === nth ? `${lead}${to}` : match
    })
  }
  if (lineIndex === undefined) return replaceIn(transcript, 0)
  const lines = transcript.split('\n')
  let visible = -1
  for (let at = 0; at < lines.length; at += 1) {
    const trimmed = lines[at].trim()
    if (!trimmed) continue
    const parsed = parseTranscriptLine(trimmed)
    if (!parsed.text) continue
    visible += 1
    if (visible < lineIndex) continue
    const text = replaceIn(parsed.text, occurrence)
    if (text === parsed.text) break
    const prefix = parsed.y === null ? '' : trimmed.slice(0, trimmed.indexOf('\t') + 1)
    lines[at] = `${prefix}${text}`
    lines[at] = markCorrectedLine(lines, at)
    break
  }
  return lines.join('\n')
}

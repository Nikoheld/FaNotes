/** Locate a vault-search hit inside an invisible handwriting transcript. */

import { germanIndexOf } from './germanSearch'

export type InkSearchAnchor = {
  /** 0 at the top of the page, 1 at the bottom. */
  y: number
}

const POSITIONED_LINE = /^(\d+(?:\.\d+)?)\t(.*)$/u

export const formatTranscriptLine = (y: number, text: string) => {
  const clamped = Math.min(1, Math.max(0, y))
  const body = text.replace(/\s+/gu, ' ').trim()
  return `${clamped.toFixed(4)}\t${body}`
}

/** Every line has four decimals; a fifth one marks words the user corrected. Older versions read both the same way. */
const CORRECTED_LINE = /^\d+\.\d{5}\t/u
export const isCorrectedLine = (line: string) => CORRECTED_LINE.test(line.trim())

export const parseTranscriptLine = (line: string): { y: number | null; text: string } => {
  const match = POSITIONED_LINE.exec(line.trim())
  if (!match) return { y: null, text: line.trim() }
  const y = Number(match[1])
  if (!Number.isFinite(y)) return { y: null, text: line.trim() }
  return { y: Math.min(1, Math.max(0, y)), text: match[2].trim() }
}

/**
 * A line without a stored position sits between its positioned neighbours:
 * interpolate by line index between the nearest positioned lines on each side.
 * With no positioned neighbour at all, spread the lines evenly over the page.
 */
export const estimatedLineY = (lines: ReadonlyArray<{ y: number | null }>, index: number): number => {
  const own = lines[index]?.y
  if (own !== null && own !== undefined) return own
  let before = -1
  for (let at = index - 1; at >= 0; at -= 1) {
    if (lines[at].y !== null) { before = at; break }
  }
  let after = -1
  for (let at = index + 1; at < lines.length; at += 1) {
    if (lines[at].y !== null) { after = at; break }
  }
  if (before >= 0 && after >= 0) {
    const from = lines[before].y as number
    const to = lines[after].y as number
    return from + (to - from) * ((index - before) / (after - before))
  }
  if (before >= 0) return lines[before].y as number
  if (after >= 0) return lines[after].y as number
  if (lines.length === 1) return 0.15
  return index / (lines.length - 1)
}

/** The page position of the first transcript line that contains `query`. */
export const inkAnchorForQuery = (transcript: string, query: string): InkSearchAnchor | null => {
  const needle = query.trim().toLocaleLowerCase('de-DE')
  if (needle.length < 2 || !transcript.trim()) return null
  const lines = transcript.split('\n').map((line) => line.trim()).filter(Boolean)
  if (!lines.length) return null
  const parsed = lines.map(parseTranscriptLine)
  const index = parsed.findIndex((line) => germanIndexOf(line.text.toLocaleLowerCase('de-DE'), needle) >= 0)
  if (index < 0) return null
  return { y: estimatedLineY(parsed, index) }
}

const TRANSCRIPT_POSITION = /^[ \t]*\d+(?:\.\d+)?\t/gmu

/** Drop the page-position prefix so a search hit shows the written words. */
export const readableTranscript = (transcript: string) => transcript.replace(TRANSCRIPT_POSITION, '')

/**
 * A hit in the note text shows that text. A hit only in the handwriting
 * transcript shows those words. The filename line is for a path match.
 */
export const noteSearchExcerpt = ({
  relativePath,
  content,
  transcript,
  needle,
  queryLength,
  excerpt,
}: {
  relativePath: string
  content: string
  transcript: string
  needle: string
  queryLength: number
  excerpt: (text: string, index: number, queryLength: number) => string
}): string => {
  const contentIndex = germanIndexOf(content.toLocaleLowerCase('de-DE'), needle)
  if (contentIndex >= 0) return excerpt(content, contentIndex, queryLength)
  const readable = readableTranscript(transcript)
  const readableIndex = germanIndexOf(readable.toLocaleLowerCase('de-DE'), needle)
  if (readableIndex >= 0) return excerpt(readable, readableIndex, queryLength)
  return `Dateiname · ${relativePath}`
}

export const scrollTopForNormalizedY = (scrollHeight: number, clientHeight: number, y: number) => {
  const span = Math.max(0, scrollHeight - clientHeight)
  const clamped = Math.min(1, Math.max(0, y))
  return Math.round(Math.min(span, Math.max(0, clamped * scrollHeight - clientHeight / 2)))
}

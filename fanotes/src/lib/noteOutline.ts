import { parseMarkdownHeadings } from './markdownHeadings'
import { parseNoteTags } from './noteTags'

export type NoteOutlineHeading = {
  level: number
  title: string
  line: number
}

/** Headings as the editor sees them (see markdownHeadings.ts): code is skipped, `C#` is no heading, `#` alone is an empty one. */
export const parseNoteOutline = (content: string): NoteOutlineHeading[] => (
  parseMarkdownHeadings(content).map((heading) => ({ level: heading.level, title: heading.text, line: heading.line }))
)

export const outlineTagsFromNote = (content: string): string[] => parseNoteTags(content)

export const revealDocumentLine = (
  doc: { lines: number; line: (number: number) => { from: number } },
  line: number,
): { line: number; from: number } | null => {
  if (!doc || !Number.isSafeInteger(doc.lines) || doc.lines < 1) return null
  if (!Number.isFinite(line)) return null
  const clamped = Math.min(Math.max(1, Math.trunc(line)), doc.lines)
  return { line: clamped, from: doc.line(clamped).from }
}

/**
 * Reviewable diff for AI edits. The result is cut into "same" text and "change" hunks.
 * Each hunk can be accepted or rejected on its own; rejected hunks keep the original text,
 * so applying nothing leaves the note byte-for-byte as it was.
 */

export type DiffHunk = { id: number; before: string; after: string }
export type DiffSegment = { kind: 'same'; text: string } | { kind: 'change'; hunk: DiffHunk }
export type TextChange = { from: number; to: number; insert: string }

/** Above this many cells the exact diff is skipped and the middle part becomes one hunk. */
const MAX_CELLS = 4_000_000

const tokenize = (text: string): string[] => text.match(/\s+|[\p{L}\p{N}_'’]+|[^\s\p{L}\p{N}_'’]/gu) ?? []
const splitLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/gu) ?? []

type Op = { op: 'eq' | 'del' | 'ins'; text: string }

/** Longest-common-subsequence diff of two token lists. Trims shared head and tail first. */
const diffTokens = (a: readonly string[], b: readonly string[]): Op[] => {
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1
  const ops: Op[] = a.slice(0, head).map((text) => ({ op: 'eq' as const, text }))
  const am = a.slice(head, a.length - tail)
  const bm = b.slice(head, b.length - tail)
  if (am.length === 0 || bm.length === 0 || (am.length + 1) * (bm.length + 1) > MAX_CELLS) {
    am.forEach((text) => ops.push({ op: 'del', text }))
    bm.forEach((text) => ops.push({ op: 'ins', text }))
  } else {
    const width = bm.length + 1
    const table = new Uint32Array((am.length + 1) * width)
    for (let i = am.length - 1; i >= 0; i -= 1) {
      for (let j = bm.length - 1; j >= 0; j -= 1) {
        table[i * width + j] = am[i] === bm[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < am.length && j < bm.length) {
      if (am[i] === bm[j]) { ops.push({ op: 'eq', text: am[i] }); i += 1; j += 1 }
      else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) { ops.push({ op: 'del', text: am[i] }); i += 1 }
      else { ops.push({ op: 'ins', text: bm[j] }); j += 1 }
    }
    while (i < am.length) { ops.push({ op: 'del', text: am[i] }); i += 1 }
    while (j < bm.length) { ops.push({ op: 'ins', text: bm[j] }); j += 1 }
  }
  b.slice(b.length - tail).forEach((text) => ops.push({ op: 'eq', text }))
  return ops
}

/** Line diff first (cheap, keeps unchanged paragraphs out of the word diff), then words inside changed blocks. */
export const diffOps = (before: string, after: string): Op[] => {
  const lineOps = diffTokens(splitLines(before), splitLines(after))
  const out: Op[] = []
  let index = 0
  while (index < lineOps.length) {
    if (lineOps[index].op === 'eq') { out.push(...tokenize(lineOps[index].text).map((text) => ({ op: 'eq' as const, text }))); index += 1; continue }
    let del = ''
    let ins = ''
    while (index < lineOps.length && lineOps[index].op !== 'eq') {
      if (lineOps[index].op === 'del') del += lineOps[index].text
      else ins += lineOps[index].text
      index += 1
    }
    out.push(...diffTokens(tokenize(del), tokenize(ins)))
  }
  return out
}

/**
 * Builds the segments. Changes separated only by whitespace or a single short word are merged,
 * so a rewritten sentence is one hunk instead of ten word-sized ones.
 */
export const diffText = (before: string, after: string): DiffSegment[] => {
  if (before === after) return before ? [{ kind: 'same', text: before }] : []
  const ops = diffOps(before, after)
  type Chunk = { same: boolean; before: string; after: string }
  const chunks: Chunk[] = []
  for (const op of ops) {
    const same = op.op === 'eq'
    const last = chunks[chunks.length - 1]
    if (last && last.same === same) {
      if (op.op !== 'ins') last.before += op.text
      if (op.op !== 'del') last.after += op.text
    } else {
      chunks.push({ same, before: op.op === 'ins' ? '' : op.text, after: op.op === 'del' ? '' : op.text })
    }
  }
  // Merge changes that sit next to each other with only a little unchanged text between them.
  const merged: Chunk[] = []
  chunks.forEach((chunk, index) => {
    const previous = merged[merged.length - 1]
    const bridge = chunk.same && previous && !previous.same && index < chunks.length - 1 && chunk.before.trim().split(/\s+/u).filter(Boolean).length <= 1 && !chunk.before.includes('\n')
    if (bridge) { previous.before += chunk.before; previous.after += chunk.after; return }
    if (!chunk.same && previous && !previous.same) { previous.before += chunk.before; previous.after += chunk.after; return }
    merged.push({ ...chunk })
  })
  let id = 0
  return merged.map((chunk): DiffSegment => chunk.same ? { kind: 'same', text: chunk.before } : { kind: 'change', hunk: { id: id++, before: chunk.before, after: chunk.after } })
}

export const hunksOf = (segments: readonly DiffSegment[]): DiffHunk[] => segments.flatMap((segment) => segment.kind === 'change' ? [segment.hunk] : [])

/** The text with every accepted hunk applied and every other hunk left as it was. */
export const applyHunks = (segments: readonly DiffSegment[], accepted: ReadonlySet<number>): string => segments
  .map((segment) => segment.kind === 'same' ? segment.text : accepted.has(segment.hunk.id) ? segment.hunk.after : segment.hunk.before)
  .join('')

/** Edits against the original text for the accepted hunks only (one editor transaction, so one undo step). */
export const changesFor = (segments: readonly DiffSegment[], accepted: ReadonlySet<number>, offset = 0): TextChange[] => {
  const changes: TextChange[] = []
  let position = offset
  for (const segment of segments) {
    if (segment.kind === 'same') { position += segment.text.length; continue }
    const { hunk } = segment
    if (accepted.has(hunk.id)) changes.push({ from: position, to: position + hunk.before.length, insert: hunk.after })
    position += hunk.before.length
  }
  return changes
}

/** Applies editor-style changes (positions refer to the original) to a string. */
export const applyChanges = (text: string, changes: readonly TextChange[]): string => {
  let result = ''
  let cursor = 0
  for (const change of [...changes].sort((a, b) => a.from - b.from)) {
    result += text.slice(cursor, change.from) + change.insert
    cursor = change.to
  }
  return result + text.slice(cursor)
}

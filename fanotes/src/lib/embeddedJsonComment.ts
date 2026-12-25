/**
 * HTML-comment blocks that store JSON (`<!-- fanotes-…` … `-->`).
 * User text inside the JSON may itself contain `-->`. The closer is the one
 * after the JSON object, not the first three characters.
 */
export type EmbeddedJsonComment = {
  start: number
  jsonStart: number
  jsonEnd: number
  end: number
}

export const locateEmbeddedJsonComment = (source: string, startMarker: string): EmbeddedJsonComment | null => {
  if (typeof source !== 'string' || !source || !startMarker) return null
  const start = source.indexOf(startMarker)
  if (start < 0) return null
  let index = start + startMarker.length
  while (index < source.length && /\s/u.test(source[index])) index += 1
  if (source[index] !== '{') return null
  const jsonStart = index
  let depth = 0
  let inString = false
  let escape = false
  for (; index < source.length; index += 1) {
    const char = source[index]
    if (inString) {
      if (escape) {
        escape = false
        continue
      }
      if (char === '\\') {
        escape = true
        continue
      }
      if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      continue
    }
    if (char === '{') depth += 1
    else if (char === '}') {
      depth -= 1
      if (depth === 0) {
        const jsonEnd = index + 1
        let closer = jsonEnd
        while (closer < source.length && /\s/u.test(source[closer])) closer += 1
        if (!source.startsWith('-->', closer)) return null
        return { start, jsonStart, jsonEnd, end: closer + 3 }
      }
    }
  }
  return null
}

/**
 * JSON for the inside of such a block. `>` is written as `>`, so a note text with `-->` can never end the
 * comment early for readers that look for the first closer (other FaNotes apps, Markdown renderers, comment
 * strippers). `>` only occurs inside JSON strings, so this is the same JSON value.
 */
export const stringifyForComment = (value: unknown, space: number = 2): string => JSON.stringify(value, null, space).replace(/>/gu, '\\u003e')

/**
 * `next` (a freshly written managed note) with the text that stood around the block in `previous`. The user may have
 * written something above or below it; a save of the list must not take that away. A note that had no block yet (its
 * heading at most aside) keeps its text in front of the new block.
 */
export const keepTextAroundBlock = (previous: string | null | undefined, next: string, startMarker: string): string => {
  const fresh = locateEmbeddedJsonComment(next, startMarker)
  if (!fresh || !previous?.trim()) return next
  const block = next.slice(fresh.start, fresh.end)
  const old = locateEmbeddedJsonComment(previous, startMarker)
  if (old) return previous.slice(0, old.start) + block + previous.slice(old.end)
  if (previous.includes(startMarker) || next.startsWith(previous.trim())) return next
  return `${previous.trimEnd()}\n\n${block}\n`
}

/** Fields of a stored entry that this version does not know (a newer app wrote them): kept through every read and save. */
export const unknownFields = (raw: object, known: ReadonlySet<string>): Record<string, unknown> => (
  Object.fromEntries(Object.entries(raw).filter(([key, value]) => !known.has(key) && value !== undefined && key !== '__proto__'))
)

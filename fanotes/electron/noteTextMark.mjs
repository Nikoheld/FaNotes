// When two versions of a note's text count as the same, and a short mark for one version. The renderer (open tabs,
// src/lib/externalTabs.mjs) and the main process (a save that expects a certain version in the file) compare with it.

/** Line endings and trailing whitespace carry no meaning when two versions of a note are compared (the vault trims them on read). */
export const normalizeNoteText = (text) => (typeof text === 'string' ? text : '')
  .replace(/\r\n?/gu, '\n')
  .replace(/\s+$/u, '')

export const sameNoteText = (left, right) => normalizeNoteText(left) === normalizeNoteText(right)

/** A short stand-in for a note text, so the memory of own writes does not hold several copies of a large note. */
export const noteTextFingerprint = (text) => {
  const body = normalizeNoteText(text)
  let hash = 0x811c9dc5
  for (let index = 0; index < body.length; index += 1) {
    hash ^= body.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${body.length}:${(hash >>> 0).toString(16)}`
}

/**
 * The edges of a handwriting section as every reader takes them (src/lib/inkSections.ts, electron/note-insert, and
 * `readSectionList` in android/core/.../InkSections.kt; the cases of all are in scripts/fixtures/section-read-cases.json).
 *
 * A head above the page is read as one at its top, however far above: raising a section used to round to whole px and could
 * leave it there, and a reader that skipped the section lost the handwriting folded away in it. When the whole head is above
 * the page it keeps its height. Null: these are no edges, and the entry is kept as it is stored.
 */
export const readSectionEdges = (rawTop, rawBodyTop) => {
  const [top, bodyTop] = [Number(rawTop), Number(rawBodyTop)]
  if (!Number.isFinite(top) || !Number.isFinite(bodyTop) || bodyTop <= top) return null
  const read = top < 0 ? { top: 0, bodyTop: bodyTop > 0 ? bodyTop : bodyTop - top } : { top, bodyTop }
  return read.bodyTop > 1.5 ? null : read
}

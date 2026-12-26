import { parseNoteTags } from './noteTags'

/** So many notes are asked for at once. */
export const TAG_SCAN_BATCH = 16

/**
 * The tags of notes that are not open. The desktop remembers them by file time and size and reads only a note's text for
 * the others (electron/note-tags.cjs). A note that cannot be read, or is gone, is not in the answer.
 */
export const readNoteTags = async (paths: readonly string[]): Promise<Record<string, string[]>> => {
  const found: Record<string, string[]> = {}
  const { readNoteTagSources, rememberNoteTags } = window.fanotes
  if (!readNoteTagSources) {
    await Promise.all(paths.map(async (path) => {
      try { found[path] = parseNoteTags(await window.fanotes.readFile(path)) } catch { /* unreadable or gone: skip */ }
    }))
    return found
  }
  for (let start = 0; start < paths.length; start += TAG_SCAN_BATCH) {
    const batch = paths.slice(start, start + TAG_SCAN_BATCH)
    const sources = await readNoteTagSources(batch).catch(() => [])
    const learned: Array<{ path: string; key: string; tags: string[] }> = []
    sources.forEach((source, index) => {
      if (!source) return
      if (source.tags) { found[batch[index]] = source.tags; return }
      const tags = parseNoteTags(source.text ?? '')
      found[batch[index]] = tags
      if (source.key) learned.push({ path: batch[index], key: source.key, tags })
    })
    if (learned.length) void rememberNoteTags?.(learned).catch(() => undefined)
  }
  return found
}

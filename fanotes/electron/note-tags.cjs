'use strict'

// The tags of the vault's Markdown notes, remembered over restarts by file time and size. The window asks for them at every
// start; a note that did not change is answered from here, and of any other one only its text is read: `note.md` out of the
// archive, never the whole note (opening every typed note unpacked 755 MB for 60 notes with attachments).
// The window finds the tags in the text (src/lib/noteTags.ts) and tells them back. Derived data: a lost file costs one scan.

const fsp = require('node:fs/promises')
const path = require('node:path')

const VERSION = 1
const MAX_NOTES = 20_000
const MAX_FILE_BYTES = 16 * 1024 * 1024

const keyOf = (info) => `${info.size}:${Math.trunc(info.mtimeMs)}`
const isTags = (value) => Array.isArray(value) && value.length <= 2_000 && value.every((tag) => typeof tag === 'string' && tag.length <= 80)

/**
 * options: { fileFor(root) -> path of the memory; appVersion (another one reads every note again: it may find other tags);
 *            locate(relative) -> { target, archive: whether target is a .fanote, live: path of the note's text while it is open, or null };
 *            readText(file) -> text; readArchiveText(file) -> { text, info };  save(path, produce) }
 */
const createNoteTags = (options) => {
  const vaults = new Map()

  const load = (root) => {
    let loading = vaults.get(root)
    if (!loading) {
      loading = (async () => {
        const notes = new Map()
        try {
          const file = options.fileFor(root)
          if ((await fsp.lstat(file)).size > MAX_FILE_BYTES) return notes
          const parsed = JSON.parse(await fsp.readFile(file, 'utf8'))
          if (parsed?.version !== VERSION || parsed.app !== options.appVersion || !parsed.notes || typeof parsed.notes !== 'object') return notes
          for (const [relative, record] of Object.entries(parsed.notes)) {
            if (Array.isArray(record) && typeof record[0] === 'string' && isTags(record[1])) notes.set(relative, { key: record[0], tags: record[1] })
          }
        } catch { /* none yet, or damaged: every note is read once */ }
        return notes
      })()
      vaults.set(root, loading)
    }
    return loading
  }

  const sourceOf = async (notes, relative) => {
    const { target, archive, live } = await options.locate(relative)
    // An open note may be ahead of its archive: read as it is now, and remembered only when the archive says the same.
    if (live) {
      const text = await options.readText(live).catch(() => null)
      if (text !== null) {
        const saved = await options.readArchiveText(target).catch(() => null)
        return { text, key: saved?.text === text ? keyOf(saved.info) : null }
      }
    }
    const info = await fsp.stat(target)
    const known = notes.get(relative)
    if (known?.key === keyOf(info)) return { tags: known.tags }
    if (archive) {
      const read = await options.readArchiveText(target)
      return { text: read.text, key: keyOf(read.info) }
    }
    const text = await options.readText(target)
    // Written while it was read: the text counts, but it is not remembered under either time.
    return { text, key: keyOf(await fsp.stat(target)) === keyOf(info) ? keyOf(info) : null }
  }

  return {
    /** For every path `{ tags }`, `{ text, key }` (tell the tags back with `key`, unless it is null) or null when it cannot be read. */
    async sources(root, relatives) {
      const notes = await load(root)
      return Promise.all(relatives.map((relative) => sourceOf(notes, relative).catch(() => null)))
    },
    async remember(root, records) {
      const notes = await load(root)
      let changed = false
      for (const { path: relative, key, tags } of records) {
        if (typeof relative !== 'string' || relative.length > 4096 || typeof key !== 'string' || !/^\d+:\d+$/u.test(key) || !isTags(tags)) continue
        notes.delete(relative)
        notes.set(relative, { key, tags })
        changed = true
      }
      while (notes.size > MAX_NOTES) notes.delete(notes.keys().next().value)
      if (!changed) return
      options.save(path.resolve(options.fileFor(root)), () => {
        const text = JSON.stringify({ version: VERSION, app: options.appVersion, notes: Object.fromEntries([...notes].map(([relative, { key, tags }]) => [relative, [key, tags]])) })
        return { body: text, text }
      })
    },
  }
}

module.exports = { createNoteTags }

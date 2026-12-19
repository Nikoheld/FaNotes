'use strict'
// The files the import of old notes wrote a short while ago, so the vault watcher does not announce them as new files
// from outside. A file is added before it is written: the watcher can see it at once.

/** How long the watcher may need to see a file (without file events it looks every 20 s to 2 min). */
const KEEP_MS = 5 * 60_000

const createImporterFiles = ({ now = Date.now } = {}) => {
  let vault = null
  const files = new Map()
  const forget = () => { for (const [file, at] of files) if (now() - at >= KEEP_MS) files.delete(file) }
  return {
    add(root, paths) {
      if (root !== vault) { files.clear(); vault = root }
      forget()
      for (const file of paths) files.set(file, now())
    },
    /** Those of `paths` the import wrote; `paths` null: all it wrote (the watcher's own list was cut). */
    among(root, paths) {
      if (root !== vault) return []
      forget()
      return paths ? paths.filter((file) => files.has(file)) : [...files.keys()]
    },
  }
}

module.exports = { KEEP_MS, createImporterFiles }

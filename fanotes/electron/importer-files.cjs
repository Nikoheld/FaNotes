'use strict'
// The files the import of old notes wrote or restored a short while ago, so the vault watcher does not announce them
// as new files from outside or use them as a fresh import trigger. A file is added before it is written: the watcher
// can see it at once. Restorations carry signatures, so a different external version is never hidden.

/** How long a confirmed restoration may need to be seen (without file events it looks every 20 s to 2 min). */
const KEEP_MS = 5 * 60_000

const createImporterFiles = ({ now = Date.now } = {}) => {
  let vault = null
  const files = new Map()
  const restorations = new Map()
  const useRoot = (root) => { if (root !== vault) { files.clear(); restorations.clear(); vault = root } }
  const signaturesOf = (signatures) => new Set((Array.isArray(signatures) ? signatures : [signatures]).filter((value) => typeof value === 'string'))
  const forget = () => {
    for (const [file, at] of files) if (now() - at >= KEEP_MS) files.delete(file)
    // A pending operation can take arbitrarily long on a network drive. Only confirmed markers expire.
    for (const [file, marker] of restorations) if (!marker.pending && now() - marker.at >= KEEP_MS) restorations.delete(file)
  }
  return {
    add(root, paths) {
      useRoot(root)
      forget()
      for (const file of paths) files.set(file, now())
    },
    /** Mark the expected destination before moving/writing it. Pending additions defer their watcher signature. */
    beginRestoration(root, file, signatures = []) {
      useRoot(root)
      forget()
      if (typeof file === 'string') restorations.set(file, { at: now(), pending: true, signatures: signaturesOf(signatures) })
    },
    /** Confirm the actual destination signature, or drop the marker after a failure so a deferred external file reports. */
    finishRestoration(root, file, moved, signatures = null) {
      if (root !== vault) return
      forget()
      const marker = restorations.get(file)
      if (!marker) return
      if (!moved) { restorations.delete(file); return }
      const values = signaturesOf(signatures)
      if (values.size) marker.signatures = values
      marker.pending = false
      marker.at = now()
    },
    isRestorationPending(root, file) {
      if (root !== vault) return false
      forget()
      return restorations.get(file)?.pending === true
    },
    /** Whether a restoration marker exists; the caller can then stat just this path and check its exact signature. */
    hasRestoration(root, file) {
      if (root !== vault) return false
      forget()
      return restorations.has(file)
    },
    /** True only for the exact version the importer restored; a changed external arrival remains a fresh hint. */
    isRestoration(root, file, signature) {
      if (root !== vault) return false
      forget()
      return restorations.get(file)?.signatures.has(signature) === true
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

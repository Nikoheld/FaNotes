'use strict'

// Writes of the small `.fanotes/` data files (colours, subject books, the handwriting model, PDF text sidecars) that
// skip unchanged data. Rewriting the same data with a fresh timestamp gives sync a new version to carry and another
// device that wrote the same file a chance to clash with it ("(Konflikt …)" copies of `.fanotes/` files).

/** JSON text with sorted keys and without the `ignored` top-level fields: the data a file holds, whatever its layout. */
function jsonDataText(text, ignored = []) {
  const sorted = (value) => {
    if (Array.isArray(value)) return value.map(sorted)
    if (!value || typeof value !== 'object') return value
    const out = {}
    for (const key of Object.keys(value).sort()) {
      Object.defineProperty(out, key, { value: sorted(value[key]), enumerable: true, writable: true, configurable: true })
    }
    return out
  }
  try {
    const parsed = JSON.parse(text)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) for (const key of ignored) delete parsed[key]
    return JSON.stringify(sorted(parsed))
  } catch {
    return null
  }
}

/** True when `existing` (null: no file) already holds `text`, or the same data apart from the `ignored` fields. */
function holdsSameData(existing, text, ignored = null) {
  if (typeof existing !== 'string') return false
  if (existing === text) return true
  if (!ignored) return false
  const before = jsonDataText(existing, ignored)
  return before !== null && before === jsonDataText(text, ignored)
}

/**
 * Writes `text` through `write(target, text)` unless `read(target)` (rejecting or null for a missing file) already
 * holds the same data. True when it wrote.
 */
async function writeDataFileIfChanged(target, text, { ignored = null, read, write }) {
  const existing = await Promise.resolve().then(() => read(target)).catch(() => null)
  if (holdsSameData(existing, text, ignored)) return false
  await write(target, text)
  return true
}

module.exports = { jsonDataText, holdsSameData, writeDataFileIfChanged }

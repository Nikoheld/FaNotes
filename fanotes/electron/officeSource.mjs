// The Office file (.docx/.pptx) or picture a PDF note was converted from,
// stored in the note's `.famd`. Older versions drop the key on save; the PDF
// then simply loses its link to the original and opens as an ordinary PDF note.
const ENGINES = new Set(['word', 'powerpoint', 'libreoffice', 'builtin', 'image'])
const IMAGE_SOURCE = /\.(png|jpe?g|gif|webp|svg)$/iu

/** Pictures the tree lists; opening one makes a PDF note of it. */
export const isImageSourcePath = (value) => typeof value === 'string' && IMAGE_SOURCE.test(value)

export function parseOfficeSource(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const source = typeof value.path === 'string' ? value.path.trim() : ''
  if (!source || source.length > 1024 || /[\0]/u.test(source) || !(/\.(docx?|rtf|odt|pptx?|odp|xlsx?|ods)$/iu.test(source) || isImageSourcePath(source))) return null
  const size = Number(value.size)
  const mtimeMs = Number(value.mtimeMs)
  if (!Number.isFinite(size) || size < 0 || !Number.isFinite(mtimeMs) || mtimeMs < 0) return null
  const engine = typeof value.engine === 'string' && ENGINES.has(value.engine) ? value.engine : 'builtin'
  const convertedAt = typeof value.convertedAt === 'string' && Number.isFinite(Date.parse(value.convertedAt)) ? new Date(value.convertedAt).toISOString() : undefined
  // Additive: content hash of the source at conversion time. Older versions drop it and fall back to size + mtime.
  const sha256 = typeof value.sha256 === 'string' && /^[0-9a-f]{64}$/u.test(value.sha256) ? value.sha256 : undefined
  return { path: source, size: Math.round(size), mtimeMs: Math.round(mtimeMs), engine, ...(convertedAt ? { convertedAt } : {}), ...(sha256 ? { sha256 } : {}) }
}

const posixBase = (value) => value.slice(value.lastIndexOf('/') + 1)

// FAT and some network shares round mtimes to two seconds.
const MTIME_SLACK_MS = 2000

/**
 * Does a PDF's recorded source belong to this Office file? An exact path match always does. A renamed or
 * moved parent folder leaves the recorded folder part stale: the same file name then still matches when the
 * recorded file is gone (`recordedExists` false), so the PDF is found again instead of converted twice.
 * A renamed file (outside the app, or before the link was retargeted) matches when the recorded file is gone
 * and the file is the same one: the content hash, or else size and modification time, are unchanged.
 * `current` is `{ size, mtimeMs, sha256? }` of the Office file now (`sha256` only when it was computed).
 */
export function officeSourceMatches(source, relativePath, recordedExists, current) {
  if (!source || typeof relativePath !== 'string') return false
  if (source.path === relativePath) return true
  if (recordedExists) return false
  if (posixBase(source.path).toLocaleLowerCase('en-US') === posixBase(relativePath).toLocaleLowerCase('en-US')) return true
  if (!current) return false
  if (source.sha256 && current.sha256) return source.sha256 === current.sha256
  return source.size === current.size && Math.abs(source.mtimeMs - current.mtimeMs) <= MTIME_SLACK_MS
}

/** Could the renamed file be this source by size alone, so that hashing its content is worth it? */
export const officeSourceNeedsHash = (source, current) => Boolean(source?.sha256 && current && source.size === current.size)

/** The recorded source after the Office file (or one of its folders) went from `oldPath` to `nextPath`; null: unchanged. */
export function retargetOfficeSource(source, oldPath, nextPath) {
  if (!source || typeof oldPath !== 'string' || typeof nextPath !== 'string' || oldPath === nextPath) return null
  if (source.path === oldPath) return { ...source, path: nextPath }
  if (source.path.startsWith(`${oldPath}/`)) return { ...source, path: `${nextPath}${source.path.slice(oldPath.length)}` }
  return null
}

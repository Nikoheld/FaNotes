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
  if (!source || source.length > 1024 || /[\0]/u.test(source) || !(/\.(docx|pptx)$/iu.test(source) || isImageSourcePath(source))) return null
  const size = Number(value.size)
  const mtimeMs = Number(value.mtimeMs)
  if (!Number.isFinite(size) || size < 0 || !Number.isFinite(mtimeMs) || mtimeMs < 0) return null
  const engine = typeof value.engine === 'string' && ENGINES.has(value.engine) ? value.engine : 'builtin'
  const convertedAt = typeof value.convertedAt === 'string' && Number.isFinite(Date.parse(value.convertedAt)) ? new Date(value.convertedAt).toISOString() : undefined
  return { path: source, size: Math.round(size), mtimeMs: Math.round(mtimeMs), engine, ...(convertedAt ? { convertedAt } : {}) }
}

const posixBase = (value) => value.slice(value.lastIndexOf('/') + 1)

/**
 * Does a PDF's recorded source belong to this Office file? An exact path match always does. A renamed or
 * moved parent folder leaves the recorded folder part stale: the same file name then still matches when the
 * recorded file is gone (`recordedExists` false), so the PDF is found again instead of converted twice.
 */
export function officeSourceMatches(source, relativePath, recordedExists) {
  if (!source || typeof relativePath !== 'string') return false
  if (source.path === relativePath) return true
  if (recordedExists) return false
  return posixBase(source.path).toLocaleLowerCase('en-US') === posixBase(relativePath).toLocaleLowerCase('en-US')
}

/** The recorded source after the Office file (or one of its folders) went from `oldPath` to `nextPath`; null: unchanged. */
export function retargetOfficeSource(source, oldPath, nextPath) {
  if (!source || typeof oldPath !== 'string' || typeof nextPath !== 'string' || oldPath === nextPath) return null
  if (source.path === oldPath) return { ...source, path: nextPath }
  if (source.path.startsWith(`${oldPath}/`)) return { ...source, path: `${nextPath}${source.path.slice(oldPath.length)}` }
  return null
}

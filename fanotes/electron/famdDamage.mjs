// Whether a `.famd` is damaged, for shares (docs/FANOTE_FORMAT.md 2.5): what a power cut, or a copy that is not done, leaves of
// it. Every app writes a payload into it, so a file beside a note or PDF that has none is cut off. Used by the main process and
// by the window (desktop and web app), each with its own parser.
import { newerFamd } from './famdOwner.mjs'

/** The file ends within the line that begins the payload. */
const endsInHeader = (source) => {
  const at = source.lastIndexOf('<!--')
  return at >= 0 && '<!-- fanotes-famd:v'.startsWith(source.slice(at, at + 19)) && !source.includes('-->', at)
}

/**
 * `companion`: the file belongs to a note or PDF beside it. A page of its own can be plain text that somebody typed, so without
 * a payload it is damaged only when it says so itself. A payload of a later app version is not damaged.
 */
export const famdIsDamaged = (source, { parseFamd, companion }) => {
  if (!source.trim()) return true
  try { if (parseFamd(source, { unpack: false }).payload) return false } catch { /* looked at below */ }
  if (newerFamd(source)) return false
  return companion || source.includes('\0') || /fanotes-famd:v[12]/u.test(source) || endsInHeader(source)
}

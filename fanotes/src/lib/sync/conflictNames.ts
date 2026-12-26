// How the names of conflict copies are read (see conflicts.ts). On its own, because the audit tools of the main process
// need the names and not the note merge.

/**
 * The word in the name. Written is always "Konflikt": installed versions find a copy by that word alone. Read are the words of
 * the other interface languages as well, so a later version can write them without an older one taking the copy for a note.
 */
const COPY_STEM = /^(.+) \((?:Konflikt|Conflict|Conflit|Conflitto) (.+?) (\d{4})-(\d{2})-(\d{2}) (\d{2})-(\d{2})(?: (\d{1,13}))?\)$/u

export const splitPath = (path: string) => {
  const slash = path.lastIndexOf('/')
  const directory = slash >= 0 ? path.slice(0, slash + 1) : ''
  const name = slash >= 0 ? path.slice(slash + 1) : path
  const dot = name.lastIndexOf('.')
  return { directory, name, stem: dot > 0 ? name.slice(0, dot) : name, extension: dot > 0 ? name.slice(dot) : '' }
}

export type ParsedConflictCopy = { originalPath: string; device: string; at: string | null; copyStem: string }

/** The original path, device and time a conflict copy's name records, or null for any other file. */
export const parseConflictCopyPath = (path: string): ParsedConflictCopy | null => {
  const { directory, stem, extension } = splitPath(path)
  const match = COPY_STEM.exec(stem)
  if (!match) return null
  const [, original, device, year, month, day, hour, minute] = match
  const when = new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute))
  return {
    originalPath: `${directory}${original}${extension}`,
    device: device.trim(),
    at: Number.isFinite(when.getTime()) ? when.toISOString() : null,
    copyStem: `${directory}${stem}`,
  }
}

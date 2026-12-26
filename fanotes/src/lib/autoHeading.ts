/**
 * A new note starts with `# <file name>` ("# Untitled note" / "# Unbenannte Notiz", numbered when the
 * name was taken). Renaming the note in the tree keeps that heading in step, but only while the first
 * line still is the untouched generated heading: a title the user wrote themselves is never rewritten.
 */
export function retitleGeneratedHeading(content: string, oldStem: string, newStem: string): string | null {
  const title = newStem.trim()
  if (!title || oldStem === newStem) return null
  const lineEnd = content.indexOf('\n')
  const first = lineEnd === -1 ? content : content.slice(0, lineEnd)
  if (first.replace(/\r$/u, '').trim() !== `# ${oldStem}`.trim()) return null
  return `# ${title}${first.endsWith('\r') ? '\r' : ''}${lineEnd === -1 ? '' : content.slice(lineEnd)}`
}

/**
 * The file name a new note takes from the title typed over its generated heading `# <stem>`; null when the first line is
 * still that heading, is no heading or holds nothing a name can be made of.
 */
export function fileNameFromHeading(content: string, stem: string): string | null {
  const heading = /^#[ \t]+(.+?)[ \t#]*\r?$/u.exec(content.split('\n', 1)[0])?.[1]
  if (!heading || heading === stem) return null
  const plain = heading
    .replace(/!?\[\[(?:[^\]|]*\|)?([^\]]*)\]\]/gu, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/gu, '$1')
    .replace(/[*_`~=$]+/gu, '')
    .replace(/[\\/:*?"<>|#^[\]\u0000-\u001f]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/^\.+/u, '')
  const name = [...plain].slice(0, 80).join('').replace(/[. ]+$/u, '')
  return name && name !== stem ? name : null
}

/** The task list and the calendar in the vault's main folder (docs/MANAGED_NOTES_MERGE.md, "The two names"). */
const LIST_NAMES = new Set(['hausaufgaben', 'kalender'])
const NOTE_ENDINGS = /(?:\.(?:md|markdown|famd|fanote|pdf|story))+$/iu
/** As electron/entry-names.cjs: bytes of a name, and characters of a whole path Windows can hold with its companions. */
const MAX_NAME_BYTES = 230
const MAX_PATH_CHARS = 243

/**
 * The path a new note moves to by itself when it is left, or null when it keeps its first name: nobody asked for this rename,
 * so it never takes a name with a meaning (the lists of the main folder, a conflict copy) or one that some device cannot hold.
 */
export function ownPathForNewNote(path: string, stem: string, content: string, vaultPath: string): string | null {
  const name = fileNameFromHeading(content, stem)
  if (!name) return null
  const folder = path.slice(0, path.lastIndexOf('/') + 1)
  const plain = name.normalize('NFC').replace(NOTE_ENDINGS, '').trim()
  if (!folder && LIST_NAMES.has(plain.toLowerCase())) return null
  if (/\(Konflikt [^()]*\)$/iu.test(plain)) return null
  const next = `${folder}${name}.md`
  // `.fanote` is the longest ending the note can be stored under.
  if (new TextEncoder().encode(`${name}.fanote`).length > MAX_NAME_BYTES || vaultPath.length + 1 + folder.length + name.length + 7 > MAX_PATH_CHARS) return null
  return next
}

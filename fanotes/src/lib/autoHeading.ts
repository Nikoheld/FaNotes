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

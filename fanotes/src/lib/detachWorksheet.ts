/** Removes the `<!-- fanotes-worksheet:id -->` marker from a note without touching the rest of its whitespace. */
export const detachWorksheet = (content: string, id: string) => {
  if (!/^[a-zA-Z0-9_-]{1,96}$/u.test(id)) return content
  // The match swallows the newlines before the marker and all whitespace after it, so joining the two
  // sides with one newline can never create a new run of blank lines. Blank lines elsewhere (prose, code
  // blocks) stay as the user wrote them.
  return content.replace(
    new RegExp(`(?:\\r?\\n)*<!--\\s*fanotes-worksheet:${id}\\s*-->\\s*`, 'gu'),
    (_match, offset: number) => (offset === 0 ? '' : '\n'),
  )
}

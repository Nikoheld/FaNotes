import { stripFamdPayload } from './famd'

/**
 * The open note as plain context for "Answer with AI": its text without the embedded drawing data, comments
 * and inline pictures (those are large and say nothing to the model), followed by its text boxes as paragraphs.
 */
export const aiAskNoteText = (content: string, textBoxes: readonly string[] = []): string => {
  const text = stripFamdPayload(content)
    .replace(/<!--[\s\S]*?-->/gu, '')
    .replace(/!\[([^\]]*)\]\((?:data:[^)]*|[^)\s]*)\)/gu, (_match, alt: string) => (alt ? `[Bild: ${alt}]` : ''))
    .replace(/data:[a-z]+\/[\w.+-]+;base64,[A-Za-z0-9+/=]+/giu, '')
    .replace(/\n{3,}/gu, '\n\n')
    .trim()
  const boxes = textBoxes.map((box) => box.trim()).filter(Boolean)
  if (!boxes.length) return text
  return [text, ...boxes].filter(Boolean).join('\n\n')
}

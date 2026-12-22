import { emptyFamdPayload, famdEncodingForSave, headerLooksStored, inkHasMarks, parseFamd, serializeFamd, stripFamdPayload, worksheetIdsFromMarkdown } from './famd'

/**
 * The `.famd` text a save of the note's text stores in the browser vault (the desktop's rule: rewriteFamdText in
 * electron/famd.cjs). `content` is the text with its page statistics, and the ink when a version is restored. Everything
 * else the note holds (text boxes, links, backups, annotations) stays: the app does not send it with the text.
 */
export const famdWithText = (stored: string, content: string, now = new Date().toISOString()): string => {
  const before = parseFamd(stored)
  const sent = parseFamd(content).payload
  if (!before.payload && headerLooksStored(stored)) throw new Error('Die Notiz konnte nicht gelesen werden und wurde nicht überschrieben.')
  const body = stripFamdPayload(content)
  const restoredInk = inkHasMarks(sent?.ink) ? sent?.ink : undefined
  const changed = body !== stripFamdPayload(before.markdown) || restoredInk !== undefined
  return serializeFamd(body, {
    ...emptyFamdPayload(now),
    ...(sent ?? {}),
    ...(before.payload ?? {}),
    updatedAt: changed ? now : before.payload?.updatedAt || sent?.updatedAt || now,
    worksheets: worksheetIdsFromMarkdown(body),
    ink: restoredInk ?? before.payload?.ink ?? null,
    ...(sent?.pageStats ? { pageStats: sent.pageStats } : {}),
  }, famdEncodingForSave(stored))
}

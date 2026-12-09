/**
 * A remote entry that fails the sanitizer must be skipped (read() drops an entry whose revive throws), never
 * kept raw: a stroke without points would throw in every repaint of the sheet.
 */
export const reviveSanitizedStroke = <S>(sanitized: S[]): S => {
  const [stroke] = sanitized
  if (!stroke) throw new Error('invalid stroke')
  return stroke
}

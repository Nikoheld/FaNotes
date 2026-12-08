const DANGEROUS_CSS = /(?:@import|@charset|@namespace|@font-face|expression\s*\(|url\s*\(|image-set\s*\(|cross-fade\s*\(|element\s*\(|-moz-binding|behavior\s*:|javascript\s*:|vbscript\s*:|<\/)/iu

/**
 * The text a browser's CSS parser sees: comments dropped, escapes decoded. `\75rl(` is `url(` to the parser, so
 * deleting escapes (as this once did) let it through the keyword filter.
 */
const decodeCss = (value: string) => value
  .replace(/\/\*[\s\S]*?\*\//gu, '')
  .replace(/\\(?:([0-9a-f]{1,6})[ \t\r\n\f]?|([^\r\n\f]))/giu, (_match, hex: string | undefined, plain: string | undefined) => {
    if (plain !== undefined) return plain
    const code = Number.parseInt(hex ?? '', 16)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  })

/** Drops stylesheets that can load remote resources or break out of a style tag. */
export const sanitizeCustomCss = (value: unknown): string => {
  if (typeof value !== 'string' || !value.trim()) return ''
  if (DANGEROUS_CSS.test(decodeCss(value))) return ''
  return value.length > 100_000 ? value.slice(0, 100_000) : value
}

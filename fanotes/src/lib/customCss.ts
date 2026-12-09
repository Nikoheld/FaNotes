const DANGEROUS_CSS = /(?:@import|@charset|@namespace|@font-face|expression\s*\(|url\s*\(|(?<![\w-])image\s*\(|image-set\s*\(|cross-fade\s*\(|element\s*\(|-moz-binding|behavior\s*:|javascript\s*:|vbscript\s*:|<\/)/iu

/**
 * Drops comments the way a CSS tokenizer does: a `/*` inside a string is text, not a comment. Stripping without
 * tracking strings let `a{content:"/*"}b{background:url(x)}/*"*\/` hide its url() from the keyword check.
 */
const stripComments = (text: string) => {
  let out = ''
  for (let i = 0; i < text.length;) {
    const char = text[i]
    if (char === '\\' && i + 1 < text.length && text[i + 1] !== '\n' && text[i + 1] !== '\r' && text[i + 1] !== '\f') {
      // An escape consumes the next character: `\/*` is an escaped slash and a star, not a comment start.
      out += text.slice(i, i + 2)
      i += 2
    } else if (char === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      if (end === -1) break
      i = end + 2
    } else if (char === '"' || char === "'") {
      let j = i + 1
      while (j < text.length && text[j] !== char && text[j] !== '\n' && text[j] !== '\r' && text[j] !== '\f') j += text[j] === '\\' ? 2 : 1
      const stop = text[j] === char ? Math.min(j + 1, text.length) : j
      out += text.slice(i, stop)
      i = stop
    } else {
      out += char
      i += 1
    }
  }
  return out
}

/**
 * The text a browser's CSS parser sees: comments dropped, escapes decoded. `\75rl(` is `url(` to the parser, so
 * deleting escapes (as this once did) let it through the keyword filter.
 */
const decodeCss = (value: string) => value
  .replace(/\\(?:([0-9a-f]{1,6})[ \t\r\n\f]?|([^\r\n\f]))/giu, (_match, hex: string | undefined, plain: string | undefined) => {
    if (plain !== undefined) return plain
    const code = Number.parseInt(hex ?? '', 16)
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
  })

/** True when the text is non-empty custom CSS that the filter refuses (shown as a warning in settings). */
export const isCustomCssBlocked = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '' && sanitizeCustomCss(value) === ''

/** Drops stylesheets that can load remote resources or break out of a style tag. */
export const sanitizeCustomCss = (value: unknown): string => {
  if (typeof value !== 'string' || !value.trim()) return ''
  // Both readings: comments removed with string awareness, and the stricter naive removal.
  if ([stripComments(value), value.replace(/\/\*[\s\S]*?\*\//gu, '')].some((reading) => DANGEROUS_CSS.test(decodeCss(reading)))) return ''
  return value.length > 100_000 ? value.slice(0, 100_000) : value
}

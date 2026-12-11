'use strict'

// Dropped or imported .txt / .md files: UTF-8 (BOM stripped), UTF-16 with a BOM, and Windows-1252 as the fallback
// for bytes that are not valid UTF-8 (older German Windows editors).
function decodeImportedText(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input)
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) return bytes.subarray(2).toString('utf16le')
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    // swap16 throws on an odd length (a truncated file): drop the dangling byte like utf16le decoding does.
    const body = bytes.subarray(2)
    return Buffer.from(body.subarray(0, body.length - (body.length % 2))).swap16().toString('utf16le')
  }
  const body = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(body)
  } catch {
    return new TextDecoder('windows-1252').decode(body)
  }
}

/**
 * A web page: a byte order mark wins, then the charset its head declares (`<meta charset>` or the http-equiv form,
 * read from the first 4 KB like a browser's prescan), then the same UTF-8 / Windows-1252 rule as for text files.
 */
function decodeHtmlBytes(input) {
  const bytes = Buffer.isBuffer(input) ? input : Buffer.from(input)
  const hasBom = (bytes.length >= 2 && ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)))
    || (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
  if (!hasBom) {
    const head = bytes.subarray(0, 4096).toString('latin1')
    const declared = /<meta[^>]+charset\s*=\s*["']?\s*([A-Za-z0-9._:-]{1,40})/iu.exec(head)?.[1]?.toLowerCase()
    if (declared && !/^utf-?8$/u.test(declared) && !/^utf-?16/u.test(declared)) {
      try {
        return new TextDecoder(declared).decode(bytes)
      } catch {
        // An unknown label: fall through to the guess.
      }
    }
  }
  return decodeImportedText(bytes)
}

module.exports = { decodeHtmlBytes, decodeImportedText }

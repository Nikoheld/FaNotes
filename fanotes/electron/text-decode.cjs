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

module.exports = { decodeImportedText }

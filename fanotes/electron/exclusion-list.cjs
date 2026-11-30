'use strict'

// One parser for the "excluded folders" text settings (MCP / AI access, OS search). One folder per line.
// Older versions also split on "," and ";", so a line that contains one of them is ambiguous:
//  - when `folderExists(line)` says a folder with exactly that name exists, the line is ONE folder;
//  - otherwise (or when no check is available) the line is excluded as a whole AND split as before,
//    so a folder the user meant to hide is never exposed (when unsure, exclude more).
const path = require('node:path')
const fs = require('node:fs')

const cleanEntry = (entry) => String(entry).normalize('NFC').trim().replaceAll('\\', '/').replace(/^\/+|\/+$/gu, '')
const validEntry = (clean) => clean && !clean.includes('\0') && !clean.split('/').some((segment) => segment === '..' || segment === '.')

/** Lower-cased, NFC-normalized vault path for comparisons (both the entries and the compared path go through it). */
const foldPath = (value) => String(value ?? '').normalize('NFC').toLowerCase()

/** True when `<root>/<line>` is a directory (typed as NFC or as NFD, as macOS-made vaults store it). */
const folderExistsIn = (root) => (line) => {
  if (typeof root !== 'string' || !path.isAbsolute(root)) return false
  const segments = String(line).replaceAll('\\', '/').split('/').filter(Boolean)
  if (!segments.length || segments.some((segment) => segment === '..' || segment === '.' || segment.includes('\0'))) return false
  for (const form of ['NFC', 'NFD']) {
    try {
      if (fs.lstatSync(path.join(root, ...segments.map((segment) => segment.normalize(form)))).isDirectory()) return true
    } catch { /* not there */ }
  }
  return false
}

const parseExclusionList = (value, { folderExists = null } = {}) => {
  const lines = Array.isArray(value) ? value : String(value ?? '').split(/[\n\r]+/u)
  const out = []
  const push = (raw) => {
    const clean = cleanEntry(raw)
    if (validEntry(clean)) out.push(foldPath(clean))
  }
  for (const line of lines) {
    const text = String(line)
    if (!/[,;]/u.test(text)) { push(text); continue }
    if (folderExists && folderExists(cleanEntry(text))) { push(text); continue }
    push(text)
    for (const part of text.split(/[,;]+/u)) push(part)
  }
  return [...new Set(out)]
}

module.exports = { foldPath, folderExistsIn, parseExclusionList }

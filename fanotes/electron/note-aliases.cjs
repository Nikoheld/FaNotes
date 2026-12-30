'use strict'

/**
 * Notes that got a numbered name in the `.fanote` conversion: `Skript.pdf` beside `Skript.md` became
 * `Skript (2).fanote` (`.fanotes/fanote-aliases.json`, written by fanote-convert.cjs and by the tablet). The tree
 * carries the old paths (`formerPaths`), so a link that names `Skript.pdf` still finds the PDF.
 */

const { originalPath, OriginalPathMap } = require('./windowsNames.mjs')
const fsp = require('node:fs/promises')
const path = require('node:path')

const ALIASES_PATH = '.fanotes/fanote-aliases.json'
const MAX_ALIASES_BYTES = 4 * 1024 * 1024
const MAX_PATH_CHARS = 4096
const NOTE_FILE = /\.(md|markdown|famd|pdf)$/iu

const isFormerPath = (value) => typeof value === 'string' && value.length <= MAX_PATH_CHARS && NOTE_FILE.test(value)

/** Archive path -> old paths of the note in it. A missing or damaged file means no aliases. */
async function readFormerPaths(root) {
  const former = new OriginalPathMap()
  try {
    const file = path.join(root, ...ALIASES_PATH.split('/'))
    if ((await fsp.lstat(file)).size > MAX_ALIASES_BYTES) return former
    const aliases = JSON.parse(await fsp.readFile(file, 'utf8'))?.aliases
    for (const [old, archive] of Object.entries(aliases ?? {})) {
      if (typeof archive === 'string' && isFormerPath(old)) former.set(archive, [...(former.get(archive) ?? []), old])
    }
  } catch { /* no aliases */ }
  return former
}

/**
 * Adds `formerPaths` to the notes of a tree that have one. Only listed notes get it, so whatever the file says, it leads
 * to nothing the tree does not show; and a PDF's old path only fits a PDF. An archive with an old file of its name beside it
 * cannot be opened until that file is converted: its old paths are `waitingPaths`, for a tab that waits for it, never for a link.
 */
function applyFormerPaths(entries, former) {
  if (!former.size) return entries
  for (const entry of entries) {
    if (entry.kind === 'folder') applyFormerPaths(entry.children ?? [], former)
    else if (entry.archivePath && entry.archivePath !== entry.relativePath) {
      // The tablet notes every converted note; the name the note has anyway is no former one.
      const paths = former.get(entry.archivePath)?.filter((old) => old !== originalPath(entry.relativePath) && /\.pdf$/iu.test(old) === (entry.extension === 'pdf'))
      if (paths?.length) entry.formerPaths = paths
    } else if (entry.besideOldFile) {
      const paths = former.get(entry.archivePath)
      if (paths?.length) entry.waitingPaths = paths
    }
  }
  return entries
}

module.exports = { applyFormerPaths, isFormerPath, readFormerPaths }

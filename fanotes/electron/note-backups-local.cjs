'use strict'

const fsp = require('node:fs/promises')
const path = require('node:path')
const crypto = require('node:crypto')
const { originalPath } = require('./windowsNames.mjs')

/**
 * Manual backups of a note that has no `X.famd` of its own, because the handwriting of that name is, or may be, that of a PDF
 * (docs/FANOTE_FORMAT.md 11.6). They stay on this device, one file per note in the app's own folder, and go into the note's own
 * `.famd` with the first backup after it has one. A file that cannot be read is an error, never "no backups".
 */
function createLocalNoteBackups({ directory, atomicWrite }) {
  const hash = (value) => crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 32)
  const fileOf = (vaultPath, notePath) => path.join(directory, hash(vaultPath), `${hash(originalPath(notePath))}.json`)

  const read = async (vaultPath, notePath) => {
    let source
    try { source = await fsp.readFile(fileOf(vaultPath, notePath), 'utf8') } catch (error) {
      if (error?.code === 'ENOENT') return []
      throw error
    }
    const list = JSON.parse(source)?.backups
    if (!Array.isArray(list)) throw new Error('The backups kept on this device cannot be read.')
    return list
  }
  const write = async (vaultPath, notePath, backups) => {
    const file = fileOf(vaultPath, notePath)
    if (!backups.length) return fsp.rm(file, { force: true })
    await fsp.mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
    return atomicWrite(file, JSON.stringify({ path: originalPath(notePath), backups }), { encoding: 'utf8', mode: 0o600 })
  }
  /** The note has another name now. Backups that are there already stay. */
  const move = async (vaultPath, from, to) => {
    if (fileOf(vaultPath, from) === fileOf(vaultPath, to)) return
    const moved = await read(vaultPath, from)
    if (!moved.length) return
    const there = await read(vaultPath, to)
    const known = new Set(there.map((item) => item.id))
    await write(vaultPath, to, [...there, ...moved.filter((item) => !known.has(item.id))])
    await write(vaultPath, from, [])
  }
  return { read, write, move }
}

module.exports = { createLocalNoteBackups }

'use strict'

// The saved versions of the task list and the calendar, for "restore last good version". Each of the two notes has had
// two names: Hausaufgaben.md / Kalender.md keep text versions (note-history.cjs), the .fanote archives keep thin
// snapshots (fanote-mount.cjs snapshotPrevious). Both are read here; nothing is written.

const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')
const core = require('./fanote-core.bundle.cjs')
const { listNoteHistory, readNoteHistory } = require('./note-history.cjs')

const MANAGED = new Set(['Hausaufgaben.md', 'Kalender.md'])
/** `<ISO time with - for : and .>-<random>`, as fanote-mount.cjs names them. */
const SNAPSHOT = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-[0-9a-f]+\.fanote-snapshot$/u

const archiveVersions = async (root, archive) => {
  const directory = path.join(root, '.fanotes', 'history', crypto.createHash('sha1').update(archive).digest('hex'))
  // From the files, not from the index: a snapshot the index lost is still a version.
  const names = await fsp.readdir(directory).catch((error) => { if (error?.code === 'ENOENT') return []; throw error })
  const versions = []
  for (const name of names) {
    const stamp = SNAPSHOT.exec(name)
    if (!stamp) continue
    try {
      const bytes = new Uint8Array(await fsp.readFile(path.join(directory, name)))
      const zip = core.readZipDirectory(bytes)
      const entry = zip.byName.get('note.md') ?? zip.byName.get('note.famd')
      if (entry) versions.push({ createdAt: `${stamp[1]}T${stamp[2]}:${stamp[3]}:${stamp[4]}.${stamp[5]}Z`, content: Buffer.from(core.extractZipEntry(bytes, entry)).toString('utf8') })
    } catch { /* an unreadable snapshot is no version to offer */ }
  }
  return versions
}

const managedNoteVersions = async (root, relativePath) => {
  if (!MANAGED.has(relativePath)) throw new Error('Ungültiger Pfad.')
  const versions = await archiveVersions(root, relativePath.replace(/\.md$/u, '.fanote'))
  for (const { id } of await listNoteHistory(root, relativePath, Date.now(), { there: false })) {
    const version = await readNoteHistory(root, relativePath, id).catch(() => null)
    if (version) versions.push({ createdAt: version.createdAt, content: version.content })
  }
  return versions.sort((left, right) => (left.createdAt < right.createdAt ? 1 : -1))
}

module.exports = { managedNoteVersions }

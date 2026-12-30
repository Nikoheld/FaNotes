'use strict'

/**
 * The files of one name (a PDF, a text note, handwriting) that the sync is still bringing: until they are all here, nobody
 * can say whose `X.famd` is (docs/FANOTE_FORMAT.md 11.3). The engine names them before it writes the first of them, and again
 * without the ones that came. Kept beside the sync state: an app that ended in between still knows at its next start which PDFs
 * are missing. Nothing else holds anything up then, or a device that stays offline would wait for ever.
 */

const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { folderKey } = require('./famdOwner.mjs')

const MOST = 200_000
const vaultIdOf = (root) => crypto.createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 32)
const isList = (list) => Array.isArray(list) && list.length <= MOST && list.every((item) => typeof item === 'string' && item.length <= 1024)

function createArrivingFiles({ directory }) {
  const lists = new Map()
  const fileOf = (vaultId) => path.join(directory(), `arriving-${vaultId}.json`)
  const read = (vaultId) => {
    if (!lists.has(vaultId)) {
      let list = []
      try { const kept = JSON.parse(fs.readFileSync(fileOf(vaultId), 'utf8')); if (isList(kept)) list = kept.filter((name) => /\.pdf$/iu.test(name)) } catch { /* nothing was on its way */ }
      lists.set(vaultId, list)
    }
    return lists.get(vaultId)
  }
  return {
    of: (root) => (root ? [...read(vaultIdOf(root))] : []),
    namesIn(root, dir) {
      if (!root) return []
      const key = folderKey(dir)
      return read(vaultIdOf(root)).filter((name) => folderKey(name.slice(0, Math.max(0, name.lastIndexOf('/')))) === key).map((name) => name.slice(name.lastIndexOf('/') + 1))
    },
    async set(vaultId, list) {
      if (typeof vaultId !== 'string' || !/^[0-9a-f]{32}$/u.test(vaultId) || !isList(list)) throw new Error('Invalid list of arriving files.')
      if (JSON.stringify(read(vaultId)) === JSON.stringify(list)) return
      if (!list.length) {
        await fsp.rm(fileOf(vaultId), { force: true })
        lists.set(vaultId, [])
        return
      }
      await fsp.mkdir(directory(), { recursive: true, mode: 0o700 })
      const temporary = `${fileOf(vaultId)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`
      await fsp.writeFile(temporary, JSON.stringify(list), { mode: 0o600 })
      await fsp.rename(temporary, fileOf(vaultId))
      // Known only once it is on the disk: a list that could not be kept is told again.
      lists.set(vaultId, [...list])
    },
  }
}

module.exports = { createArrivingFiles }

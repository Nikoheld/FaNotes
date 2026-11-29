'use strict'

const fsp = require('node:fs/promises')

const RETRYABLE = new Set(['EBUSY', 'EAGAIN', 'EMFILE', 'ENFILE', 'EPERM', 'EACCES'])
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const validEntry = (entry) => typeof entry?.vault === 'string' && typeof entry?.id === 'string' && /^[a-zA-Z0-9_-]{1,96}$/u.test(entry.id)

/**
 * The journal of pictures whose files are deleted later (ids only, in the profile). A missing file is an empty
 * journal. A file that cannot be read is retried and then reported, never treated as empty: the next write would
 * otherwise drop every pending delete. Damaged JSON is kept as `.corrupt-<timestamp>` before starting over.
 */
function createWorksheetJournal({ filePath, atomicWrite, retries = 4, retryDelayMs = 40 }) {
  let queue = Promise.resolve()

  async function read() {
    for (let attempt = 0; ; attempt += 1) {
      let raw
      try {
        raw = await fsp.readFile(filePath(), 'utf8')
      } catch (error) {
        if (error?.code === 'ENOENT') return []
        if (RETRYABLE.has(error?.code) && attempt < retries) { await wait(retryDelayMs * (attempt + 1)); continue }
        throw error
      }
      try {
        const parsed = JSON.parse(raw)
        return Array.isArray(parsed?.entries) ? parsed.entries.filter(validEntry) : []
      } catch {
        await fsp.copyFile(filePath(), `${filePath()}.corrupt-${new Date().toISOString().replace(/[:.]/gu, '-')}`).catch(() => {})
        return []
      }
    }
  }

  /** Serialised read-modify-write. */
  function mutate(change) {
    const run = queue.then(async () => {
      const entries = change(await read())
      await atomicWrite(filePath(), `${JSON.stringify({ version: 1, entries })}\n`, { encoding: 'utf8', mode: 0o600 })
      return { count: entries.length }
    })
    queue = run.catch(() => undefined)
    return run
  }

  return { read, mutate }
}

module.exports = { createWorksheetJournal }

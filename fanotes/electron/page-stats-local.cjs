'use strict'

const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

/**
 * Page statistics of plain notes (no ink, no sidecar). They live in the app
 * profile, never in the vault, so they are not synced or shared and a text
 * edit does not create a `.famd` next to the note.
 * One JSON file per vault: { "<relative note path>": pageStats }.
 */
function createLocalPageStats({ directory, atomicWrite, delayMs = 10_000 }) {
  const maps = new Map()
  const timers = new Map()

  const fileFor = (vaultPath) => path.join(
    directory,
    `page-stats-${crypto.createHash('sha256').update(String(vaultPath)).digest('hex').slice(0, 16)}.json`,
  )

  function load(vaultPath) {
    let map = maps.get(vaultPath)
    if (map) return map
    map = new Map()
    try {
      const parsed = JSON.parse(fs.readFileSync(fileFor(vaultPath), 'utf8'))
      if (parsed && typeof parsed === 'object') {
        for (const [key, value] of Object.entries(parsed)) {
          if (value && typeof value === 'object') map.set(key, value)
        }
      }
    } catch {
      // Missing or damaged: start empty. These are statistics only.
    }
    maps.set(vaultPath, map)
    return map
  }

  async function flush(vaultPath) {
    const timer = timers.get(vaultPath)
    if (timer) clearTimeout(timer)
    timers.delete(vaultPath)
    const map = maps.get(vaultPath)
    if (!map) return
    await fs.promises.mkdir(directory, { recursive: true })
    await atomicWrite(fileFor(vaultPath), JSON.stringify(Object.fromEntries(map)), { encoding: 'utf8', mode: 0o600 })
  }

  /**
   * Writes every vault with pending changes, synchronously: the quit path cannot wait for the 800 ms timer
   * (it is unref'd) or for an async write that the process exit would cut off.
   */
  function flushAllSync() {
    for (const vaultPath of [...timers.keys()]) {
      clearTimeout(timers.get(vaultPath))
      timers.delete(vaultPath)
      const map = maps.get(vaultPath)
      if (!map) continue
      try {
        fs.mkdirSync(directory, { recursive: true })
        const target = fileFor(vaultPath)
        const temporary = `${target}.${process.pid}.tmp`
        fs.writeFileSync(temporary, JSON.stringify(Object.fromEntries(map)), { encoding: 'utf8', mode: 0o600 })
        fs.renameSync(temporary, target)
      } catch {
        // Statistics only: a failed write on quit is not worth blocking the exit.
      }
    }
  }

  function schedule(vaultPath) {
    if (timers.has(vaultPath)) return
    const timer = setTimeout(() => {
      timers.delete(vaultPath)
      flush(vaultPath).catch(() => {})
    }, delayMs)
    timer.unref?.()
    timers.set(vaultPath, timer)
  }

  return {
    get: (vaultPath, notePath) => load(vaultPath).get(notePath) ?? null,
    set(vaultPath, notePath, stats) {
      if (!stats) return
      const map = load(vaultPath)
      // Every autosave reports the statistics again; the same numbers are not a change (no timer, no rewrite).
      const known = map.get(notePath)
      if (known && (known === stats || JSON.stringify(known) === JSON.stringify(stats))) return
      map.set(notePath, stats)
      schedule(vaultPath)
    },
    remove(vaultPath, notePath) {
      if (load(vaultPath).delete(notePath)) schedule(vaultPath)
    },
    flush,
    flushAllSync,
    fileFor,
  }
}

module.exports = { createLocalPageStats }

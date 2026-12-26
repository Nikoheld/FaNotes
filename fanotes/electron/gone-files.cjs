'use strict'

// Which files went away together with an entry that was renamed, moved or trashed: its companion, side pages, PDF text.
// The window asks for them right after the action (`take`) and marks exactly these as deleted for the sync. A file that is
// missing for another reason is not in the list, so the sync brings it back.

const { AsyncLocalStorage } = require('node:async_hooks')

const running = new AsyncLocalStorage()
const finished = new Map()
const MAX_KEPT = 200

/** Runs the rename, move or trash of `relativePath`. One that fails leaves no list. */
const during = (relativePath, action) => running.run(new Set(), async () => {
  finished.delete(relativePath)
  const result = await action()
  finished.set(relativePath, [...running.getStore()])
  if (finished.size > MAX_KEPT) finished.delete(finished.keys().next().value)
  return result
})

/** This vault path (a file, or a folder with all it held) is not there any more. */
const note = (relativePath) => { running.getStore()?.add(relativePath) }

/** The list of the last action on `relativePath`, once; null when there was none. */
const take = (relativePath) => {
  const list = finished.get(relativePath) ?? null
  finished.delete(relativePath)
  return list
}

module.exports = { during, note, take }

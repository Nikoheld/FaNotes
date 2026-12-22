'use strict'

// "Reset app data" empties the profile folder but keeps what would lose more than settings (QA D-6): the sync
// folder (account secret, device key — for a passwordless account the only key to its cloud data — and the sync
// base state), the linked folder paths of the vault and work that could not be saved at a close (unsaved-work.cjs). Kept entries move aside within the same parent folder
// (renames, no copies) and move back after the profile folder was recreated. A reset that stopped half-way is
// finished on the next start by restoreKeptAppData, so a kept entry is never left behind or deleted.

const fs = require('node:fs')
const path = require('node:path')

// .journal-choice.json: who switched the journal off must not find it on again (audit/journal.cjs).
const KEPT_APP_DATA = ['sync', 'folder-locations.json', 'unsaved', '.journal-choice.json']

const keepDirectoryFor = (userDataPath) => path.join(path.dirname(userDataPath), `${path.basename(userDataPath)}.reset-keep`)

/** Moves entries kept by an interrupted reset back into the profile folder. Safe to call on every start. */
function restoreKeptAppData(userDataPath) {
  const keepDirectory = keepDirectoryFor(userDataPath)
  let names = []
  try { names = fs.readdirSync(keepDirectory) } catch { return }
  fs.mkdirSync(userDataPath, { recursive: true, mode: 0o700 })
  for (const name of names) {
    const target = path.join(userDataPath, name)
    // A newer entry written since the reset wins; the kept copy stays aside rather than being deleted.
    if (fs.existsSync(target)) continue
    fs.renameSync(path.join(keepDirectory, name), target)
  }
  try { fs.rmdirSync(keepDirectory) } catch { /* not empty: left for inspection, never deleted */ }
}

/** Empties `userDataPath` except the kept entries. */
function resetAppDataKeeping(userDataPath, kept = KEPT_APP_DATA) {
  const keepDirectory = keepDirectoryFor(userDataPath)
  restoreKeptAppData(userDataPath)
  fs.mkdirSync(keepDirectory, { recursive: true, mode: 0o700 })
  for (const name of kept) {
    const source = path.join(userDataPath, name)
    if (!fs.existsSync(source)) continue
    fs.renameSync(source, path.join(keepDirectory, name))
  }
  fs.rmSync(userDataPath, { recursive: true, force: true })
  fs.mkdirSync(userDataPath, { recursive: true, mode: 0o700 })
  restoreKeptAppData(userDataPath)
}

module.exports = { KEPT_APP_DATA, keepDirectoryFor, resetAppDataKeeping, restoreKeptAppData }

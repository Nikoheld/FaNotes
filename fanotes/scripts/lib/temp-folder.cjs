'use strict'
// Temporary folders of a check. They go when the check ends: at its end, after an exception, with process.exit, Ctrl+C and the
// SIGTERM of a time limit. Only a hard kill (SIGKILL, no memory left) leaves them behind.
//
//   const { removeFolder, tempFolder } = require('./lib/temp-folder.cjs')     (import works too)
//   const folder = tempFolder('fanotes-my-check-')
//   removeFolder(folder)                    earlier than at the end: big folders, or many of them
//
// KEEP_TEMP=1 keeps them and prints their paths at the end.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const SIGNALS = [['SIGTERM', 143], ['SIGINT', 130], ['SIGHUP', 129]]
const folders = new Set()
let armed = false

const remove = (folder) => {
  // An app of the check that is just ending can still write: tried again for a moment.
  try { fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) } catch (error) { console.error(`left behind: ${folder} (${error.message})`) }
}

const arm = () => {
  if (armed) return
  armed = true
  process.on('exit', () => {
    for (const folder of folders) {
      if (process.env.KEEP_TEMP === '1') console.log(`KEEP_TEMP=1, kept: ${folder}`)
      else remove(folder)
    }
  })
  // Without a listener a signal ends the process and 'exit' never comes. A check with a listener of its own ends itself.
  for (const [signal, code] of SIGNALS) process.once(signal, () => { if (!process.listenerCount(signal)) process.exit(code) })
}

/** `parent`: inside this folder instead of the temporary one of the system. */
const tempFolder = (prefix, parent = process.env.TMPDIR || os.tmpdir()) => {
  arm()
  const folder = fs.mkdtempSync(path.join(parent, prefix))
  folders.add(folder)
  return folder
}

/** Only for a folder of `tempFolder`. With KEEP_TEMP=1 it stays. */
const removeFolder = (folder) => {
  if (process.env.KEEP_TEMP === '1' || !folders.delete(folder)) return
  remove(folder)
}

module.exports = { removeFolder, tempFolder }

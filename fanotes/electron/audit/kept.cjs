'use strict'

// Files a tool leaves for later, on this device: snapshots to compare with, and reports. All of them are in
// <profile>/.audit/kept, and nowhere else: no tool takes a path. They outlive the access, because a snapshot from before
// an update is of use only after it; so the owner sees them in Settings and can delete them there.
//
// The tools do not write them. A tool hands the text to the door (fanotes-audit.cjs), which writes it after it has asked
// for the permission once more.

const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const { auditFolder } = require('./pseudonyms.cjs')
const { putFile } = require('./session.cjs')

const MB = 1024 * 1024
const LIMITS = Object.freeze({ each: 10, fileBytes: 10 * MB, totalBytes: 20 * MB, days: 90 })
const KINDS = Object.freeze(['snapshot', 'report'])
/** Kind, time (UTC) and four random digits; `-names` when names of notes are in it. */
const ID = /^(snapshot|report)-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-[0-9a-f]{4}(-names)?$/u
const ENDING = '.jsonl'
/** What a crash left of one (session.cjs putFile). */
const REST = /^(?:snapshot|report)-[0-9a-f-]+(?:names)?\.jsonl\.[0-9a-f]{8}\.tmp$/u
const REST_MS = 10 * 60_000

const keptFolder = (userData) => path.join(auditFolder(userData), 'kept')
/** `{ id, kind, at, names }` of a file name; null for any other file. */
const keptOf = (name) => {
  const [, kind, year, month, day, hour, minute, second, names] = (name.endsWith(ENDING) && ID.exec(name.slice(0, -ENDING.length))) || []
  const at = kind ? Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`) : NaN
  return Number.isFinite(at) ? { id: name.slice(0, -ENDING.length), kind, at, names: Boolean(names) } : null
}

/** The names in the folder; none when it is a link or not there. */
const namesIn = (userData) => { try { return fs.lstatSync(keptFolder(userData)).isDirectory() ? fs.readdirSync(keptFolder(userData)) : [] } catch { return [] } }
/** What is there, the newest first, with `bytes`. */
const listKept = (userData) => namesIn(userData).flatMap((name) => {
  const item = keptOf(name)
  if (!item) return []
  try { const info = fs.lstatSync(path.join(keptFolder(userData), name)); return info.isFile() ? [{ ...item, bytes: info.size }] : [] } catch { return [] }
}).sort((left, right) => right.at - left.at || (left.id < right.id ? 1 : -1))

const remove = (userData, name) => { try { fs.unlinkSync(path.join(keptFolder(userData), name)); return true } catch (error) { return error?.code === 'ENOENT' } }
const removeKept = (userData, id) => ID.test(id) && remove(userData, `${id}${ENDING}`)

/** The old ones go: past their time, more than there may be of a kind, or too much together. `spare`: the one just written. */
function tidyKept(userData, { now = Date.now(), limits = LIMITS, spare = '' } = {}) {
  const list = listKept(userData)
  const seen = Object.fromEntries(KINDS.map((kind) => [kind, 0]))
  let total = 0
  for (const item of [...list.filter(({ id }) => id === spare), ...list.filter(({ id }) => id !== spare)]) {
    const gone = item.id !== spare && (now - item.at > limits.days * 86_400_000 || seen[item.kind] >= limits.each || total + item.bytes > limits.totalBytes)
    if (gone) removeKept(userData, item.id)
    else { seen[item.kind] += 1; total += item.bytes }
  }
  for (const name of namesIn(userData)) if (REST.test(name)) { try { if (Math.abs(now - fs.lstatSync(path.join(keptFolder(userData), name)).mtimeMs) > REST_MS) remove(userData, name) } catch { /* gone */ } }
}

/** Writes one, only for this user. Returns its id; throws when it cannot, `too-large` for one that is too large. */
function saveKept(userData, { kind, names = false, text }, { now = Date.now(), limits = LIMITS } = {}) {
  if (!KINDS.includes(kind)) throw new TypeError('Unknown kind.')
  if (Buffer.byteLength(text) > limits.fileBytes) throw Object.assign(new Error('The file is too large.'), { code: 'too-large' })
  const folder = keptFolder(userData)
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  for (const at of [auditFolder(userData), folder]) if (!fs.lstatSync(at).isDirectory()) throw new Error('The folder for these files is a link.')
  const id = `${kind}-${new Date(now).toISOString().slice(0, 19).replace(/[-:]/gu, '').replace('T', '-')}-${randomBytes(2).toString('hex')}${names ? '-names' : ''}`
  putFile(path.join(folder, `${id}${ENDING}`), text)
  tidyKept(userData, { now, limits, spare: id })
  return id
}

/** All of them, for the owner. False when one is still there. */
const clearKept = (userData) => namesIn(userData).filter((name) => keptOf(name) || REST.test(name)).map((name) => remove(userData, name)).every(Boolean)

module.exports = { ENDING, ID, LIMITS, clearKept, keptFolder, keptOf, listKept, removeKept, saveKept, tidyKept }

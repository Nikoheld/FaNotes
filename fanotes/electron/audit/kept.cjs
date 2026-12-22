'use strict'

// Files a tool leaves on this device. All of them are in <profile>/.audit/kept, and nowhere else: no tool takes a path. The
// owner sees them in Settings and can delete them there.
//   snapshots to compare with, and reports, outlive the access: one from before an update is of use only after it.
//   pictures of the window and previews of notes show names and text. They go when the access ends, however it ends:
//   whoever ends it calls `endKept`, and a start of the app without an access does as well (after a crash).
//
// The tools do not write them. A tool hands the content to the door (fanotes-audit.cjs), which writes it after it has asked
// for the permission once more.

const fs = require('node:fs')
const path = require('node:path')
const { randomBytes } = require('node:crypto')
const { auditFolder } = require('./pseudonyms.cjs')
const { forgetPast, longPast } = require('./past.cjs')

const MB = 1024 * 1024
/** `totalBytes`: for those that stay, and once more for those that go with the access, so that pictures push out no snapshot. */
const LIMITS = Object.freeze({ each: 10, fileBytes: 10 * MB, totalBytes: 20 * MB, days: 90 })
const ENDINGS = Object.freeze({ snapshot: '.jsonl', report: '.jsonl', picture: '.png', preview: '.pdf' })
const PASSING = Object.freeze(['picture', 'preview'])
const isPassing = ({ kind }) => PASSING.includes(kind)
/** Kind, time (UTC) and four random digits; `-names` when names of notes are in it. */
const ID = /^(snapshot|report|picture|preview)-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-[0-9a-f]{4}(-names)?$/u
const fileName = (id) => `${id}${ENDINGS[ID.exec(id)[1]]}`
/** What a crash left of one, or of the list of old ones as it was written before past.cjs. */
const REST = /^(?:(snapshot|report|picture|preview)-[0-9a-f-]+(?:names)?\.(?:jsonl|png|pdf)|past\.json)\.[0-9a-f]{8}\.tmp$/u
const REST_MS = 60_000

const keptFolder = (userData) => path.join(auditFolder(userData), 'kept')
/** `{ id, kind, at, names }` of a file name; null for any other file. */
const keptOf = (name) => {
  const id = name.replace(/\.[a-z]+$/u, '')
  const [, kind, year, month, day, hour, minute, second, names] = ID.exec(id) ?? []
  const at = kind ? Date.parse(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`) : NaN
  return Number.isFinite(at) && name === fileName(id) ? { id, kind, at, names: Boolean(names) } : null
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

/** The old ones go: past their time, more than there may be of a kind, or too much together. `spare`: the one just written. */
function tidyKept(userData, { now = Date.now(), limits = LIMITS, spare = '' } = {}) {
  const list = listKept(userData)
  const past = longPast(keptFolder(userData), list.map(({ id, at }) => ({ id, over: now - at - limits.days * 86_400_000 })), now)
  const seen = Object.fromEntries(Object.keys(ENDINGS).map((kind) => [kind, 0]))
  const total = { true: 0, false: 0 }
  for (const item of [...list.filter(({ id }) => id === spare), ...list.filter(({ id }) => id !== spare)]) {
    const gone = item.id !== spare && (past.has(item.id) || seen[item.kind] >= limits.each || total[isPassing(item)] + item.bytes > limits.totalBytes)
    if (gone) remove(userData, fileName(item.id))
    else { seen[item.kind] += 1; total[isPassing(item)] += item.bytes }
  }
  for (const name of namesIn(userData)) if (REST.test(name)) { try { if (Math.abs(now - fs.lstatSync(path.join(keptFolder(userData), name)).mtimeMs) > REST_MS) remove(userData, name) } catch { /* gone */ } }
}

/**
 * Writes one (`text`, or `bytes`), only for this user, under a name nobody lists yet: `{ id, keep(), drop() }`. The door
 * writes the call down before `keep`, and only then the oldest ones go. What was not kept, also after a crash, goes at the
 * next look. Throws when it cannot, `too-large` for one that is too large.
 */
function writeKept(userData, { kind, names = false, text, bytes }, { now = Date.now(), limits = LIMITS } = {}) {
  if (!Object.hasOwn(ENDINGS, kind)) throw new TypeError('Unknown kind.')
  const content = bytes ?? Buffer.from(text)
  if (content.length > limits.fileBytes) throw Object.assign(new Error('The file is too large.'), { code: 'too-large' })
  const folder = keptFolder(userData)
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 })
  for (const at of [auditFolder(userData), folder]) if (!fs.lstatSync(at).isDirectory()) throw new Error('The folder for these files is a link.')
  const id = `${kind}-${new Date(now).toISOString().slice(0, 19).replace(/[-:]/gu, '').replace('T', '-')}-${randomBytes(2).toString('hex')}${names ? '-names' : ''}`
  const name = fileName(id)
  const rest = `${name}.${randomBytes(4).toString('hex')}.tmp`
  const drop = () => [rest, name].map((item) => remove(userData, item)).every(Boolean)
  try { fs.writeFileSync(path.join(folder, rest), content, { mode: 0o600, flag: 'wx' }) } catch (error) { drop(); throw error }
  return {
    id, drop,
    keep: () => {
      try { fs.renameSync(path.join(folder, rest), path.join(folder, name)) } catch (error) { drop(); throw error }
      tidyKept(userData, { now, limits, spare: id })
    },
  }
}
/** Both at once, for who has no call to write down. */
const saveKept = (...given) => { const file = writeKept(...given); file.keep(); return file.id }

const clear = (userData, fits) => namesIn(userData).filter((name) => { const kind = keptOf(name)?.kind ?? REST.exec(name)?.[1]; return (kind || REST.test(name)) && fits({ kind }) }).map((name) => remove(userData, name)).every(Boolean)
/** All of them, for the owner. False when one is still there. */
const clearKept = (userData) => [clear(userData, () => true), forgetPast(keptFolder(userData))].every(Boolean)
/** What goes with the access. False when one is still there: on Windows a program can hold it open. */
const endKept = (userData) => clear(userData, isPassing)

module.exports = { ID, LIMITS, clearKept, endKept, fileName, isPassing, keptFolder, keptOf, listKept, saveKept, tidyKept, writeKept }

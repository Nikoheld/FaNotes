'use strict'

// "Insert a note", when the app is killed in the middle of writing it.
//
// An insertion, its undo, its redo and its correction write several files (text, ink and boxes, a PDF, pictures). Before
// the first of them a record goes to the app's own profile (never synced, not part of any note): what each file was and
// what it becomes, as hashes, with a copy of what it was. After the last one the record goes. A record that is there when
// the vault opens means the app died in between, and `repair` puts the note back before anything reads, packs or syncs it:
//   - every file is what it was to become: the step was done, only the record goes
//   - every file is what it was or what it was to become: all of them go back
//   - any file is something else: somebody wrote it since (an edit, a sync). Nothing is touched.
// A vault folder that was moved or renamed in between is known by the note's own files (see `movedHere`).

const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')

const VERSION = 1
/** A record of a vault that was not opened for this long goes: it could only stay for ever. */
const KEEP_MS = 90 * 24 * 60 * 60 * 1000
const RECORD = /^([a-f0-9-]{36})\.json$/u
const COPY = /^([a-f0-9-]{36})\.\d+$/u
const WORKSHEET_ID = /^[a-zA-Z0-9_-]{1,96}$/u
/** The files a note of this name has as an archive. */
const archiveNames = (notePath) => [notePath, notePath.replace(/\.[^./\\]+$/u, '') + '.fanote', `${notePath}.fanote`].filter((name) => name.endsWith('.fanote'))
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex')
const isText = (value) => typeof value === 'string' && value.length > 0

/**
 * @param {object} options
 * @param {() => string} options.directory        the records' folder in the app's profile
 * @param {(target: string, bytes: Uint8Array) => Promise<void>} options.write   replaces a file whole and syncs it
 * @param {(target: string) => Promise<void>} options.remove
 * @param {(id: string, vault: string, notePath: string) => Promise<void>} options.forgetPicture   hands a picture that may be unused to the journal, which deletes it only when its note does not show it
 */
function createPendingInserts({ directory, write, remove, forgetPicture, log = () => {} }) {
  /** Records of steps this process is still writing: a vault that is chosen again meanwhile must not repair them. */
  const running = new Set()
  let waiting = []
  const ended = (id) => {
    running.delete(id)
    if (!running.size) { for (const go of waiting) go(); waiting = [] }
  }
  /** Resolves when no step is being written, or after `ms`. */
  const idle = (ms) => (running.size ? new Promise((resolve) => { waiting.push(resolve); setTimeout(resolve, ms).unref?.() }) : Promise.resolve())

  /** A name that is gone must stay gone after a power cut, or an old record would be read again later. */
  const syncDirectory = async () => {
    if (process.platform === 'win32') return
    const handle = await fsp.open(directory(), 'r').catch(() => null)
    await handle?.sync().catch(() => {})
    await handle?.close().catch(() => {})
  }

  const readOr = async (file, missing) => {
    try { return await fsp.readFile(file) } catch (error) { if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return missing; throw error }
  }

  const hashOf = async (file) => { const bytes = await readOr(file, null); return bytes === null ? null : sha256(bytes) }

  const drop = async (id, copies) => {
    // The record first: copies without a record are swept, a record without its copies could repair nothing.
    await remove(path.join(directory(), `${id}.json`))
    await syncDirectory()
    for (const name of copies) await remove(path.join(directory(), name)).catch(() => {})
  }

  /**
   * Writes the record. `files`: `{ target, before, after, kept, soft }` with bytes (`before` null: the file is new);
   * `kept` names a file that already holds `before` (a PDF), so it is not copied again; `soft` files follow the others and
   * never decide. `still`: files the step does not write and that tell whether the note was moved or merged since (the
   * `note.famd` of an archive whose ink lies beside it): when one changed, nothing is touched. `pictures`: `{ id, files, packed }` and `created`: `{ target, sha256 }` are the files the step creates. Returns `done()`, to call after the last write.
   */
  const begin = async ({ vault, notePath, op, files, still = [], pictures = [], created = [] }) => {
    const id = crypto.randomUUID()
    running.add(id)
    const copies = []
    try {
      await fsp.mkdir(directory(), { recursive: true, mode: 0o700 })
      const entries = []
      for (const [index, file] of files.entries()) {
        const before = file.before === null ? null : sha256(file.before)
        const after = sha256(file.after)
        let copy = file.kept ?? null
        if (before !== null && before !== after && !copy) {
          const name = `${id}.${index}`
          copies.push(name)
          await write(path.join(directory(), name), file.before)
          copy = name
        }
        entries.push({ target: file.target, before, after, copy, soft: file.soft === true })
      }
      await write(path.join(directory(), `${id}.json`), Buffer.from(`${JSON.stringify({ v: VERSION, at: Date.now(), vault, notePath, op, files: entries, still: await Promise.all(still.map(async (target) => ({ target, sha256: await hashOf(target) }))), pictures, created })}\n`, 'utf8'))
    } catch (error) {
      await drop(id, copies).catch(() => {})
      ended(id)
      throw error
    }
    return {
      done: async () => {
        // A record that cannot be removed does no harm: at the next start every file is "after", or newer.
        await drop(id, copies).catch((error) => log('note insert record could not be removed', error))
        ended(id)
      },
      /** The step failed and its files could not all be put back here: the next start tries again. */
      leave: () => { ended(id) },
    }
  }

  /** The record, null when it is damaged (it goes), undefined when a newer version wrote it (it stays for that one). */
  const parse = (raw) => {
    try {
      const record = JSON.parse(raw.toString('utf8'))
      if (record?.v > VERSION) return undefined
      const usable = record?.v === VERSION && isText(record.vault) && isText(record.notePath) && Array.isArray(record.files)
        && record.files.every((file) => isText(file?.target) && path.isAbsolute(file.target) && isText(file.after) && (file.before === null || isText(file.before)))
      return usable ? record : null
    } catch { return null }
  }

  const settle = async (record) => {
    for (const file of Array.isArray(record.still) ? record.still : []) if (await hashOf(file.target) !== file.sha256) return 'newer'
    const states = []
    for (const file of record.files) {
      const now = await hashOf(file.target)
      states.push({ file, was: now === file.before, is: now === file.after })
    }
    const deciding = states.filter(({ file }) => !file.soft)
    if (deciding.some(({ was, is }) => !was && !is)) return 'newer'
    if (states.every(({ file, is, was }) => is || (file.soft && !was))) return 'done'
    // Everything needed is read and checked before the first file goes back.
    const back = []
    for (const { file, was, is } of states) {
      if (was || !is) continue
      if (file.before === null) { back.push({ target: file.target, bytes: null }); continue }
      const source = isText(file.copy) ? (path.isAbsolute(file.copy) ? file.copy : path.join(directory(), path.basename(file.copy))) : null
      const bytes = source ? await readOr(source, null) : null
      if (bytes === null || sha256(bytes) !== file.before) {
        if (file.soft) continue
        return 'copy-lost'
      }
      back.push({ target: file.target, bytes })
    }
    // Against the order they were written in, so a repair that is killed too leaves a state it knows.
    for (const { target, bytes } of back.reverse()) await (bytes === null ? remove(target) : write(target, bytes))
    return 'back'
  }

  /**
   * Pictures the step created and nobody shows any more: whole ones go through the journal, halves are removed here, and
   * so is the copy (`packed`) an archive's working copy took when it was packed in the middle of the step.
   */
  const clearPictures = async (record, result) => {
    for (const picture of Array.isArray(record.pictures) ? record.pictures : []) {
      if (!WORKSHEET_ID.test(picture?.id ?? '')) continue
      await forgetPicture(picture.id, record.vault, record.notePath)
      const files = (Array.isArray(picture.files) ? picture.files : []).filter((file) => isText(file) && path.isAbsolute(file) && path.basename(file).startsWith(`${picture.id}.`))
      const data = files.find((file) => file.endsWith('.json'))
      // The journal finds a picture by its data file. Killed between the two, only the picture is there.
      if (result === 'back' && data && await readOr(data, null) === null) for (const file of files) await remove(file)
      if (result === 'back') for (const file of Array.isArray(picture.packed) ? picture.packed : []) if (isText(file) && path.isAbsolute(file) && path.basename(file).startsWith(`${picture.id}.`)) await remove(file)
    }
    if (result !== 'back') return
    for (const file of Array.isArray(record.created) ? record.created : []) {
      if (!isText(file?.target) || !path.isAbsolute(file.target)) continue
      const bytes = await readOr(file.target, null)
      if (bytes && sha256(bytes) === file.sha256) await remove(file.target)
    }
  }

  const exists = (target) => fsp.stat(target).then(() => true, () => false)
  const within = (root, target) => { const relative = path.relative(root, target); return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative) ? relative : null }

  /** The same folder under another spelling (a drive that ignores case). */
  const sameFolder = async (left, right) => {
    if (left === right) return true
    const [a, b] = await Promise.all([left, right].map((folder) => fsp.stat(folder, { bigint: true }).catch(() => null)))
    return Boolean(a && b && a.ino !== 0n && a.ino === b.ino && a.dev === b.dev)
  }

  /**
   * The record with its paths in this vault, when its own vault folder was moved here; else null. As for the working
   * copies (fanote-mount.cjs, adoptMovedWorkingCopies): the old folder must be gone while its parent is still there,
   * so neither a copy of the vault nor one on a drive that is just not connected is taken for it. And every file of the
   * note in the vault must be here with exactly the content the step knows, before or after.
   */
  const movedHere = async (record, vault) => {
    const parent = path.dirname(record.vault)
    if (!path.isAbsolute(record.vault) || await exists(record.vault) || parent === record.vault || !await exists(parent)) return null
    const here = (target) => { const relative = isText(target) ? within(record.vault, target) : null; return relative === null ? target : path.join(vault, relative) }
    let known = 0
    for (const file of record.files) {
      if (file.soft || within(record.vault, file.target) === null) continue
      const now = await hashOf(here(file.target))
      if (now !== file.before && now !== file.after) return null
      if (now !== null) known += 1
    }
    // An archive is written in its working copy in the profile; the vault only holds the archive itself.
    if (!known && !(await Promise.all(archiveNames(record.notePath).map((name) => exists(path.join(vault, name))))).some(Boolean)) return null
    const all = (list) => (Array.isArray(list) ? list : [])
    return {
      ...record,
      vault,
      files: record.files.map((file) => ({ ...file, target: here(file.target), copy: isText(file.copy) && path.isAbsolute(file.copy) ? here(file.copy) : file.copy })),
      still: all(record.still).map((file) => ({ ...file, target: here(file.target) })),
      pictures: all(record.pictures).map((picture) => ({ ...picture, files: all(picture?.files).map(here), packed: all(picture?.packed).map(here) })),
      created: all(record.created).map((file) => ({ ...file, target: here(file?.target) })),
    }
  }

  /** Puts every interrupted step of this vault right. Runs before anything of the vault is read; never throws. */
  const repair = async (vault) => {
    const results = []
    let names
    try { names = await fsp.readdir(directory()) } catch (error) {
      if (error?.code !== 'ENOENT') log('note insert records could not be read', error)
      return results
    }
    const found = names.map((name) => RECORD.exec(name)?.[1]).filter(Boolean)
    const known = new Set([...running, ...found])
    const records = []
    for (const id of found) {
      if (running.has(id)) continue
      const record = await fsp.readFile(path.join(directory(), `${id}.json`)).then(parse, (error) => { log('note insert record could not be read', error); return undefined })
      if (record !== undefined) records.push({ id, record, at: Number(record?.at) || 0 })
    }
    // The newest first: what it puts back is what the one before it knows.
    for (const { id, record: noted, at } of records.sort((left, right) => right.at - left.at)) {
      let record = noted
      const copies = names.filter((entry) => COPY.exec(entry)?.[1] === id)
      try {
        if (!record) { await drop(id, copies); results.push({ result: 'unreadable' }); continue }
        if (!await sameFolder(record.vault, vault)) {
          record = await movedHere(record, vault)
          if (!record) {
            if (Date.now() - at > KEEP_MS) { await drop(id, copies); results.push({ result: 'expired' }) }
            continue
          }
        }
        const result = await settle(record)
        await clearPictures(record, result)
        await drop(id, copies)
        results.push({ op: record.op, notePath: record.notePath, result })
      } catch (error) {
        // A file that is locked or a disk that is full right now: the record stays for the next start.
        // What it stored for this note may be used by another one until then, so that is no longer removed.
        log('interrupted note insert could not be put right', error)
        if (record?.created?.length) await write(path.join(directory(), `${id}.json`), Buffer.from(`${JSON.stringify({ ...record, created: [] })}\n`, 'utf8')).catch(() => {})
        results.push({ result: 'failed' })
      }
    }
    for (const name of names) {
      const id = COPY.exec(name)?.[1]
      if (id && !known.has(id)) await remove(path.join(directory(), name)).catch(() => {})
    }
    return results
  }

  return { begin, idle, remove, repair }
}

module.exports = { createPendingInserts }

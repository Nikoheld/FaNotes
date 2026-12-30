'use strict'

// Work that could not be saved when FaNotes closed (the vault folder is gone, the note is read-only, the disk is full,
// a network drive hangs). Closing must stay possible, and nothing typed or drawn may be lost over it:
//
// - `createWriteCapture` keeps the arguments of every note write that is running or failed while the app closes, so the
//   main process holds the content even when the window can no longer be asked.
// - `createUnsavedStore` writes that content to `<userData>/unsaved/<batch>/` (batch.json plus one file per item, each
//   flushed to disk; a batch counts only once its batch.json exists). It is written before the user is asked, so a
//   shutdown or a kill while the dialog is open loses nothing. Everything here is synchronous: it also runs in the last
//   moments of an OS shutdown.
// - `restoreBatch` puts a batch back into the vault at a later start. A note is only written in place when its file
//   still holds what it held before the unsaved edit. Otherwise the recovered content becomes a new note next to it, so
//   a newer file is never overwritten. What cannot be placed stays in the store.
// - `exportBatch` writes the content as ordinary files into a folder the user picks.

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { sameNote } = require('./ink-identity.cjs')
const { assertReplaceable, composeSidePages, readSidePages } = require('./side-pages-save.cjs')

/**
 * The base of a page that belongs to none of the files there are: another note has its name, or its note is gone. No file ever
 * has this date, so also a FaNotes from before this mark never puts it back in place, but always into a copy.
 */
const APART = 'apart'
/** Why: another note has the name, its note is gone, nobody can say, its handwriting was never read, or the strokes are beside a page that cannot grow. */
const APART_REASONS = new Set(['replaced', 'gone', 'unclear', 'unread', 'beside'])

const BATCH_VERSION = 1
const BATCH_FILE = 'batch.json'
const KINDS = new Set(['text', 'ink', 'sidePages', 'textFields', 'worksheet', 'story'])
const NOTE_INK_MARKER = /<!--\s*fanotes-ink:([a-zA-Z0-9_-]{1,96})\s*-->/u

const digest = (text) => crypto.createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex')
/** The same text apart from line endings and trailing whitespace (a save trims it), as `sameNoteText` in externalTabs.mjs. */
const normalText = (text) => String(text ?? '').replace(/\r\n?/gu, '\n').replace(/\s+$/u, '')
const sameText = (left, right) => normalText(left) === normalText(right)
const errorText = (error) => String(error?.message ?? error ?? '')

/** The plain reason of a failed write, as a fixed word the window has a sentence for. */
function failureReason(error, { vaultReachable = true } = {}) {
  if (!vaultReachable) return 'vault-missing'
  if (!error) return 'slow'
  const text = `${error.code ?? ''} ${errorText(error)}`
  if (/\bNOTE_(?:UNSURE|WAITS)\b/u.test(text)) return 'unclear'
  if (/\b(?:ENOSPC|EDQUOT)\b/u.test(text)) return 'disk-full'
  if (/\b(?:EACCES|EPERM|EROFS)\b|schreibgeschützt/u.test(text)) return 'read-only'
  if (/\b(?:ENOENT|ENOTDIR)\b|ausserhalb von FaNotes gelöscht/u.test(text)) return 'missing'
  if (/\b(?:EIO|ENXIO|ENODEV|ESTALE|ETIMEDOUT|EHOSTDOWN|EHOSTUNREACH|ENETDOWN|ENETUNREACH|ECONNRESET|ENOTCONN|EBUSY|UNKNOWN)\b/u.test(text)) return 'offline'
  return 'other'
}

/**
 * Remembers note writes while they run. `describe(channel, args)` names the item a write carries (or null for a channel
 * that carries none). A finished write forgets its item; a failed one counts as unsaved only while the app is closing
 * (`arm`). Failures from before are kept aside for one case: a window that hangs and can no longer say what it holds.
 */
const MAX_EARLY = 24
function createWriteCapture(describe) {
  let armed = false
  let counter = 0
  const running = new Map()
  const failed = new Map()
  const early = new Map()
  return {
    arm() { armed = true },
    /** A window is being closed: everything is being written right now. */
    armed: () => armed,
    disarm() { armed = false; failed.clear() },
    /** `owner`: the window that writes it. */
    started(channel, args, owner) {
      const item = describe(channel, args)
      if (!item) return null
      counter += 1
      running.set(counter, owner === undefined ? item : { ...item, owner })
      return counter
    },
    settled(token, error = null) {
      const item = running.get(token)
      if (!item) return
      running.delete(token)
      // A later write of the same thing replaces the earlier one, and a success means it is on disk.
      for (const key of [item.key, ...(item.covers ?? [])]) { failed.delete(key); early.delete(key) }
      if (!error) return
      const entry = { ...item, error: { code: error.code ?? null, message: errorText(error) } }
      if (armed) failed.set(item.key, entry)
      else early.set(item.key, entry)
      if (early.size > MAX_EARLY) early.delete(early.keys().next().value)
    },
    /** Resolves once no write runs any more (bounded). */
    async idle(timeoutMs = 10_000) {
      const end = Date.now() + timeoutMs
      while (running.size && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 40))
    },
    /** What is not on disk: failed writes, and the newest running write of each item. `hung`: earlier failures too. `only`: of this window. */
    items({ hung = false, only } = {}) {
      const all = new Map([...(hung ? early : []), ...failed])
      for (const item of running.values()) all.set(item.key, { ...item, error: null })
      return [...all.values()].filter((item) => only === undefined || item.owner === only)
    },
  }
}

function writeFlushed(file, data) {
  const fd = fs.openSync(file, 'wx', 0o600)
  try {
    fs.writeFileSync(fd, data)
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
}

/** What a window could not save when it closed, once per window: a new save of the same one replaces the one before only after it is complete. */
function createUnsavedStore({ directory, now = () => new Date(), log = () => {} }) {
  /** Window -> its batches and their items. */
  const sessions = new Map()
  /** Pages that wait while the app goes on (`keep`): key -> its batches and items, and the window that has them. */
  const kept = new Map()
  const root = () => (typeof directory === 'function' ? directory() : directory)
  const remove = (id) => {
    if (!/^[0-9a-z-]{8,80}$/u.test(String(id))) return
    const target = path.join(root(), id)
    // Without its batch.json a half-deleted batch is never taken for a real one.
    fs.rmSync(path.join(target, BATCH_FILE), { force: true })
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 40 })
  }
  const write = (meta, items) => {
    const id = `${now().toISOString().replace(/[^0-9]/gu, '').slice(0, 14)}-${crypto.randomBytes(6).toString('hex')}`
    const target = path.join(root(), id)
    fs.mkdirSync(target, { recursive: true, mode: 0o700 })
    try {
      const entries = items.map((item, index) => {
        const data = JSON.stringify(item.data)
        const file = `item-${index + 1}.json`
        writeFlushed(path.join(target, file), data)
        return { kind: item.kind, key: item.key, path: item.path, ...(item.base !== undefined ? { base: item.base } : {}), ...(item.context ? { context: true } : {}), file, sha256: digest(data) }
      })
      writeFlushed(path.join(target, BATCH_FILE), `${JSON.stringify({ v: BATCH_VERSION, id, at: now().toISOString(), ...meta, items: entries }, null, 2)}\n`)
    } catch (error) {
      fs.rmSync(target, { recursive: true, force: true })
      throw error
    }
    return id
  }
  /**
   * One batch has at most one page of handwriting for a note, as every version before knows it: each further one gets a batch of
   * its own. Null: not all of it could be written, and nothing was.
   */
  const writeAll = (meta, items) => {
    const ids = []
    try {
      for (const part of batchesOf(items)) ids.push(write(meta, part))
      return ids
    } catch (error) {
      log('unsaved work could not be stored', { error: errorText(error) })
      drop(ids)
      return null
    }
  }
  const drop = (ids) => {
    for (const id of ids) try { remove(id) } catch (error) { log('unsaved work: batch not removed', { error: errorText(error) }) }
  }
  const read = (id) => {
    const target = path.join(root(), id)
    const batch = JSON.parse(fs.readFileSync(path.join(target, BATCH_FILE), 'utf8'))
    if (batch?.v !== BATCH_VERSION || batch.id !== id || !Array.isArray(batch.items)) throw new Error('unknown batch')
    const items = []
    for (const entry of batch.items) {
      if (!KINDS.has(entry?.kind) || !/^item-\d{1,6}\.json$/u.test(String(entry.file))) continue
      const data = fs.readFileSync(path.join(target, entry.file), 'utf8')
      if (digest(data) !== entry.sha256) { log('unsaved work: damaged item skipped', { id, file: entry.file }); continue }
      items.push({ kind: entry.kind, key: entry.key, path: entry.path, ...(entry.base !== undefined ? { base: entry.base } : {}), ...(entry.context ? { context: true } : {}), data: JSON.parse(data) })
    }
    return { id, at: batch.at, vaultPath: batch.vaultPath ?? null, items }
  }
  return {
    /** Writes the batches of this window. Returns false (and keeps the previous ones) when the profile cannot be written. */
    save({ vaultPath, items, owner = 'main' }) {
      if (!items.some((item) => !item.context)) return false
      const next = writeAll({ vaultPath }, items)
      if (!next) return false
      const earlier = sessions.get(owner)
      sessions.delete(owner)
      if (earlier) drop(earlier.ids)
      // They are in this one now.
      const stored = new Set(items.map((item) => item.key))
      for (const list of [kept, sessions]) for (const [key, page] of [...list]) if (page.keys.every((one) => stored.has(one))) { list.delete(key); drop(page.ids) }
      sessions.set(owner, { ids: next, keys: [...stored] })
      return true
    },
    /** One page that waits while the app goes on, in the place of its earlier state; without items it is saved. True: it is stored. */
    keep(key, { vaultPath, items, owner = 'main' }) {
      const earlier = kept.get(key)
      const ids = items.length ? writeAll({ vaultPath }, items) : []
      // The state from before is better than none.
      if (!ids) return false
      kept.delete(key)
      if (earlier) drop(earlier.ids)
      if (ids.length) kept.set(key, { ids, keys: items.map((item) => item.key), owner })
      return ids.length > 0
    },
    /** Everything was saved after all: these batches are not needed. `owner`: only those of this window. */
    discardSession(owner) {
      for (const [name, { ids }] of [...sessions]) if (owner === undefined || owner === name) { sessions.delete(name); drop(ids) }
    },
    /** The user leaves these batches behind: nothing in this session touches them any more. `owner`: only those of this window. */
    sealSession(owner) {
      for (const name of [...sessions.keys()]) if (owner === undefined || owner === name) sessions.delete(name)
      for (const [key, page] of [...kept]) if (owner === undefined || owner === page.owner) kept.delete(key)
    },
    sessionIds: (owner) => [...[...sessions].filter(([name]) => owner === undefined || owner === name), ...[...kept].filter(([, page]) => owner === undefined || owner === page.owner)].flatMap(([, { ids }]) => ids),
    list() {
      let names = []
      try { names = fs.readdirSync(root()) } catch { return [] }
      const batches = []
      for (const name of names.sort()) {
        if ([...sessions.values(), ...kept.values()].some(({ ids }) => ids.includes(name)) || !fs.existsSync(path.join(root(), name, BATCH_FILE))) continue
        try { batches.push(read(name)) } catch (error) { log('unsaved work: unreadable batch kept', { id: name, error: errorText(error) }) }
      }
      return batches
    },
    read,
    remove,
    /** Keeps only `items` of a batch (written as a new batch first, then the old one goes). */
    replace(batch, items) {
      if (items.some((item) => !item.context)) write({ vaultPath: batch.vaultPath, at: batch.at }, items)
      remove(batch.id)
    },
  }
}

/**
 * Items of one note belong together: its text, ink, side pages and text boxes are restored in place or as one copy. A page that
 * is set apart, and a second one that waited for the same name, belong to nobody else: each with its own parts.
 */
const pageOf = (item) => String(item.key ?? '').split('\0')[2] ?? ''
function groupByNote(items) {
  const notes = new Map()
  for (const item of items) {
    if (item.kind === 'story' || item.kind === 'worksheet') continue
    const page = pageOf(item)
    const own = page && (item.base === APART || item.context || (item.kind === 'ink' && notes.get(item.path)?.ink)) ? `${item.path}\0${page}` : item.path
    const note = notes.get(own) ?? { path: item.path }
    note[item.kind] = item
    notes.set(own, note)
  }
  return [...notes.values()].filter((note) => ['text', 'ink', 'sidePages', 'textFields'].some((kind) => note[kind] && !note[kind].context))
}

const batchesOf = (items) => {
  const rest = items.filter((item) => item.kind === 'story' || item.kind === 'worksheet')
  const [first = [], ...further] = groupByNote(items).reduce((batches, note) => {
    const own = [note.text, note.ink, note.sidePages, note.textFields].filter(Boolean)
    const free = batches.find((batch) => !batch.some((item) => item.path === note.path))
    if (free) free.push(...own)
    else batches.push(own)
    return batches
  }, [])
  const placed = new Set([first, ...further].flat())
  return [[...rest, ...first, ...items.filter((item) => item.context && !placed.has(item))], ...further].filter((batch) => batch.length)
}

const inkStampOf = (payload) => {
  try {
    const stamp = JSON.parse(payload.drawingJson)?.updatedAt
    return typeof stamp === 'string' && Number.isFinite(Date.parse(stamp)) ? new Date(stamp).toISOString() : null
  } catch {
    return null
  }
}

/** Two pages of one note from the same window: the one drawn later holds what the other holds. */
const isLaterInk = (item, known) => {
  const [stamp, other] = [inkStampOf(item.data), inkStampOf(known.data)]
  return stamp !== null && (other === null || stamp > other)
}
/** `base`: the page this window saved last. One from before that is in the file already. Not to be asked of a page of another device: its clock may be ahead. */
const isSavedInk = (item) => typeof item.base === 'string' && (inkStampOf(item.data) ?? '') <= item.base

const isPdf = (notePath) => /\.pdf$/iu.test(notePath)
const folderOf = (notePath) => notePath.split('/').slice(0, -1).join('/')
const stemOf = (notePath) => (notePath.split('/').pop() ?? notePath).replace(/\.[^.]+$/u, '')
const missing = (error) => /ENOENT|ENOTDIR|no such file|nicht gefunden/iu.test(`${error?.code ?? ''} ${errorText(error)}`)
const orMissing = (promise) => Promise.resolve(promise).catch((error) => { if (missing(error)) return null; throw error })

/**
 * What is still unsaved about a note, compared with the vault now: parts whose content is on disk already fall away.
 * Handwriting that is there and damaged (RECORD_UNREADABLE in main.cjs) stays as it is, and the strokes go into a copy beside
 * it. Any other read that fails decides nothing: the batch is kept.
 */
async function openParts(note, io) {
  const parts = {}
  if (note.text && !note.text.context) {
    const disk = await orMissing(io.readText(note.path))
    if (disk === null || !sameText(disk, note.text.data.content)) parts.text = { disk, inPlace: disk !== null && note.text.base !== undefined && sameText(disk, note.text.base) }
  }
  if (note.ink && !note.ink.context) {
    let damaged = false
    const stored = await orMissing(Promise.resolve(io.readInk(note.path)).catch((error) => { if (!/ist beschädigt/u.test(errorText(error))) throw error; damaged = true; return null }))
    const stamp = stored?.updatedAt ?? null
    const { madeOn } = note.ink.data
    // Drawn on a note without handwriting, and there is none now: that can be another note. Where nobody knows on which one they
    // were drawn (`madeOn` is missing: it could not be read, or an older version stored them), they are not put into this one.
    const sameOne = stored !== null || Boolean(madeOn && sameNote(madeOn, await io.noteFacts(note.path)))
    if (stamp === null || stamp !== inkStampOf(note.ink.data)) parts.ink = { inPlace: damaged || !sameOne ? false : note.ink.base !== undefined ? stamp === note.ink.base : stored === null, version: stored ? stored.inkVersion : '' }
  }
  if (note.sidePages) {
    const disk = await orMissing(io.readSidePages(note.path))
    const { source, known } = note.sidePages.data
    // With the pages they were drawn on they are put together with whatever the file has now.
    if (known !== undefined) {
      const adds = addsSidePages(disk, note.sidePages.data)
      if (adds) parts.sidePages = { inPlace: adds !== 'copy' }
    }
    else if (disk !== source) parts.sidePages = { inPlace: isReplaceable(disk) && (note.sidePages.base !== undefined ? (disk === null ? note.sidePages.base === null : digest(disk) === note.sidePages.base) : disk === null) }
  }
  // Text boxes merge one by one and the newer edit of a box wins, so they never replace anything newer.
  if (note.textFields) parts.textFields = { inPlace: true }
  return parts
}

const isReplaceable = (disk) => { try { assertReplaceable(disk); return true } catch { return false } }
/** Whether the file lacks something of these pages. `copy`: it is damaged and stays as it is. */
const addsSidePages = (disk, { source, known }) => {
  if (disk === null) return Boolean(readSidePages(source)?.ink.ink.length)
  try { return composeSidePages({ existing: disk, source, known }).changed } catch { return 'copy' }
}
/** Two boards of one PDF, one after the other, as one: from the pages the first started with to those of the last. */
const joinSidePages = (first, next) => ({ source: composeSidePages({ existing: first.source, source: next.source, known: next.known }).text, known: first.known })

/** True when the vault already holds everything this batch kept (a later autosave got through before the app ended). */
async function batchIsSettled(batch, io) {
  if (batch.items.some((item) => !item.context && (item.kind === 'story' || item.kind === 'worksheet' || item.kind === 'textFields'))) return false
  for (const note of groupByNote(batch.items)) {
    if (Object.keys(await openParts(note, io)).length) return false
  }
  return true
}

/** A page for a file it was not made for. */
const pageData = ({ data: { inkBase: _inkBase, madeOn: _madeOn, ...page } }) => page

async function restoreInPlace(note, parts, io) {
  if (parts.text) await io.writeText(note.path, note.text.data.content)
  if (parts.sidePages) await io.writeSidePages(note.path, note.sidePages.data.source, note.sidePages.data.known)
  if (parts.ink) {
    // The file was the page these strokes were drawn on when it was looked at (`inPlace`): the save starts from the name it has
    // now, so what another device writes meanwhile stays, and what was erased does not come back. The name of the last session
    // (`inkBase`) means nothing any more.
    const { inkBase: _inkBase, madeOn: _madeOn, ...page } = note.ink.data
    const { version } = parts.ink
    const saved = await io.saveInk({ ...page, ...(typeof version === 'string' ? { inkBase: version } : {}), noteRelativePath: note.path })
    // The first ink of a note also adds its marker to the text, which the closing window never got to.
    if (!isPdf(note.path) && saved?.id) {
      const text = await io.readText(note.path)
      if (!NOTE_INK_MARKER.test(text)) await io.writeText(note.path, `${text}${text && !text.endsWith('\n') ? '\n' : ''}<!-- fanotes-ink:${saved.id} -->\n`)
    }
  }
  if (parts.textFields) await io.mergeTextFields(note.path, note.textFields.data.ops)
}

/** The recovered content as a note of its own, next to the original, whose file is not touched. */
async function restoreAsCopy(note, io) {
  const name = io.copyName(stemOf(note.path))
  let copyPath
  if (isPdf(note.path)) {
    copyPath = await io.createPdf(folderOf(note.path), `${name}.pdf`, await io.readPdf(note.path))
    await io.copyPdfFrame?.(note.path, copyPath)
  } else {
    const text = note.text?.data.content ?? await orMissing(io.readText(note.path)) ?? ''
    let ink = note.ink ? pageData(note.ink) : null
    const marker = NOTE_INK_MARKER.exec(text)?.[1]
    // Two notes must not share one drawing: the copy gets its own, also when only the text was unsaved.
    if (!ink && marker) ink = await Promise.resolve(io.readInkRecord(marker)).catch(() => null)
    copyPath = await io.createNote(folderOf(note.path), `${name}.md`)
    const id = crypto.randomUUID()
    const bare = text.replace(NOTE_INK_MARKER, ink ? `<!-- fanotes-ink:${id} -->` : '')
    await io.writeText(copyPath, ink && !marker ? `${bare}${bare && !bare.endsWith('\n') ? '\n' : ''}<!-- fanotes-ink:${id} -->\n` : bare)
    if (ink) await io.saveInk({ ...ink, id, noteRelativePath: copyPath })
  }
  if (isPdf(note.path) && note.ink) await io.saveInk({ ...pageData(note.ink), id: crypto.randomUUID(), noteRelativePath: copyPath })
  if (note.sidePages) await io.writeSidePages(copyPath, note.sidePages.data.source)
  if (note.textFields) await io.mergeTextFields(copyPath, { upserts: note.textFields.data.ops?.upserts ?? [], deletes: [] })
  return copyPath
}

/**
 * Puts the notes of a batch back. Each note ends as `restored` (in place), `copy` (its file changed meanwhile, is gone or
 * cannot be written: a new note beside it), `unchanged` (already on disk) or `kept` (not possible now, still stored).
 * Story files are returned untouched: the window merges them with the same rules as the sync.
 */
async function restoreBatch(batch, io) {
  const notes = []
  const left = []
  for (const note of groupByNote(batch.items)) {
    const own = [note.text, note.ink, note.sidePages, note.textFields].filter(Boolean)
    try {
      const parts = await openParts(note, io)
      if (!Object.keys(parts).length) { notes.push({ path: note.path, outcome: 'unchanged' }); continue }
      let inPlace = Object.values(parts).every((part) => part.inPlace) && await io.noteExists(note.path)
      if (inPlace) {
        try {
          await restoreInPlace(note, parts, io)
          notes.push({ path: note.path, outcome: 'restored' })
          continue
        } catch (error) {
          if (failureReason(error) !== 'read-only') throw error
          inPlace = false
        }
      }
      notes.push({ path: note.path, outcome: 'copy', copyPath: await restoreAsCopy(note, io) })
    } catch (error) {
      notes.push({ path: note.path, outcome: 'kept', reason: failureReason(error) })
      left.push(...own)
    }
  }
  for (const item of batch.items.filter((entry) => entry.kind === 'worksheet')) {
    const note = { path: item.path }
    try {
      const stored = await orMissing(io.readWorksheet(item.data.document.id))
      // A worksheet carries the date it was loaded with; a newer one on disk stays as it is.
      if (stored && stored.updatedAt === item.data.document.updatedAt) {
        await io.saveWorksheet(item.data.document)
        notes.push({ ...note, outcome: 'restored' })
        continue
      }
      notes.push({ ...note, outcome: 'kept', reason: stored ? 'changed' : 'missing' })
    } catch (error) {
      notes.push({ ...note, outcome: 'kept', reason: failureReason(error) })
    }
    left.push(item)
  }
  const stories = batch.items.filter((entry) => entry.kind === 'story')
  return { notes, left: [...left, ...stories], stories: stories.map((item) => ({ batch: batch.id, key: item.key, path: item.path, content: item.data.content })) }
}

const safeName = (name) => name.replace(/[\\/:*?"<>|\u0000-\u001f]/gu, ' ').replace(/\s+/gu, ' ').trim().slice(0, 120) || 'Notiz'
const storyFileOf = (filePath) => /^(.+?\.story)\/(.+)$/iu.exec(filePath)

/** The readable text of a story scene, so that a saved copy can be read without FaNotes. */
function sceneText(content) {
  try {
    const scene = JSON.parse(content)
    if (!Array.isArray(scene?.paragraphs)) return null
    return scene.paragraphs.filter((paragraph) => !paragraph.deleted).map((paragraph) => (paragraph.runs ?? []).map((run) => run.text ?? '').join('')).join('\n\n')
  } catch {
    return null
  }
}

/**
 * Writes the items as files into a new folder inside `parent`: `Name.md` (and `Name.famd` with handwriting and text
 * boxes, the pair FaNotes itself uses), the PDF when it can still be read, stories as their `.story` files plus a text
 * file. Returns the folder. Existing files are never replaced.
 */
async function exportBatch(items, parent, { folderName, serializeFamd, stripPayload, readPdf }) {
  let directory = null
  for (let number = 1; number < 1000 && !directory; number += 1) {
    const candidate = path.join(parent, number === 1 ? folderName : `${folderName} ${number}`)
    try { fs.mkdirSync(candidate); directory = candidate } catch (error) { if (error?.code !== 'EEXIST') throw error }
  }
  if (!directory) throw new Error('EEXIST')
  const used = new Set()
  const unique = (stem) => {
    for (let number = 1; ; number += 1) {
      const candidate = number === 1 ? stem : `${stem} ${number}`
      const key = candidate.toLocaleLowerCase('en-US')
      if (!used.has(key)) { used.add(key); return candidate }
    }
  }
  for (const note of groupByNote(items)) {
    const stem = path.join(directory, unique(safeName(stemOf(note.path))))
    const text = stripPayload(note.text?.data.content ?? '')
    if (!isPdf(note.path) && note.text) writeFlushed(`${stem}.md`, text)
    if (note.ink || note.textFields) {
      writeFlushed(`${stem}.famd`, serializeFamd(text, { ink: note.ink ? JSON.parse(note.ink.data.drawingJson) : null, textFields: note.textFields?.data.ops?.upserts ?? [] }))
    }
    if (note.sidePages) writeFlushed(`${stem}.side-pages.famd`, note.sidePages.data.source)
    if (isPdf(note.path)) {
      const pdf = await Promise.resolve(readPdf(note.path)).catch(() => null)
      if (pdf) writeFlushed(`${stem}.pdf`, pdf)
    }
  }
  const stories = new Map()
  for (const item of items) {
    if (item.kind === 'worksheet') writeFlushed(path.join(directory, `${unique(`worksheet-${safeName(item.data.document.id)}`)}.json`), `${JSON.stringify(item.data.document, null, 2)}\n`)
    if (item.kind !== 'story') continue
    const match = storyFileOf(item.path)
    if (!match || match[2].split('/').some((part) => !part || part === '.' || part === '..')) continue
    if (!stories.has(match[1])) stories.set(match[1], unique(safeName(match[1].split('/').pop().replace(/\.story$/iu, ''))))
    const story = stories.get(match[1])
    const target = path.join(directory, `${story}.story`, ...match[2].split('/').map(safeName))
    fs.mkdirSync(path.dirname(target), { recursive: true })
    writeFlushed(target, item.data.content)
    const text = /^scenes\//u.test(match[2]) ? sceneText(item.data.content) : null
    if (text !== null) fs.appendFileSync(path.join(directory, `${story}.txt`), `${text}\n\n\n`, { mode: 0o600 })
  }
  return directory
}

module.exports = { APART, APART_REASONS, batchIsSettled, createUnsavedStore, createWriteCapture, digest, exportBatch, failureReason, groupByNote, inkStampOf, isLaterInk, isSavedInk, joinSidePages, restoreBatch, sameText }

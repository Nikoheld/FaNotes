'use strict'

const { randomUUID } = require('node:crypto')
const path = require('node:path')
const { editOf, judgeInk } = require('./ink-identity.cjs')
const { sameFileIdentity } = require('./note-save-guard.cjs')

/**
 * The versions of `.famd` files that the window's boards come from. A board gets the name of the version it loaded and gives it
 * back with every save; the version then moves on with what that board saved. So a save can tell a stroke that was deleted on the
 * board from one the board never had. In memory only, and the oldest pages go: of those only the file is still known.
 *
 * `apart`: the page is not a version of the file that is written now. It came from another file (a loose `X.famd` arrived beside the
 * open archive, the importer took it in), or nobody knows it any more. What that file has and the page has
 * not is new then, and what it lacks was never erased in it (`composeInkSave`).
 *
 * A note without handwriting has such a name as well (`bare`): strokes can be made on it and wait, and by then another note can
 * have its name. `note`: what tells the note from others (ink-identity.cjs), `made`: when its page was begun.
 */
const FILES_KNOWN = 1000
const BARE_KNOWN = 300
function createInkVersions({ maxCount = 24, maxChars = 48 * 1024 * 1024 } = {}) {
  const versions = new Map()
  /** Pages that had to go: name -> `{ target, identity }`. */
  const gone = new Map()
  const bare = new Map()
  const all = () => [...versions.values(), ...gone.values(), ...bare.values()]
  const known = (name) => versions.get(name) ?? gone.get(name) ?? bare.get(name)
  const factsOf = ({ target, identity, note, made }) => ({ target, identity, note, made })
  const keep = (name, version) => {
    versions.delete(name)
    versions.set(name, version)
    let chars = 0
    for (const item of versions.values()) chars += item.source.length
    for (const [oldest, item] of versions) {
      if (oldest === name || (versions.size <= maxCount && chars <= maxChars)) break
      versions.delete(oldest)
      gone.set(oldest, factsOf(item))
      if (gone.size > FILES_KNOWN) gone.delete(gone.keys().next().value)
      chars -= item.source.length
    }
    return name
  }
  return {
    /** The name of the version `identity` of `target`, when a board already has it. */
    find(target, identity) {
      for (const [name, version] of versions) if (version.target === target && version.loaded && version.identity && sameFileIdentity(version.identity, identity)) return keep(name, version)
      return null
    },
    add: (target, identity, source, made = null) => keep(randomUUID(), { target, identity, source, loaded: true, made }),
    /** The name of a note that has no handwriting. */
    addBare(note) {
      const name = randomUUID()
      bare.set(name, { target: null, identity: null, note, made: null, bare: true })
      if (bare.size > BARE_KNOWN) bare.delete(bare.keys().next().value)
      return name
    },
    /** The name of a note whose handwriting is not read yet: whatever its file has, this page does not know it. */
    addUnread(note) {
      const name = randomUUID()
      gone.set(name, { target: null, identity: null, note, made: null })
      return name
    },
    /** What the note of this version is known by; asked for after the page was handed out, so that nobody waits for it. */
    describe(name, note) {
      const version = known(name)
      if (version && note) version.note = note
    },
    noteOf: (name) => known(name)?.note ?? null,
    isBare: (name) => bare.has(name),
    /** Whether the page `name` was made on the note that is there `now` (`judgeInk`). */
    judge: (name, now, options) => judgeInk(known(name) ?? {}, now, options),
    /** The app (or the sync, when it changed no word) wrote the text file of a note: whoever knew it as it was knows it now. */
    noteWritten(target, before, note) {
      if (!before || !note) return
      for (const version of all()) if (version.note?.file?.target === target && sameFileIdentity(version.note.file, before)) version.note = { made: version.note.made, ...note }
    },
    /**
     * The open tab has taken in the text (or the PDF) that is there now: whoever has this note on the screen is on that version
     * from here on. `seen`: the pages without unsaved strokes. Any other one goes along only when it is an edit of what it was
     * drawn on. What the handwriting file says against it counts more (`made`, `ink`, as in `judgeInk`).
     */
    noteTaken({ note, ink, made }, seen) {
      const names = new Set(seen)
      for (const [name, version] of [...versions, ...gone, ...bare]) {
        const was = version.note
        if (!was?.file || was.file.target !== note.file.target || sameFileIdentity(was.file, note.file)) continue
        if (was.marker && note.marker && was.marker !== note.marker) continue
        const fits = version.bare ? !ink : version.made ? Boolean(ink) && version.made === made : editOf(was, note)
        if (fits && (names.has(name) || editOf(was, note))) version.note = { made: was.made, ...note }
      }
    },
    /** Whether a page is known on another version of this note than `note`. */
    knowsOlder: (note) => all().some((version) => version.note?.file?.target === note.file.target && !sameFileIdentity(version.note.file, note.file)),
    /** `''`: the board started without a page. Undefined only when the window says nothing at all. */
    get(name, target) {
      if (name === '' || bare.has(name)) return { source: '', identity: null }
      if (typeof name !== 'string') return undefined
      const version = versions.get(name)
      if (version) return version.target === target ? { source: version.source, identity: version.identity, ...(version.apart ? { apart: true } : {}) } : { source: version.source, identity: null, apart: true }
      const lost = gone.get(name)
      return { source: '', identity: lost?.target === target ? lost.identity : null, apart: true }
    },
    /** The file a page comes from, while it holds exactly that page; null when nobody can say. `''`: there was no page. */
    fileOf(name) {
      if (name === '' || bare.has(name)) return ''
      const version = versions.get(name)
      return version?.identity && !version.apart ? version.source : null
    },
    /** A page this window wrote itself, not one it was given: its date is of this computer's clock. */
    isOwn: (name) => versions.get(name)?.loaded === false,
    /** After an ink save: `source` is the board's page now. `identity` null: the file holds more than that. */
    saved(name, target, identity, source, made = null) {
      // A board that did not say where its page comes from gets no name either: nobody would give it back.
      if (typeof name !== 'string') return undefined
      // A page that was loaded can be the start of two boards (the note left and opened again while a save was on its way): the name
      // stays with that page, or the other board would seem to have what this one drew and write it away.
      const version = versions.get(name)
      // Once written into another file, that file can be brought again as it was (a sync): it stays another one.
      const apart = name !== '' && !bare.has(name) && (version?.target !== target || version.apart === true)
      return keep(version?.target === target && !version.loaded ? name : randomUUID(), { target, identity, source, loaded: false, note: known(name)?.note, made, ...(apart ? { apart } : {}) })
    },
    /** The app renamed or moved a file, or the folder it is in: the pages on the boards are versions of it under its new name. */
    moved(from, to) {
      const follow = (target) => (target === from ? to : target?.startsWith(`${from}${path.sep}`) ? `${to}${target.slice(from.length)}` : target)
      for (const version of all()) {
        version.target = follow(version.target)
        if (version.note?.file) version.note = { ...version.note, file: { ...version.note.file, target: follow(version.note.file.target) } }
      }
    },
    /** A page of a file in this folder is known. */
    knowsIn: (folder) => all().some((version) => (version.target ?? version.note?.file?.target)?.startsWith(`${folder}${path.sep}`)),
    /** The app wrote the file anew and kept its ink (text, statistics): whoever knew the old one knows the new one. */
    sameInk(target, before, after) {
      if (!before || !after) return
      for (const version of [...versions.values(), ...gone.values()]) if (version.target === target && version.identity && sameFileIdentity(version.identity, before)) version.identity = after
    },
  }
}

module.exports = { createInkVersions }

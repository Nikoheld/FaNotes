'use strict'

const { randomUUID } = require('node:crypto')
const path = require('node:path')
const { sameFileIdentity } = require('./note-save-guard.cjs')

/**
 * The versions of `.famd` files that the window's boards come from. A board gets the name of the version it loaded and gives it
 * back with every save; the version then moves on with what that board saved. So a save can tell a stroke that was deleted on the
 * board from one the board never had. In memory only, and the oldest pages go: of those only the file is still known.
 *
 * `apart`: the page is not a version of the file that is written now. It came from another file (a loose `X.famd` arrived beside the
 * open archive, the importer took it in), or nobody knows it any more. What that file has and the page has
 * not is new then, and what it lacks was never erased in it (`composeInkSave`).
 */
const FILES_KNOWN = 1000
function createInkVersions({ maxCount = 24, maxChars = 48 * 1024 * 1024 } = {}) {
  const versions = new Map()
  /** Pages that had to go: name -> `{ target, identity }`. */
  const gone = new Map()
  const keep = (name, version) => {
    versions.delete(name)
    versions.set(name, version)
    let chars = 0
    for (const item of versions.values()) chars += item.source.length
    for (const [oldest, item] of versions) {
      if (oldest === name || (versions.size <= maxCount && chars <= maxChars)) break
      versions.delete(oldest)
      gone.set(oldest, { target: item.target, identity: item.identity })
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
    add: (target, identity, source) => keep(randomUUID(), { target, identity, source, loaded: true }),
    /** `''`: the board started without a page. Undefined only when the window says nothing at all. */
    get(name, target) {
      if (name === '') return { source: '', identity: null }
      if (typeof name !== 'string') return undefined
      const version = versions.get(name)
      if (version) return version.target === target ? { source: version.source, identity: version.identity, ...(version.apart ? { apart: true } : {}) } : { source: version.source, identity: null, apart: true }
      const lost = gone.get(name)
      return { source: '', identity: lost?.target === target ? lost.identity : null, apart: true }
    },
    /** The file a page comes from, while it holds exactly that page; null when nobody can say. `''`: there was no page. */
    fileOf(name) {
      if (name === '') return ''
      const version = versions.get(name)
      return version?.identity && !version.apart ? version.source : null
    },
    /** A page this window wrote itself, not one it was given: its date is of this computer's clock. */
    isOwn: (name) => versions.get(name)?.loaded === false,
    /** After an ink save: `source` is the board's page now. `identity` null: the file holds more than that. */
    saved(name, target, identity, source) {
      // A board that did not say where its page comes from gets no name either: nobody would give it back.
      if (typeof name !== 'string') return undefined
      // A page that was loaded can be the start of two boards (the note left and opened again while a save was on its way): the name
      // stays with that page, or the other board would seem to have what this one drew and write it away.
      const version = versions.get(name)
      // Once written into another file, that file can be brought again as it was (a sync): it stays another one.
      const apart = name !== '' && (version?.target !== target || version.apart === true)
      return keep(version?.target === target && !version.loaded ? name : randomUUID(), { target, identity, source, loaded: false, ...(apart ? { apart } : {}) })
    },
    /** The app renamed or moved a file, or the folder it is in: the pages on the boards are versions of it under its new name. */
    moved(from, to) {
      for (const version of [...versions.values(), ...gone.values()]) {
        if (version.target === from) version.target = to
        else if (version.target.startsWith(`${from}${path.sep}`)) version.target = `${to}${version.target.slice(from.length)}`
      }
    },
    /** A page of a file in this folder is known. */
    knowsIn: (folder) => [...versions.values(), ...gone.values()].some((version) => version.target.startsWith(`${folder}${path.sep}`)),
    /** The app wrote the file anew and kept its ink (text, statistics): whoever knew the old one knows the new one. */
    sameInk(target, before, after) {
      if (!before || !after) return
      for (const version of [...versions.values(), ...gone.values()]) if (version.target === target && version.identity && sameFileIdentity(version.identity, before)) version.identity = after
    },
  }
}

module.exports = { createInkVersions }

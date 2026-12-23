'use strict'

const { randomUUID } = require('node:crypto')
const { sameFileIdentity } = require('./note-save-guard.cjs')

/**
 * The versions of `.famd` files that the window's boards come from. A board gets the name of the version it loaded and gives it
 * back with every save; the version then moves on with what that board saved. So a save can tell a stroke that was deleted on the
 * board from one the board never had. In memory only: a name that is not known (any more) means a save as if there was none.
 */
function createInkVersions({ maxCount = 24, maxChars = 48 * 1024 * 1024 } = {}) {
  const versions = new Map()
  const keep = (name, version) => {
    versions.delete(name)
    versions.set(name, version)
    let chars = 0
    for (const item of versions.values()) chars += item.source.length
    for (const [oldest, item] of versions) {
      if (oldest === name || (versions.size <= maxCount && chars <= maxChars)) break
      versions.delete(oldest)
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
    /** `''`: the board started without a page. Undefined for a name that is not known. */
    get(name, target) {
      if (name === '') return { source: '', identity: null }
      const version = typeof name === 'string' ? versions.get(name) : undefined
      return version?.target === target ? { source: version.source, identity: version.identity } : undefined
    },
    /** After an ink save: `source` is the board's page now. `identity` null: the file holds more than that. */
    saved(name, target, identity, source) {
      // A board that did not say where its page comes from gets no name either: nobody would give it back.
      if (typeof name !== 'string') return undefined
      // A page that was loaded can be the start of two boards (the note left and opened again while a save was on its way): the name
      // stays with that page, or the other board would seem to have what this one drew and write it away.
      const version = versions.get(name)
      return keep(version?.target === target && !version.loaded ? name : randomUUID(), { target, identity, source, loaded: false })
    },
    /** The app wrote the file anew and kept its ink (text, statistics): whoever knew the old one knows the new one. */
    sameInk(target, before, after) {
      if (!before || !after) return
      for (const version of versions.values()) if (version.target === target && version.identity && sameFileIdentity(version.identity, before)) version.identity = after
    },
  }
}

module.exports = { createInkVersions }

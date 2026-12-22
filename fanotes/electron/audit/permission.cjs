'use strict'

// What a tool asks before, during and after every call: may it answer? It only looks, and it asks the disk each time, so
// a stop in the app holds for a tool that has been running for an hour.

const path = require('node:path')
const { endOf, isOpen, profileInside, readSession } = require('./session.cjs')
const { isObject, readJson, rootOf, statOf } = require('./readonly.cjs')

/** The code for the agent (core.cjs ERRORS); every other end is simply "off". */
const CODES = { 'stopped-by-owner': 'stopped-by-owner', expired: 'expired', updated: 'other-version' }

/** The version of this copy of the program. */
const ownVersion = () => { try { return String(require('../../package.json').version) } catch { return '' } }

/**
 * The vault of the settings and every linked folder, as the files of the profile say. A file that is being replaced just
 * now answers with what it said before; null when nothing is known. Folders of other vaults count too: one folder too
 * many here only means that the access cannot be switched on.
 */
function createPlaces(userData) {
  const known = {}
  const read = (name, max) => {
    const place = rootOf(userData).at(name)
    const info = statOf(place)
    const stamp = info && `${info.ino}|${info.size}|${info.mtimeMs}`
    if (!known[name] || known[name].stamp !== stamp) {
      const { value, missing, error } = readJson(place, max)
      if (error && known[name]) return known[name].value
      if (error) return undefined
      known[name] = { stamp, value: missing ? null : value }
    }
    return known[name].value
  }
  return () => {
    const config = read('config.json', 2 * 1024 * 1024)
    if (!isObject(config) || typeof config.vaultPath !== 'string' || !path.isAbsolute(config.vaultPath)) return null
    const links = read('folder-locations.json', 512 * 1024)
    const folders = isObject(links?.vaults) ? Object.values(links.vaults).filter(isObject).flatMap((map) => Object.values(map).flat()) : []
    return { vaultPath: path.resolve(config.vaultPath), folders: folders.filter((folder) => typeof folder === 'string' && path.isAbsolute(folder)) }
  }
}

/** `{ ok: true, session }`, or `{ code }`. */
function createPermission({ userData, version = ownVersion(), now = Date.now }) {
  const placesOf = createPlaces(userData)
  let checked = { key: '', inVault: true }
  return async () => {
    const found = readSession(userData)
    if (!found) return { code: 'audit-off' }
    const { session } = found
    if (!session.on) return { code: CODES[session.reason] ?? 'audit-off' }
    // Put there without the app, or put back after its end.
    if (!isOpen(userData, found.raw)) return { code: 'audit-off' }
    const places = placesOf()
    if (!places) return { code: 'audit-off' }
    // Looked up again only when something changed: the vault may be on a slow network.
    const key = JSON.stringify([session.id, places])
    if (checked.key !== key) checked = { key, inVault: profileInside(userData, [places.vaultPath, ...places.folders]) }
    const end = endOf(session, { now: now(), version, vaultPath: places.vaultPath, inVault: checked.inVault })
    return end ? { code: CODES[end] ?? 'audit-off' } : { ok: true, session }
  }
}

module.exports = { createPermission, createPlaces, ownVersion }

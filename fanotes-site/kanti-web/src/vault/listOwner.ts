// The lists of the app's first connection stay where they always were, in `.fanotes/schulnetz/`, but they belong to one
// school. A small synced file names it (`list-owner/<school>.json`). Another school there keeps its lists in
// `schools/<school>/`. A school whose address changed is the same one once the user said so in the app
// (`school-alias/<new>.json`). The Android app has the same rules (android/companion FirstSlotLists.kt): change both
// together. It also merges what waits in the owner's folder under `schools/` into the originals; this page only reads.
import { VaultError } from './client'
import type { VaultBackend } from './backend'
import { bytesOf, COLORS_PATH, GRADE_BOOK_PATH, HIDDEN_PATH, HYPOTHETICAL_PATH, PLANNED_PATH, SCHOOL_VAULT_DIR, slotVaultPath, textOf } from './files'

export const LIST_OWNER_DIR = `${SCHOOL_VAULT_DIR}list-owner/`
export const LIST_ALIAS_DIR = `${SCHOOL_VAULT_DIR}school-alias/`
export const SCHOOL_LISTS_DIR = `${SCHOOL_VAULT_DIR}schools/`
export const LIST_PATHS = [HYPOTHETICAL_PATH, GRADE_BOOK_PATH, COLORS_PATH, HIDDEN_PATH, PLANNED_PATH]

/** One name for every way of writing a school's address, usable as a file name. */
export const schoolFolder = (address: string): string => address.trim().toLowerCase()
  .replace(/^https?:\/\//u, '').replace(/^www\./u, '')
  .replace(/\/{2,}/gu, '/').replace(/\/index\.php(?=\/|$)/u, '').replace(/\/+$/u, '')
  // Cut first, then trimmed: the name of a name is the same name.
  .replace(/[^a-z0-9.-]+/gu, '_').slice(0, 80).replace(/^[._]+|[._]+$/gu, '')

const SCHOOL_NAME = /^[a-z0-9-][a-z0-9._-]{0,79}$/u

/** The `<school>.json` files in `dir` with their text. Conflict copies are none. */
const schoolFiles = async (backend: VaultBackend, dir: string, paths: string[]): Promise<Array<[string, string | null]>> => {
  const files: Array<[string, string | null]> = []
  for (const path of paths) {
    if (!path.startsWith(dir) || !path.endsWith('.json')) continue
    const school = path.slice(dir.length, -'.json'.length)
    if (SCHOOL_NAME.test(school)) files.push([school, textOf((await backend.read(path)).bytes)])
  }
  return files
}

const allPaths = async (backend: VaultBackend) => (await backend.list()).map((entry) => entry.path)

/** The one name of a school that was given several: follows the aliases; in a circle the lowest name counts. */
export const canonicalSchool = async (backend: VaultBackend, school: string, paths?: string[]): Promise<string> => {
  const aliases = new Map<string, string>()
  for (const [name, text] of await schoolFiles(backend, LIST_ALIAS_DIR, paths ?? await allPaths(backend))) {
    try {
      const same = (JSON.parse(text ?? '') as { same?: unknown }).same
      if (typeof same === 'string' && SCHOOL_NAME.test(same)) aliases.set(name, same)
    } catch { /* A damaged alias names nothing. */ }
  }
  const seen = [school]
  for (;;) {
    const next = aliases.get(seen[seen.length - 1]!)
    if (next === undefined) return seen[seen.length - 1]!
    const before = seen.indexOf(next)
    if (before >= 0) return seen.slice(before).sort()[0]!
    seen.push(next)
  }
}

const sinceOf = (text: string | null): number => {
  try {
    const since = Number((JSON.parse(text ?? '') as { since?: unknown }).since)
    return since > 0 ? since : Number.MAX_SAFE_INTEGER
  } catch { return Number.MAX_SAFE_INTEGER }
}

/** The school the vault says the lists belong to, or null without a record. A damaged record still names its school. */
export const recordedListSchool = async (backend: VaultBackend, paths?: string[]): Promise<string | null> => {
  const known = paths ?? await allPaths(backend)
  const claims = (await schoolFiles(backend, LIST_OWNER_DIR, known)).map(([school, text]) => ({ school, since: sinceOf(text) }))
  claims.sort((a, b) => a.since - b.since || (a.school < b.school ? -1 : a.school > b.school ? 1 : 0))
  return claims[0] ? canonicalSchool(backend, claims[0].school, known) : null
}

/** Where the list at [path] lies for the connection in [slot] whose school is [school] (see [canonicalSchool]). */
export const listPath = (slot: string, school: string, path: string, owner: string | null): string =>
  slot || !school || !owner || owner === school || !LIST_PATHS.includes(path)
    ? slotVaultPath(slot, path)
    : `${SCHOOL_LISTS_DIR}${school}/${path.slice(SCHOOL_VAULT_DIR.length)}`

/**
 * Records [school] as the lists' school, only while there are no lists and no record: lists that are already there may
 * be another school's, and only the app knows which. Call after the vault has synced.
 */
export const claimListSchool = async (backend: VaultBackend, school: string): Promise<void> => {
  if (!school) return
  const paths = await allPaths(backend)
  if (paths.some((path) => LIST_PATHS.includes(path)) || await recordedListSchool(backend, paths) !== null) return
  try {
    await backend.create(`${LIST_OWNER_DIR}${school}.json`, bytesOf(`{"version":1,"since":${Date.now()}}`))
  } catch (failure) {
    // Another device made the same record in the meantime.
    if (!(failure instanceof VaultError && failure.code === 'conflict')) throw failure
  }
}

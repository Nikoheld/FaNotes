// The lists of the app's first connection stay where they always were, in `.fanotes/schulnetz/`, but they belong to one
// school. A small synced file names it (`list-owner/<school>.json`). Another school there keeps its lists in
// `schools/<school>/`. The Android app has the same rule (android/companion FirstSlotLists.kt): change both together.
import { VaultError } from './client'
import type { VaultBackend } from './backend'
import { bytesOf, COLORS_PATH, GRADE_BOOK_PATH, HIDDEN_PATH, HYPOTHETICAL_PATH, PLANNED_PATH, SCHOOL_VAULT_DIR, slotVaultPath, textOf } from './files'

export const LIST_OWNER_DIR = `${SCHOOL_VAULT_DIR}list-owner/`
export const SCHOOL_LISTS_DIR = `${SCHOOL_VAULT_DIR}schools/`
export const LIST_PATHS = [HYPOTHETICAL_PATH, GRADE_BOOK_PATH, COLORS_PATH, HIDDEN_PATH, PLANNED_PATH]

/** One name for every way of writing a school's address, usable as a file name. */
export const schoolFolder = (address: string): string => address.trim().toLowerCase()
  .replace(/^https?:\/\//u, '').replace(/^www\./u, '')
  .replace(/\/{2,}/gu, '/').replace(/\/index\.php(?=\/|$)/u, '').replace(/\/+$/u, '')
  .replace(/[^a-z0-9.-]+/gu, '_').replace(/^[._]+|[._]+$/gu, '').slice(0, 80)

const sinceOf = (text: string | null): number => {
  try {
    const since = Number((JSON.parse(text ?? '') as { since?: unknown }).since)
    return since > 0 ? since : Number.MAX_SAFE_INTEGER
  } catch { return Number.MAX_SAFE_INTEGER }
}

/** The school the vault says the lists belong to, or null without a record. A damaged record still names its school. */
export const recordedListSchool = async (backend: VaultBackend, paths?: string[]): Promise<string | null> => {
  const claims: Array<{ school: string; since: number }> = []
  for (const path of paths ?? (await backend.list()).map((entry) => entry.path)) {
    if (!path.startsWith(LIST_OWNER_DIR) || !path.endsWith('.json')) continue
    const school = path.slice(LIST_OWNER_DIR.length, -'.json'.length)
    if (school && school === schoolFolder(school)) claims.push({ school, since: sinceOf(textOf((await backend.read(path)).bytes)) })
  }
  claims.sort((a, b) => a.since - b.since || (a.school < b.school ? -1 : a.school > b.school ? 1 : 0))
  return claims[0]?.school ?? null
}

/** Where the list at [path] lies for the connection in [slot] whose school is [school] (see [schoolFolder]). */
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
  const paths = (await backend.list()).map((entry) => entry.path)
  if (paths.some((path) => LIST_PATHS.includes(path)) || await recordedListSchool(backend, paths) !== null) return
  try {
    await backend.create(`${LIST_OWNER_DIR}${school}.json`, bytesOf(`{"version":1,"since":${Date.now()}}`))
  } catch (failure) {
    // Another device made the same record in the meantime.
    if (!(failure instanceof VaultError && failure.code === 'conflict')) throw failure
  }
}

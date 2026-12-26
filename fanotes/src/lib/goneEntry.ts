// When a call on an entry failed, a delete for the server is recorded only if the entry is certainly gone (the main
// process answers: a drive that is away is not "gone") and the vault is still the one the question was asked for.

export async function certainlyGone(path: string, entryMissing: (path: string) => Promise<boolean>, sameVault: () => boolean): Promise<boolean> {
  const missing = await entryMissing(path).catch(() => false)
  // The vault may have changed while main answered: a delete is never recorded for another vault.
  return missing && sameVault()
}

/** Clean-up of a half made copy: trashes it. True when its delete is to be recorded. */
export async function trashLeftover(
  path: string,
  api: { trashEntry: (path: string) => Promise<unknown>; entryMissing: (path: string) => Promise<boolean> },
  sameVault: () => boolean,
): Promise<boolean> {
  const trashed = await api.trashEntry(path).then(() => true, () => false)
  return trashed ? sameVault() : certainlyGone(path, api.entryMissing, sameVault)
}

/** The files main took along with the entry it just renamed, moved or trashed. Null: not known (the web app). */
export const filesGoneWith = async (path: string): Promise<string[] | null> => await window.fanotes.filesGoneWith?.(path).catch(() => null) ?? null

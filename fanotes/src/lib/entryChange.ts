import { lookBudget, lookIntoFolders, type FolderMemory, type FoldersThere } from './sync/shareSource'

type Entries = readonly { file: string; inside?: readonly string[] }[]

/**
 * One rename, move or deletion in the app, or several in one go. It belongs to the vault that was open when it began: once another one
 * is open nothing more of it may be called, as that can be a copy with the same names.
 *
 * Right before each file call it also looks at what will change in shared folders (`lookIntoFolders`). Several in one go read their files
 * at once, wait for looks no longer than a single one, and each then only asks whether its own files are still the same.
 */
export const beginEntryChange = (host: { session: () => number; vaultId: () => Promise<string | undefined>; folders: (vaultId: string) => FolderMemory[] }) => {
  const session = host.session()
  const vault = host.vaultId()
  const budget = lookBudget()
  let reading: Promise<unknown> = Promise.resolve()
  const here = () => host.session() === session
  const look = async (entries: Entries): Promise<FoldersThere> => {
    const vaultId = await vault
    return vaultId && here() ? lookIntoFolders(host.folders(vaultId), entries, vaultId, budget) : new Map()
  }
  return {
    session,
    here,
    /** The files of all of them, read at once. */
    ahead: (entries: Entries) => { reading = look(entries) },
    /** Null: another vault is open now. Otherwise the file call follows at once, with this vault. */
    before: async (file: string, inside: readonly string[]): Promise<{ vaultId: string | undefined; there: FoldersThere } | null> => {
      await reading
      const there = await look([{ file, inside }])
      const vaultId = await vault
      return here() ? { vaultId, there } : null
    },
    /** Asked anew: the desktop may have opened another vault that the window does not show yet. */
    sameVault: async () => (await host.vaultId()) === await vault && here(),
  }
}
export type EntryChange = ReturnType<typeof beginEntryChange>

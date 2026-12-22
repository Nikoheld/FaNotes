// Renames and deletions made in the app before it holds the whole share list. The desktop stores the list like the API keys
// and hands it out after the start; with a locked keyring that can take until a later start. A link that never heard of them
// could take another note of the old name for its own, so they wait here, on this device, and are applied to the list as soon
// as it is there. Only paths are kept, no links and no keys.
import { loseShareSources, moveShareSources, type ShareDirectory } from './share'

type ShareMove = {
  id: string
  /** Shares made later were made from the note as it is now. */
  at: string
  /** The shares the window did hold: the change was applied to them at once. */
  done: string[]
  vaultId: string
  path: string
  /** The entry on disk. */
  file: string
  /** Its new path; without one it went to the trash. */
  to?: string
}

const KEY = 'fanotes.pendingShareMoves'
const isText = (value: unknown): value is string => typeof value === 'string'

const read = (): ShareMove[] => {
  try {
    const parsed = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown
    if (!Array.isArray(parsed)) return []
    return (parsed as Partial<ShareMove>[]).filter((move): move is ShareMove => (
      Boolean(move) && isText(move.id) && isText(move.at) && isText(move.vaultId) && isText(move.path) && isText(move.file)
      && (move.to === undefined || isText(move.to)) && Array.isArray(move.done)
    ))
  } catch {
    return []
  }
}
const write = (moves: readonly ShareMove[]) => {
  try {
    if (moves.length) localStorage.setItem(KEY, JSON.stringify(moves))
    else localStorage.removeItem(KEY)
  } catch { /* no storage: the change is only known to this window */ }
}

// What this window queued, also where the storage does not take it.
let queued: ShareMove[] | null = null
// Applied in this window: they stay stored until the list is saved, but count only once.
const applied = new Set<string>()
const all = () => (queued ??= read())

/** Remembers a rename (`to`) or deletion for the shares that are not loaded yet. `held`: those the window has. */
export const queueShareMove = (held: ShareDirectory, change: { path: string; file: string; to?: string; vaultId: string }): string => {
  const id = crypto.randomUUID()
  queued = [...all(), { ...change, id, at: new Date().toISOString(), done: held.shares.map((share) => share.id) }]
  write(queued)
  return id
}

/** Takes a deletion back that was undone. False: it was applied already (`restoreShareSources` with what it lost). */
export const unqueueShareMove = (id: string): boolean => {
  if (applied.has(id) || !all().some((move) => move.id === id)) return false
  forgetShareMoves([id])
  return true
}

/** The loaded list after what waited for it. `ids`: for forgetShareMoves once the list is saved; `lost`: per deletion, its shares. */
export const applyShareMoves = (directory: ShareDirectory): { directory: ShareDirectory; ids: string[]; lost: Map<string, string[]> } => {
  const lost = new Map<string, string[]>()
  let current = directory
  const moves = all().filter((move) => !applied.has(move.id))
  for (const move of moves) {
    applied.add(move.id)
    const isOpen = (share: ShareDirectory['shares'][number]) => !move.done.includes(share.id) && !(share.createdAt > move.at)
    const open: ShareDirectory = { shares: current.shares.filter(isOpen) }
    let next = open
    if (move.to !== undefined) next = moveShareSources(open, { from: move.path, file: move.file, to: move.to, vaultId: move.vaultId })
    else {
      const gone = loseShareSources(open, move)
      next = gone.directory
      lost.set(move.id, gone.ids)
    }
    if (next === open) continue
    const changed = new Map(next.shares.map((share) => [share.id, share]))
    current = { shares: current.shares.map((share) => changed.get(share.id) ?? share) }
  }
  return { directory: current, ids: moves.map((move) => move.id), lost }
}

export const forgetShareMoves = (ids: readonly string[]) => {
  queued = all().filter((move) => !ids.includes(move.id))
  write(queued)
}

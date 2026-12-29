// Like toolbar profiles, a normal vault JSON document. Each logical path is a separate
// key for the existing three-way metadata merge. No change to the sync protocol.
// The document and `paths` hold original names. Callers pass names as the tree shows them; on
// Windows those can be the local spelling, which must not travel to the other devices.
import { useEffect, useMemo, useState } from 'react'
import type { SyncHostApi, VaultEntry } from '../types'
import { originalPath } from '../../electron/windowsNames.mjs'
import { sha256Hex } from './sync/crypto'
import { syncEngine } from './sync/engine'

const file = '.fanotes/tree-pins.json'
const empty = new Set<string>()
type Edit = (paths: Set<string>) => void
const inside = (path: string, root: string) => path === root || path.startsWith(root + '/')

async function read(host: SyncHostApi, id: string) {
  if (host.stat && !await host.stat(file, id)) return null
  try { return await host.read(file, id) } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return null
    throw error
  }
}

export function useFolderPins(vault: string | undefined, toast: (message: string, kind: 'error') => void) {
  const [paths, setPaths] = useState<ReadonlySet<string>>(empty)
  const store = useMemo(() => {
    const host = window.fanotes?.sync
    let active = false
    let id: string | undefined
    let queue = Promise.resolve()
    let current: ReadonlySet<string> = empty
    // Always edit the latest snapshot. A concurrent sync or another window can win
    // between read and write. Reapply this one change to the newer version once.
    const update = (edit?: Edit) => {
      if (!host || !active) return
      queue = queue.then(async () => {
        const expected = id ??= await host.vaultId()
        for (let attempt = 0; active; attempt++) {
          const bytes = await read(host, expected)
          const data: unknown = bytes ? JSON.parse(new TextDecoder().decode(bytes)) : {}
          if (!data || typeof data !== 'object' || Array.isArray(data) || Object.values(data).some((value) => value !== true)) throw new Error('Invalid tree pins')
          const before = Object.keys(data)
          const next = new Set(before)
          edit?.(next)
          if (edit && (before.length !== next.size || before.some((path) => !next.has(path)))) {
            const snapshot = Object.fromEntries([...next].sort().map((path) => [path, true]))
            const sha256 = bytes ? await sha256Hex(bytes) : null
            if (!active) return
            try {
              await host.write(file, new TextEncoder().encode(JSON.stringify(snapshot)), Date.now(), expected, { sha256 })
            } catch (error) {
              if (!attempt && String(error).includes('SYNC_STALE')) continue
              throw error
            }
            syncEngine.notifyLocalChange()
          }
          if (active && (current.size !== next.size || [...next].some((path) => !current.has(path)))) {
            current = next
            setPaths(next)
          }
          return
        }
      }).catch(() => {
        if (active && edit) toast('Anheften im Ordner fehlgeschlagen.', 'error')
      })
    }
    const set = (items: string[], pinned: boolean) => update((pins) => {
      for (const item of items) {
        const path = originalPath(item)
        if (pinned) pins.add(path)
        else pins.delete(path)
      }
    })
    const move = (source: string, target: string | null) => update((pins) => {
      const from = originalPath(source)
      const to = target === null ? null : originalPath(target)
      for (const path of [...pins]) if (inside(path, from)) {
        pins.delete(path)
        if (to !== null) pins.add(to + path.slice(from.length))
      }
    })
    const retarget = (names: Map<string, string>) => {
      if (!names.size) return
      update((pins) => {
        for (const [from, to] of names) if (pins.delete(from)) pins.add(to)
      })
    }
    return {
      start() {
        active = Boolean(vault && host)
        current = empty
        setPaths(empty)
        const reload = () => update()
        reload()
        window.addEventListener('focus', reload)
        return () => { active = false; window.removeEventListener('focus', reload) }
      },
      set, move,
      under: (root: string) => [...current].filter((path) => inside(path, originalPath(root))),
      changed(written: string[], removed: string[]) {
        if (written.includes(file) || removed.includes(file)) update()
      },
      // A partial listing, including one after a sync, never proves a deletion. Only
      // check named removals. Open tabs may still identify an outside rename.
      async removed(removed: string[], listed: Set<string>, opened: Set<string>) {
        if (!removed.length || !current.size) return
        const roots = new Map(removed.map((path) => [originalPath(path), path]))
        const present = new Set([...listed].map(originalPath))
        const open = new Set([...opened].map(originalPath))
        const candidates = new Set<string>()
        for (const path of current) {
          if (present.has(path) || open.has(path)) continue
          const parts = path.split('/')
          for (let depth = 1; depth <= parts.length; depth++) {
            const root = parts.slice(0, depth).join('/')
            if (roots.has(root) && !present.has(root)) { candidates.add(root); break }
          }
        }
        for (const root of candidates) {
          if (!active) return
          if (!await window.fanotes.entryMissing(roots.get(root)!).catch(() => false)) continue
          update((pins) => {
            for (const path of pins) if (inside(path, root) && !present.has(path) && !open.has(path)) pins.delete(path)
          })
        }
      },
      renamed(moved: ReadonlyMap<string, string>) {
        const renames = new Map([...moved].map(([from, to]) => [originalPath(from), originalPath(to)]))
        const names = new Map<string, string>()
        for (const path of current) {
          const archive = path.replace(/\.(md|markdown|famd|pdf|story)$/iu, '.fanote')
          const next = renames.get(archive)
          const target = renames.get(path) ?? (next?.endsWith('.fanote') ? next.slice(0, -7) + path.slice(path.lastIndexOf('.')) : null)
          if (target) names.set(path, target)
        }
        retarget(names)
      },
      aliases(tree: VaultEntry[]) {
        if (!current.size) return
        const names = new Map<string, string>()
        const present = new Set<string>()
        const visit = (entries: VaultEntry[]) => {
          for (const entry of entries) {
            const name = originalPath(entry.relativePath)
            if (current.has(name)) present.add(name)
            for (const old of entry.formerPaths ?? []) if (current.has(old)) names.set(old, name)
            if (entry.children) visit(entry.children)
          }
        }
        visit(tree)
        for (const path of present) names.delete(path)
        retarget(names)
      },
    }
  }, [vault, toast])
  useEffect(() => store.start(), [store])
  return { paths, store }
}

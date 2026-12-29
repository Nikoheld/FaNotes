// Test-only page: renders the real FileTree with synthetic vaults and exposes controls to
// check-file-tree-browser.mjs (vault switch, entry updates, Profiler timings).
import { Profiler, StrictMode, useState } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import '../../src/styles.css'
import { FileTree } from '../../src/components/FileTree'
import type { VaultEntry } from '../../src/types'

type Api = {
  setEntries: (entries: VaultEntry[]) => void
  setKey: (key: string) => void
  setFilter: (query: string) => void
  makeVault: (folders: number, notesPerFolder: number) => VaultEntry[]
  commits: { count: number; duration: number }
}
const w = window as unknown as { fanotes?: Record<string, unknown>; __tree: Api }
w.fanotes = { platform: 'web' }

const makeVault = (folders: number, notesPerFolder: number): VaultEntry[] => Array.from({ length: folders }, (_, f) => ({
  name: `Ordner ${f}`,
  relativePath: `Ordner ${f}`,
  kind: 'folder' as const,
  children: Array.from({ length: notesPerFolder }, (_, n) => ({
    name: `Notiz ${f}-${n}.md`,
    relativePath: `Ordner ${f}/Notiz ${f}-${n}.md`,
    kind: 'file' as const,
    extension: 'md',
    modifiedAt: new Date(1_790_000_000_000 + (f * 1000 + n) * 60_000).toISOString(),
  })),
}))

const filterEntries = (entries: VaultEntry[], query: string): VaultEntry[] => {
  if (!query) return entries
  const needle = query.toLowerCase()
  return entries.flatMap((entry) => {
    if (entry.kind === 'file') return entry.name.toLowerCase().includes(needle) ? [entry] : []
    const children = filterEntries(entry.children ?? [], query)
    return children.length ? [{ ...entry, children }] : []
  })
}

const stats = { count: 0, duration: 0 }
function Host() {
  const [entries, setEntries] = useState<VaultEntry[]>(() => makeVault(3, 3))
  const [key, setKey] = useState('tree-a')
  const [query, setFilter] = useState('')
  const [pins, setPins] = useState(new Set<string>())
  w.__tree = {
    setEntries: (next) => flushSync(() => setEntries(next)),
    setKey: (next) => flushSync(() => setKey(next)),
    setFilter: (next) => flushSync(() => setFilter(next)),
    makeVault,
    commits: stats,
  }
  const noop = () => undefined
  const open = (path: string) => { ((window as unknown as { __opened?: string[] }).__opened ??= []).push(path) }
  return (
    <Profiler id="tree" onRender={(_id, _phase, actual) => { stats.count += 1; stats.duration += actual }}>
      <div style={{ height: 700, overflow: 'auto' }} className="file-tree-wrap">
        <FileTree
          entries={filterEntries(entries, query)}
          expansionStorageKey={key}
          multiSelect
          folderPins={pins}
          onSetFolderPins={(paths, pinned) => setPins((current) => {
            const next = new Set(current)
            for (const path of paths) {
              if (pinned) next.add(path)
              else next.delete(path)
            }
            return next
          })}
          onOpen={open}
          onCreateNote={noop}
          onCreateFolder={noop}
          onRename={async (path, name) => path.replace(/[^/]*$/u, name)}
          onMove={noop}
          onTrash={noop}
        />
      </div>
    </Profiler>
  )
}
createRoot(document.getElementById('root')!).render(<StrictMode><Host /></StrictMode>)

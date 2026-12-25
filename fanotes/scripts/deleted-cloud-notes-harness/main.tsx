// Test-only page: the real list of deleted notes with the real SyncEngine methods and SyncApi against a server in this page.
// Used by check-deleted-cloud-notes-browser.mjs.
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/styles.css'
import '../../src/components/syncSettings.css'
import { DeletedCloudNotes } from '../../src/components/DeletedCloudNotes'
import { SYNC_API_PATH, SyncApi } from '../../src/lib/sync/api'
import { deriveShareKeys, encryptMeta, newShareKey } from '../../src/lib/sync/crypto'
import { SyncEngine } from '../../src/lib/sync/engine'

type Row = { id: string; revision: number; deletedAt: string; meta: string | null; bytes: number }
const w = window as unknown as { __open: (mode: 'old' | 'offline' | 'new') => void; __server: { mode: 'old' | 'offline' | 'new'; rows: Row[]; back: string[]; requests: string[]; refreshed: number } }

const start = async () => {
  const keys = await deriveShareKeys(newShareKey())
  const row = async (id: string, path: string | null, bytes: number): Promise<Row> => ({
    id, revision: 7, deletedAt: '2026-11-02T10:00:00.000Z', bytes, meta: path === null ? null : path === '' ? 'AAAA' : await encryptMeta(keys, id, { path, mtimeMs: 1, size: 1, sha256: '' }),
  })
  w.__server = {
    mode: 'old', back: [], requests: [], refreshed: 0,
    rows: [await row('a1', 'Bio/Zelle.fanote', 2048), await row('b2', 'Physik/Alt.md', 5 * 1024 * 1024), await row('c3', '', 1024), await row('d4', 'Mathe/Zurück.md', 3072)],
  }
  const answer = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  const api = new SyncApi('https://example.invalid', async (input, init) => {
    const server = w.__server
    const method = init?.method ?? 'GET'
    const route = new URL(String(input)).pathname.slice(SYNC_API_PATH.length)
    const headers = new Headers(init?.headers)
    server.requests.push(`${method} ${route} ${headers.get('If-Match') ?? ''} ${headers.get('X-FaNotes-Delete') ?? ''}`.trim())
    if (server.mode === 'offline') throw new TypeError('Failed to fetch')
    if (server.mode === 'old') return answer(404, { error: 'Not found' })
    if (method === 'GET' && route === '/deleted') return answer(200, { deleted: server.rows, bytes: server.rows.reduce((sum, item) => sum + item.bytes, 0) })
    const id = /^\/files\/(\w+)\/revisions$/u.exec(route)?.[1]
    const found = server.rows.find((item) => item.id === id)
    if (method !== 'DELETE' || !found) return answer(404, { error: 'Not found' })
    if (server.back.includes(found.id)) { server.rows = server.rows.filter((item) => item !== found); return answer(409, { error: 'changed' }) }
    server.rows = server.rows.filter((item) => item !== found)
    return answer(200, { freedBytes: found.bytes })
  })
  // Only what the two methods use: signed in, the keys, the requests.
  const engine = Object.assign(Object.create(SyncEngine.prototype), {
    session: { accountId: 'account', token: 'test' }, keys, api, refreshAccount: async () => { w.__server.refreshed += 1; return null },
  }) as SyncEngine
  const root = createRoot(document.getElementById('root')!)
  /** The page is opened (again), with this server. */
  let opened = 0
  w.__open = (mode) => { w.__server.mode = mode; opened += 1; root.render(<StrictMode><div className="sync-settings"><DeletedCloudNotes key={opened} engine={engine} disabled={false} formatBytes={(bytes) => `${bytes} B`} formatWhen={(iso) => iso.slice(0, 10)} /></div></StrictMode>) }
  w.__open('old')
}
void start()

// Test-only page: the real ShareSettingsPage with a fake share port that counts requests, parent re-rendered on demand.
// Used by check-share-settings-browser.mjs.
import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/styles.css'
import { ShareSettingsPage } from '../../src/components/ShareSettingsPage'
import { parseShareDirectory, serializeShareDirectory, type SharePort, type ShareRenewal, type ShareRenewalAnswer } from '../../src/lib/sync/share'

const w = window as unknown as { fanotes?: Record<string, unknown>; __requests: number; __directory: string; __renewal: { found: number | null; path?: string; title?: string; answer: ShareRenewalAnswer; accepted: string[] } }
const OPEN = 'a'.repeat(32)
w.fanotes = { platform: 'web', famdOwner: async () => ({ outcome: 'unclear', withFamd: false }), sync: { vaultId: async () => OPEN } }
w.__requests = 0
const port: SharePort = {
  exchange: async () => { w.__requests += 1; return { status: 404, headers: {}, body: '' } as never },
}
const record = { id: 'abc123abc123abc1', link: 'https://example.invalid/s/abc', title: 'Gemeinsame Notiz', rootPath: 'a.md', mode: 'edit', kind: 'note', createdAt: '2026-12-01T10:00:00.000Z', stopped: false, editors: [], vaultId: OPEN }
/** Live links: up to date, of a note that is gone, of a vault that is not open, and a copy from there (never updated anyway). */
const live = (id: string, title: string, more: object) => ({ ...record, id, title, mode: 'live', editors: undefined, link: `https://example.invalid/s/${id}`, ...more })
const links = [
  live('live000000000001', 'Aktuell', {}), live('live000000000002', 'Verschwunden', { paused: 'missing' }),
  live('live000000000003', 'Anderswo', { vaultId: 'b'.repeat(32) }), live('live000000000004', 'Alte Kopie', { vaultId: 'b'.repeat(32), mode: 'copy' }),
  // Links that stand still because of a doubt: only the live ones of the open vault can be taken up again.
  live('live000000000005', 'Ordner', { paused: 'other', kind: 'folder', rootPath: 'Schule/Bio' }), live('live000000000006', 'Einzeln', { paused: 'other' }),
  live('live000000000007', 'Fremd', { paused: 'other', vaultId: 'b'.repeat(32) }), live('live000000000008', 'Beendet', { paused: 'other', stopped: true }),
  live('live000000000009', 'Zusammen', { paused: 'other', mode: 'edit', editors: [] }), live('live000000000010', 'Kaputt', { paused: 'unreadable' }),
]
/** What lies at the place now (`found` notes, null: nothing), and what comes of the yes. */
w.__renewal = { found: 3, answer: 'ok', accepted: [] }
const pathOf = (id: string) => links.find((link) => link.id === id)?.rootPath ?? ''
function Host() {
  const [stored, setStored] = useState(serializeShareDirectory({ shares: [record, ...links] } as never))
  const [selected, setSelected] = useState('')
  const [tick, setTick] = useState(0)
  w.__directory = stored
  const renewal = {
    look: async (id: string): Promise<ShareRenewal | null> => (w.__renewal.found === null ? null : { id, root: pathOf(id), path: w.__renewal.path ?? pathOf(id), title: w.__renewal.title ?? '', notes: w.__renewal.found, source: { file: true }, seen: String(w.__renewal.found) }),
    accept: async (offer: ShareRenewal) => {
      if (w.__renewal.answer === 'ok') {
        w.__renewal.accepted.push(offer.id)
        const directory = parseShareDirectory(stored)
        setStored(serializeShareDirectory({ shares: directory.shares.map((share) => (share.id === offer.id ? { ...share, paused: undefined } : share)) }))
      }
      return w.__renewal.answer
    },
  }
  return (
    <>
      <button id="rerender" type="button" onClick={() => setTick(tick + 1)}>render {tick}</button>
      <ShareSettingsPage
        mode="copy" onModeChange={() => undefined} directory={parseShareDirectory(stored)} targets={[{ path: 'X.pdf', kind: 'file' }, { path: 'X.md', kind: 'file' }]} selectedPath={selected} onSelectPath={setSelected}
        publishing={false} lastLink="" notice="" onPublish={() => undefined} onDirectory={(next) => setStored(serializeShareDirectory(next))}
        renewal={renewal} port={port} origin="https://example.invalid"
      />
    </>
  )
}
createRoot(document.getElementById('root')!).render(<StrictMode><Host /></StrictMode>)

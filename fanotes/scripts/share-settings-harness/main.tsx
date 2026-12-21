// Test-only page: the real ShareSettingsPage with a fake share port that counts requests, parent re-rendered on demand.
// Used by check-share-settings-browser.mjs.
import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import '../../src/styles.css'
import { ShareSettingsPage } from '../../src/components/ShareSettingsPage'
import { parseShareDirectory, serializeShareDirectory, type SharePort } from '../../src/lib/sync/share'

const w = window as unknown as { fanotes?: Record<string, unknown>; __requests: number; __directory: string }
const OPEN = 'a'.repeat(32)
w.fanotes = { platform: 'web', sync: { vaultId: async () => OPEN } }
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
]
function Host() {
  const [stored, setStored] = useState(serializeShareDirectory({ shares: [record, ...links] } as never))
  const [tick, setTick] = useState(0)
  w.__directory = stored
  return (
    <>
      <button id="rerender" type="button" onClick={() => setTick(tick + 1)}>render {tick}</button>
      <ShareSettingsPage
        mode="copy" onModeChange={() => undefined} directory={parseShareDirectory(stored)} targets={[]} selectedPath="" onSelectPath={() => undefined}
        publishing={false} lastLink="" notice="" onPublish={() => undefined} onDirectory={(next) => setStored(serializeShareDirectory(next))}
        port={port} origin="https://example.invalid"
      />
    </>
  )
}
createRoot(document.getElementById('root')!).render(<StrictMode><Host /></StrictMode>)

// Sharing UX helpers (night QoL round): item labels, what a link allows, running-share reuse, removing stopped
// shares, relative age. Pure functions only. Usage: node scripts/check-qol-night-sharing.mjs
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const ux = await vite.ssrLoadModule('/src/lib/sync/shareUx.ts')
  const record = (over) => ({ id: 'a'.repeat(32), link: 'https://x/share/a', title: 'T', rootPath: 'Mathe/Blatt.md', mode: 'live', kind: 'note', createdAt: '2026-11-29T10:00:00.000Z', stopped: false, vaultId: 'v'.repeat(16), ...over })

  assert.equal(ux.shareItemLabel(record({ kind: 'folder', rootPath: 'Mathe' })), 'Ordner')
  assert.equal(ux.shareItemLabel(record({ rootPath: 'Mathe/Blatt.PDF' })), 'PDF')
  assert.equal(ux.shareItemLabel(record({ rootPath: 'Mathe/Tafel.png' })), 'Bild')
  assert.equal(ux.shareItemLabel(record({ rootPath: 'Mathe/Blatt.md' })), 'Notiz')

  const hints = ['copy', 'live', 'edit'].map((mode) => ux.shareModeHint(mode))
  assert.equal(new Set(hints).size, 3, 'each mode has its own hint')
  assert.match(hints[2], /mitbearbeiten/u)
  assert.match(hints[0], /nichts ändern/u)

  const live = record()
  const dir = { shares: [record({ id: 'b'.repeat(32), mode: 'live', stopped: true }), live, record({ id: 'c'.repeat(32), mode: 'edit' })] }
  assert.equal(ux.findRunningShare(dir, 'Mathe/Blatt.md', 'live', 'v'.repeat(16))?.id, live.id, 'a running live share is found, not the stopped one')
  assert.equal(ux.findRunningShare(dir, 'Mathe/Blatt.md', 'edit', 'v'.repeat(16))?.id, 'c'.repeat(32))
  assert.equal(ux.findRunningShare(dir, 'Mathe/Blatt.md', 'copy', 'v'.repeat(16)), null, 'a copy is a snapshot: always new')
  assert.equal(ux.findRunningShare(dir, 'Mathe/Blatt.md', 'live', 'w'.repeat(16)), null, 'another vault may hold an unrelated note at the path')
  assert.equal(ux.findRunningShare(dir, 'Mathe/Blatt.md', 'live', null), null, 'unknown vault: no reuse')
  assert.equal(ux.findRunningShare(dir, 'Andere.md', 'live', 'v'.repeat(16)), null)

  assert.deepEqual(ux.removeStoppedShare(dir, live.id).shares.map((share) => share.id), dir.shares.map((share) => share.id), 'a running share cannot be removed from the list')
  assert.deepEqual(ux.removeStoppedShare(dir, 'b'.repeat(32)).shares.length, 2)

  const now = Date.parse('2026-11-29T12:00:00.000Z')
  // The language follows the environment (German UI, English fallback): accept either wording.
  assert.match(ux.shareAgeLabel('2026-11-29T11:59:50.000Z', now), /^(gerade eben|just now)$/u)
  assert.match(ux.shareAgeLabel('2026-11-29T11:55:00.000Z', now), /^(vor 5 Min|5 min ago)$/u)
  assert.match(ux.shareAgeLabel('2026-11-29T09:00:00.000Z', now), /^(vor 3 Std|3 h ago)$/u)
  assert.match(ux.shareAgeLabel('2026-11-28T11:00:00.000Z', now), /^(gestern|yesterday)$/u)
  assert.match(ux.shareAgeLabel('2026-11-25T12:00:00.000Z', now), /^(vor 4 Tagen|4 days ago)$/u)
  assert.equal(ux.shareAgeLabel('nonsense', now), '')
  console.log('qol-night sharing checks passed')
} finally {
  await vite.close()
}

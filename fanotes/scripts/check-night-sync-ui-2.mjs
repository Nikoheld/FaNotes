// Night sync UI round 2: the full settings reset keeps privacy and sync scope (SU1), the chip names a switched-off
// cloud sync (SU3), conflicts resolve offline with honest text (SU4), and an aborted resolve is not "offline" (SU5).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
const vite = await createServer({ root, logLevel: 'silent', server: { middlewareMode: true }, appType: 'custom' })
try {
  const { settingsAfterFullReset, FULL_RESET_PRESERVED_KEYS } = await vite.ssrLoadModule('/src/lib/settingsReset.ts')
  const { defaultSettingsForPlatform } = await vite.ssrLoadModule('/src/defaults.ts')
  const defaults = defaultSettingsForPlatform('linux')
  const current = { ...defaults, theme: 'dark', editorFontSize: 22, syncExcludedFolders: 'Privat\nSchule', syncVaultEnabled: false, mcpExcludedFolders: 'Privat', diagnosticsEnabled: false, diagnosticsNoticeSeen: true, enhancedMathLicenseAccepted: true, syncDeviceName: 'Laptop' }
  const next = settingsAfterFullReset(current, defaults)
  assert.equal(next.syncExcludedFolders, 'Privat\nSchule', 'excluded folders survive the reset')
  assert.equal(next.syncVaultEnabled, false, 'vault sync stays off')
  assert.equal(next.mcpExcludedFolders, 'Privat')
  assert.equal(next.diagnosticsEnabled, false, 'a refused consent is not re-granted')
  assert.equal(next.enhancedMathLicenseAccepted, true)
  assert.equal(next.syncDeviceName, 'Laptop')
  assert.equal(next.theme, defaults.theme, 'ordinary settings are reset')
  assert.equal(next.editorFontSize, defaults.editorFontSize)
  for (const key of FULL_RESET_PRESERVED_KEYS) assert.ok(key in defaults, `${key} is a real setting`)
  console.log('ok   SU1 full reset keeps privacy and sync scope')

  const modal = read('src/components/SettingsModal.tsx')
  assert.match(modal, /fullResetArmed \? 'Wirklich zurücksetzen\?'/u, 'the full reset needs a second click')
  assert.doesNotMatch(modal, /className="reset-settings" onClick=\{onResetSettings\}/u)
  assert.match(read('src/App.tsx'), /settingsAfterFullReset\(previous/u)
  console.log('ok   SU1 two-step confirm')

  assert.match(read('src/App.tsx'), /syncState\.status === 'idle' && syncState\.vaultSync === false \? 'Cloud-Sync aus' : syncState\.status === 'paused' \? 'Sync pausiert' : 'Synchron'/u)
  console.log('ok   SU3 chip says Cloud-Sync aus')

  const page = read('src/components/SyncConflictsPage.tsx')
  assert.doesNotMatch(page, /: !online\s*\n\s*\? L\('Offline\. Konflikte lassen sich lösen, sobald/u, 'offline no longer blocks resolving')
  assert.match(page, /hochgeladen, sobald wieder eine Verbindung besteht/u)
  console.log('ok   SU4 offline resolve allowed with the right text')

  const engine = read('src/lib/sync/engine.ts')
  assert.match(engine, /error\.aborted\) throw new Error\('Das Lösen des Konflikts wurde abgebrochen/u)
  const at = engine.indexOf('error.aborted) throw new Error')
  assert.ok(at > 0 && engine.indexOf('offline = error instanceof SyncApiError && error.offline', at) > at, 'aborted is checked before offline')
  console.log('ok   SU5 aborted resolve is not offline')
  console.log('\ncheck-night-sync-ui-2 ok')
} finally {
  await vite.close()
}
process.exit(0)

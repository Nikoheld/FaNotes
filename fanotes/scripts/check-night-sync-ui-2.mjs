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
  const { settingsAfterFullReset, RESETTABLE_SETTING_KEYS, changedSettingKeys } = await vite.ssrLoadModule('/src/lib/settingsReset.ts')
  const { defaultSettingsForPlatform } = await vite.ssrLoadModule('/src/defaults.ts')
  const defaults = defaultSettingsForPlatform('linux')
  const current = { ...defaults, theme: 'dark', accent: '#ff0000', uiLanguage: 'en', syncExcludedFolders: 'Privat\nSchule', syncVaultEnabled: false, defaultFolder: 'Mein/Ordner', openAiApiKey: 'k', aiProvider: 'openai', customCss: 'a{}', sidebarWidth: 400, diagnosticsEnabled: false, smoothing: 0.9, autosaveDelay: 9000 }
  const next = settingsAfterFullReset(current, defaults)
  for (const key of ['theme', 'accent', 'uiLanguage', 'syncExcludedFolders', 'syncVaultEnabled', 'defaultFolder', 'openAiApiKey', 'aiProvider', 'customCss', 'sidebarWidth', 'diagnosticsEnabled']) assert.equal(next[key], current[key], `${key} is a personal choice and survives the reset`)
  assert.equal(next.smoothing, defaults.smoothing, 'tuning is reset')
  assert.equal(next.autosaveDelay, defaults.autosaveDelay)
  for (const key of RESETTABLE_SETTING_KEYS) assert.ok(key in defaults, `${key} is a real setting`)
  for (const key of ['theme', 'accent', 'uiLanguage', 'toolbarPosition', 'customCss', 'defaultFolder', 'openAiApiKey', 'syncVaultEnabled', 'sidebarWidth', 'workspaceBackground']) assert.ok(!RESETTABLE_SETTING_KEYS.includes(key), `${key} must not be resettable`)
  assert.deepEqual(changedSettingKeys(current, defaults, ['theme', 'smoothing']), ['smoothing'], 'no per-setting reset for the theme')
  console.log('ok   SU1 reset only touches behaviour and tuning')

  assert.match(read('src/components/SettingsModal.tsx'), /<BehaviourResetDialog/u, 'the settings open the dialog')
  const modal = read('src/components/BehaviourResetDialog.tsx')
  assert.match(modal, /role="alertdialog"/u, 'the reset asks in a dialog')
  assert.match(modal, /FULL_RESET_RESETS_TEXT/u)
  assert.match(modal, /FULL_RESET_KEEPS_TEXT/u)
  assert.doesNotMatch(read('src/App.tsx'), /clearProtectedSecrets: true/u, 'the reset never wipes secrets')
  assert.match(read('src/App.tsx'), /settingsAfterFullReset\(previous/u)
  console.log('ok   SU1 confirm dialog explains the reset')

  assert.match(read('src/App.tsx'), /syncState\.status === 'idle' && syncState\.vaultSync === false \? 'Cloud-Sync aus' : syncState\.status === 'paused' \? 'Sync pausiert' : \(syncState\.openConflicts > 0 \? 'Konflikte' : 'Nicht alles synchronisiert'\)/u)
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

// Server backup settings: the local-only secrets are never uploaded and survive a restore, including the homework API secret.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
try {
  const lib = await server.ssrLoadModule('/src/lib/serverBackupSettings.ts')
  const { DEFAULT_SETTINGS } = await server.ssrLoadModule('/src/defaults.ts')
  const current = {
    ...DEFAULT_SETTINGS,
    openAiApiKey: 'sk-local', homeworkApiSecret: 'hw-secret', openCodePassword: 'pw', grokBuildRefreshToken: 'rt', theme: 'dark',
  }
  const uploaded = lib.settingsForServerBackup(current)
  for (const key of lib.LOCAL_ONLY_SETTING_KEYS) assert.ok(!(key in uploaded), `${key} is not uploaded`)
  assert.equal(uploaded.theme, 'dark', 'ordinary settings are uploaded')
  const restored = lib.settingsAfterRestore(DEFAULT_SETTINGS, { ...uploaded, openAiApiKey: 'sk-from-backup' }, current)
  assert.equal(restored.homeworkApiSecret, 'hw-secret', 'a restore keeps the homework API secret')
  assert.equal(restored.openAiApiKey, 'sk-local', 'a backup cannot replace a local key')
  assert.equal(restored.theme, 'dark')
  // Every secret-like field in the settings type is covered.
  const keys = Object.keys(DEFAULT_SETTINGS).filter((key) => /(ApiKey|ApiToken|Password|Secret|AccessToken|RefreshToken)$/u.test(key))
  for (const key of keys) assert.ok(lib.LOCAL_ONLY_SETTING_KEYS.includes(key), `${key} is a local-only secret`)
  console.log('server backup settings ok')
} finally {
  await server.close()
}

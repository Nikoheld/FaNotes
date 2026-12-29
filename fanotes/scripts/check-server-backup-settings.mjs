// Server backup settings: the local-only secrets are never uploaded and survive a restore, including the homework API secret.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
try {
  const lib = await server.ssrLoadModule('/src/lib/serverBackupSettings.ts')
  const { DEFAULT_SETTINGS } = await server.ssrLoadModule('/src/defaults.ts')
  const current = {
    ...DEFAULT_SETTINGS,
    storiesEnabled: true,
    openAiApiKey: 'sk-local', homeworkApiSecret: 'hw-secret', openCodePassword: 'pw', grokBuildRefreshToken: 'rt', theme: 'dark',
  }
  const uploaded = lib.settingsForServerBackup(current)
  for (const key of lib.LOCAL_ONLY_SETTING_KEYS) assert.ok(!(key in uploaded), `${key} is not uploaded`)
  assert.equal(uploaded.theme, 'dark', 'ordinary settings are uploaded')
  const restored = lib.settingsAfterRestore(DEFAULT_SETTINGS, { ...uploaded, openAiApiKey: 'sk-from-backup' }, current)
  assert.equal(restored.homeworkApiSecret, 'hw-secret', 'a restore keeps the homework API secret')
  assert.equal(restored.openAiApiKey, 'sk-local', 'a backup cannot replace a local key')
  assert.equal(restored.theme, 'dark')
  assert.equal(restored.storiesEnabled, true, 'the story switch survives backup and restore')
  assert.equal(lib.settingsAfterRestore(DEFAULT_SETTINGS, {}, current).storiesEnabled, false, 'older backups default to off')
  // Links and owner keys of link shares, and the ids that act as keys: not uploaded, and a restore neither deletes nor
  // replaces the ones of this device, whether the backup lacks them or (an older or crafted one) still holds them.
  const key = 'OwnerKey-0123456789abcdefghijklmnop'
  const shares = JSON.stringify({ shares: [{ id: 'a'.repeat(32), link: `https://fanotes.fasrv.ch/share/?id=${'a'.repeat(32)}`, ownerKey: key }] })
  const owner = { ...current, shareRecent: shares, profileOwnerId: 'ab'.repeat(16), homeworkApiChannelId: 'cd'.repeat(16) }
  const sent = JSON.stringify(lib.settingsForServerBackup(owner))
  for (const value of [key, 'a'.repeat(32), 'ab'.repeat(16), 'cd'.repeat(16)]) assert.ok(!sent.includes(value), `${value.slice(0, 12)} is not uploaded`)
  for (const backup of [{ theme: 'light' }, { shareRecent: '', profileOwnerId: '', homeworkApiChannelId: '' }, { shareRecent: JSON.stringify({ shares: [] }), profileOwnerId: 'ef'.repeat(16) }]) {
    const after = lib.settingsAfterRestore(DEFAULT_SETTINGS, backup, owner)
    assert.equal(after.shareRecent, shares, 'a restore keeps the local shares')
    assert.equal(after.profileOwnerId, owner.profileOwnerId)
    assert.equal(after.homeworkApiChannelId, owner.homeworkApiChannelId)
  }
  // Every secret-like field in the settings type is covered.
  const keys = Object.keys(DEFAULT_SETTINGS).filter((key) => /(ApiKey|ApiToken|Password|Secret|AccessToken|RefreshToken)$/u.test(key))
  for (const key of keys) assert.ok(lib.LOCAL_ONLY_SETTING_KEYS.includes(key), `${key} is a local-only secret`)
  console.log('server backup settings ok')
} finally {
  await server.close()
}

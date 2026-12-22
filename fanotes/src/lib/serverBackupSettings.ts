import type { AppSettings } from '../types'

/**
 * Settings that never leave this device: API keys, tokens, passwords, and whatever else acts as one (the share list
 * with its links and owner keys, the profile's owner id, the homework channel). They are left out of a server backup
 * and kept from the current settings when a backup is restored (a backup must neither leak nor wipe them).
 * A new setting needs a class: scripts/check-setting-classes.mjs.
 */
export const LOCAL_ONLY_SETTING_KEYS = [
  'lmStudioApiToken',
  'ollamaApiToken',
  'openAiApiKey',
  'geminiApiKey',
  'anthropicApiKey',
  'grokApiKey',
  'grokBuildAccessToken',
  'grokBuildRefreshToken',
  'openCodePassword',
  'homeworkApiSecret',
  'homeworkApiChannelId',
  'profileOwnerId',
  'shareRecent',
] as const satisfies ReadonlyArray<keyof AppSettings>

/** The settings as stored in a server backup: everything except the local-only secrets. */
export const settingsForServerBackup = (settings: AppSettings): Partial<AppSettings> => {
  const safe: Partial<AppSettings> = { ...settings }
  for (const key of LOCAL_ONLY_SETTING_KEYS) delete safe[key]
  return safe
}

/**
 * Settings after a restore: defaults, then the backup's values, then this device's own secrets on top (a backup
 * cannot carry them, and a crafted one must not replace them).
 */
export const settingsAfterRestore = (defaults: AppSettings, backup: Partial<AppSettings>, current: AppSettings): AppSettings => {
  const restored: AppSettings = { ...defaults, ...backup }
  for (const key of LOCAL_ONLY_SETTING_KEYS) (restored as Record<string, unknown>)[key] = current[key]
  return restored
}

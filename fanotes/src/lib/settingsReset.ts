import type { AppSettings } from '../types'

/**
 * Settings that can be reset one by one from the settings pages (and counted as "changed" in the page header and
 * the sidebar). Secrets, consent flags and settings with side effects (remote support, homework API, send-data
 * consent, license acceptance) are deliberately not listed: they are only reset by the full "Standard
 * wiederherstellen", which also wipes the protected secrets.
 */
export type SettingsPageId = 'appearance' | 'editor' | 'drawing' | 'files' | 'sync' | 'conflicts' | 'mcp' | 'statistics' | 'share' | 'addons' | 'updates' | 'accessibility' | 'experimental' | 'advanced' | 'senddata'

export const SETTINGS_PAGE_KEYS: Partial<Record<SettingsPageId, ReadonlyArray<keyof AppSettings>>> = {
  appearance: ['uiLanguage', 'theme', 'workspaceBackground', 'accent', 'accentSecondary', 'compactMode', 'glassEffects', 'uiFont', 'editorFont', 'editorFontSize', 'previewFontSize', 'lineHeight'],
  editor: ['readableLineLength', 'contentWidth', 'viewZoomSpeed', 'viewZoomMax', 'showLineNumbers', 'spellcheck', 'autocorrect', 'showWordCount', 'toolbarPosition', 'hideMarkdownKeyButtons', 'showFormattingMarks', 'showOutline'],
  accessibility: ['reduceMotion', 'sidebarWidth', 'rightPanelWidth'],
  drawing: ['paperStyle', 'paperSquareMm', 'penColor', 'penWidth', 'pressureEnabled', 'penOnly', 'smoothing', 'beautifyHandwriting', 'beautifyStrength', 'scribbleEraseSensitivity', 'shapeSnapSensitivity', 'recognitionMode', 'recognitionLanguage', 'marginTranscript', 'keepDrawingAfterInsert', 'experimentalHandwritingToText'],
  files: ['autosaveDelay', 'defaultFolder', 'dailyNotesFolder', 'dateFormat', 'experimentalNoteBackup'],
  addons: ['addonSource', 'addonsAutoUpdate'],
  updates: ['updateChannel', 'autoCheckUpdates', 'autoDownloadUpdates', 'installUpdatesOnQuit', 'backgroundUpdates'],
  experimental: ['experimentalHandwritingToText'],
  advanced: ['memoryBudgetMb', 'ocrThreadLimit', 'desktopOcrModel', 'ocrModelKeepAliveSeconds', 'backgroundTaskLimit', 'customCss'],
}

// Font stacks are stored with and without quotes around family names (main process vs renderer defaults).
const unquoted = (value: unknown) => (typeof value === 'string' ? value.replace(/['"]/gu, '') : value)
const same = (a: unknown, b: unknown) => a === b || unquoted(a) === unquoted(b) || JSON.stringify(a) === JSON.stringify(b)

export const settingIsChanged = (settings: AppSettings, defaults: AppSettings, key: keyof AppSettings) => !same(settings[key], defaults[key])

export const changedSettingKeys = (settings: AppSettings, defaults: AppSettings, keys: ReadonlyArray<keyof AppSettings>) => keys.filter((key) => settingIsChanged(settings, defaults, key))

export const changedSettingCount = (settings: AppSettings, defaults: AppSettings, page: SettingsPageId) => changedSettingKeys(settings, defaults, SETTINGS_PAGE_KEYS[page] ?? []).length

/** Settings with the given keys set back to their defaults; everything else stays untouched. */
export const resetSettingKeys = (settings: AppSettings, defaults: AppSettings, keys: ReadonlyArray<keyof AppSettings>): AppSettings => {
  const next = { ...settings } as Record<string, unknown>
  for (const key of keys) next[key] = defaults[key]
  return next as AppSettings
}

/**
 * Settings the full "Standard wiederherstellen" never touches: what stays on this device or goes to the cloud (sync
 * scope, excluded folders, MCP exclusions), the public identity and share history, and every consent / acceptance
 * flag. Resetting them silently would re-enable vault sync or upload folders the user excluded.
 */
export const FULL_RESET_PRESERVED_KEYS: ReadonlyArray<keyof AppSettings> = [
  'syncAutomatic', 'syncVaultEnabled', 'syncDeviceName', 'syncExcludedFolders', 'syncHandwritingModel', 'syncNoteHistory', 'syncAttachments',
  'mcpExcludedFolders', 'shareRecent', 'deviceUsername', 'profileOwnerId', 'profileUsername', 'profilePublic',
  'enhancedMathLicenseAccepted', 'qwenVisionLicenseAccepted', 'experimentalSendData',
  'diagnosticsEnabled', 'diagnosticsCrashes', 'diagnosticsLogs', 'diagnosticsPerf', 'diagnosticsUsage', 'diagnosticsSettingsVersion', 'diagnosticsNoticeSeen',
  'channelAutoStableDoneAt', 'whatsNewSeenVersion', 'experimentalHandwritingToTextSeenVersion',
  // The AI provider setup (providers, models, order, keys) is not a preference: losing it means typing the keys again.
  'aiProvider', 'aiProviderOrder', 'aiCliProviders', 'lmStudioBaseUrl', 'lmStudioModel', 'lmStudioApiToken', 'ollamaBaseUrl', 'ollamaModel', 'ollamaApiToken',
  'openAiModel', 'openAiApiKey', 'geminiModel', 'geminiApiKey', 'anthropicModel', 'anthropicApiKey', 'grokModel', 'grokApiKey', 'grokUsage',
  'grokBuildAccessToken', 'grokBuildRefreshToken', 'grokBuildExpiresAt', 'openCodeBaseUrl', 'openCodeModel', 'openCodeUsername', 'openCodePassword',
]

/** The settings after a full reset: defaults everywhere except the preserved privacy / sync-scope keys. */
export const settingsAfterFullReset = (current: AppSettings, defaults: AppSettings): AppSettings => {
  const next = { ...defaults } as Record<string, unknown>
  for (const key of FULL_RESET_PRESERVED_KEYS) if (key in current) next[key] = current[key]
  return next as AppSettings
}

/** Short German text for the default value in tooltips; null when it would be too long or not meaningful. */
export const describeDefault = (value: unknown): string | null => {
  if (typeof value === 'boolean') return value ? 'an' : 'aus'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string') return value && value.length <= 24 && !value.includes('\n') ? value : value ? null : 'leer'
  return null
}

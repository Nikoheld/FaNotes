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
  editor: ['readableLineLength', 'contentWidth', 'viewZoomSpeed', 'viewZoomMax', 'showLineNumbers', 'spellcheck', 'autocorrect', 'showWordCount', 'toolbarPosition', 'hideMarkdownKeyButtons', 'showFormattingMarks', 'pdfFormFields', 'showOutline'],
  accessibility: ['reduceMotion', 'sidebarWidth', 'rightPanelWidth'],
  drawing: ['paperStyle', 'paperSquareMm', 'penColor', 'penWidth', 'pressureEnabled', 'penOnly', 'smoothing', 'beautifyHandwriting', 'beautifyStrength', 'scribbleEraseSensitivity', 'shapeSnapSensitivity', 'turnSnapDegrees', 'recognitionMode', 'recognitionLanguage', 'marginTranscript', 'keepDrawingAfterInsert', 'experimentalHandwritingToText'],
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

/** Only settings with a meaningful default can show a "changed" marker or be reset (see RESETTABLE_SETTING_KEYS). */
export const changedSettingKeys = (settings: AppSettings, defaults: AppSettings, keys: ReadonlyArray<keyof AppSettings>) => keys.filter((key) => isResettableSetting(key) && settingIsChanged(settings, defaults, key))

export const changedSettingCount = (settings: AppSettings, defaults: AppSettings, page: SettingsPageId) => changedSettingKeys(settings, defaults, SETTINGS_PAGE_KEYS[page] ?? []).length

/** Settings with the given keys set back to their defaults; everything else stays untouched. */
export const resetSettingKeys = (settings: AppSettings, defaults: AppSettings, keys: ReadonlyArray<keyof AppSettings>): AppSettings => {
  const next = { ...settings } as Record<string, unknown>
  for (const key of keys) next[key] = defaults[key]
  return next as AppSettings
}

/**
 * The only settings "Standard wiederherstellen" and the per-setting reset touch: behaviour and tuning options where a
 * default is meaningful. Personal choices (theme, colours, fonts, language, layout, paths, toolbar profiles, icon),
 * account, sync, vault, AI providers and keys, consent flags and settings with side effects are never listed: a
 * "default" for them would silently undo something the user chose on purpose.
 */
export const RESETTABLE_SETTING_KEYS: ReadonlyArray<keyof AppSettings> = [
  // Editor behaviour
  'readableLineLength', 'contentWidth', 'viewZoomSpeed', 'viewZoomMax', 'showLineNumbers', 'spellcheck', 'autocorrect', 'vimMode',
  'showWordCount', 'hideMarkdownKeyButtons', 'showFormattingMarks', 'showOutline', 'autosaveDelay', 'pdfFormFields',
  // Pen and handwriting tuning
  'pressureEnabled', 'penOnly', 'smoothing', 'beautifyHandwriting', 'beautifyStrength', 'scribbleEraseSensitivity', 'shapeSnapSensitivity', 'turnSnapDegrees',
  'recognitionMode', 'marginTranscript', 'keepDrawingAfterInsert', 'autoOpenConversion',
  // Performance
  'memoryBudgetMb', 'ocrThreadLimit', 'desktopOcrModel', 'ocrModelKeepAliveSeconds', 'backgroundTaskLimit',
  // Update behaviour (not the channel) and add-on updates
  'autoCheckUpdates', 'autoDownloadUpdates', 'installUpdatesOnQuit', 'backgroundUpdates', 'addonsAutoUpdate',
  // Experimental toggles without side effects
  'experimentalHandwritingToText', 'experimentalNoteBackup',
]

const RESETTABLE = new Set<string>(RESETTABLE_SETTING_KEYS)
export const isResettableSetting = (key: keyof AppSettings) => RESETTABLE.has(key as string)

/** German confirm text: what the full reset changes and what it leaves alone. */
export const FULL_RESET_RESETS_TEXT = 'Stiftglättung, Handschrift-Feinabstimmung, Leistungs- und Speicheroptionen, Update-Verhalten, Autospeichern, Editor-Verhalten (Zeilenlänge, Zoom, Rechtschreibung, Formatierungszeichen) und Experimente ohne Nebenwirkung.'
export const FULL_RESET_KEEPS_TEXT = 'Farbschema und Farben, Sprache, Schriften, Konto, Sync, Vault- und Ordnerpfade, KI-Anbieter und Schlüssel, Werkzeugleisten-Profile, eigenes Symbol und Fensteraufteilung.'

/** The settings after a reset: defaults for the behaviour/tuning keys only, everything else stays exactly as it is. */
export const settingsAfterFullReset = (current: AppSettings, defaults: AppSettings): AppSettings => {
  const next = { ...current } as Record<string, unknown>
  for (const key of RESETTABLE_SETTING_KEYS) if (key in defaults) next[key] = defaults[key]
  return next as AppSettings
}

/** Short German text for the default value in tooltips; null when it would be too long or not meaningful. */
export const describeDefault = (value: unknown): string | null => {
  if (typeof value === 'boolean') return value ? 'an' : 'aus'
  if (typeof value === 'number') return String(value)
  if (typeof value === 'string') return value && value.length <= 24 && !value.includes('\n') ? value : value ? null : 'leer'
  return null
}

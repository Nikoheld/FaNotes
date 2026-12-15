'use strict'

// No Electron import: the profile check calls this same save sanitizer.

const path = require('node:path')
const { sanitizeTabletButtonMap } = require('./tablet-buttons.cjs')
const { sanitizePenBindings } = require('./pen-bindings.cjs')

const DANGEROUS_CUSTOM_CSS = /(?:@import|@charset|@namespace|@font-face|expression\s*\(|url\s*\(|image-set\s*\(|(?<![\w-])src\s*\(|(?<![\w-])image\s*\(|-moz-binding|behavior\s*:|javascript\s*:|vbscript\s*:|<\/)/iu

const SETTINGS_SCHEMA = Object.freeze({
  uiLanguage: { type: 'enum', values: ['system', 'de', 'en', 'fr', 'it'] },
  theme: { type: 'enum', values: ['dark', 'light', 'system', 'midnight', 'forest', 'aurora', 'sepia', 'snow', 'oled', 'hyprland'] },
  workspaceBackground: { type: 'enum', values: ['clean', 'gradient', 'mesh', 'paper'] },
  accent: { type: 'color' },
  accentSecondary: { type: 'color' },
  uiFont: { type: 'string', max: 240 },
  editorFont: { type: 'string', max: 240 },
  editorFontSize: { type: 'number', min: 10, max: 40 },
  previewFontSize: { type: 'number', min: 10, max: 48 },
  lineHeight: { type: 'number', min: 1, max: 3 },
  readableLineLength: { type: 'boolean' },
  contentWidth: { type: 'number', min: 420, max: 1800 },
  showLineNumbers: { type: 'boolean' },
  spellcheck: { type: 'boolean' },
  autocorrect: { type: 'boolean' },
  vimMode: { type: 'boolean' },
  autosaveDelay: { type: 'number', min: 100, max: 10000 },
  sidebarWidth: { type: 'number', min: 180, max: 620 },
  rightPanelWidth: { type: 'number', min: 220, max: 720 },
  compactMode: { type: 'boolean' },
  glassEffects: { type: 'boolean' },
  reduceMotion: { type: 'boolean' },
  viewZoomSpeed: { type: 'number', min: 1, max: 10 },
  viewZoomMax: { type: 'number', min: 50, max: 1600 },
  viewZoomMaxMigrated: { type: 'boolean' },
  addonSource: { type: 'string', max: 400 },
  addonsAutoUpdate: { type: 'boolean' },
  syncAutomatic: { type: 'boolean' },
  // Cloud sync of the vault. An ABSENT key means ON (profiles that predate the
  // switch were already syncing); a new account writes an explicit false.
  syncVaultEnabled: { type: 'boolean' },
  syncDeviceName: { type: 'string', max: 80 },
  syncExcludedFolders: { type: 'string', max: 4000 },
  mcpEnabled: { type: 'boolean' },
  mcpWriteAccess: { type: 'boolean' },
  mcpHttpEnabled: { type: 'boolean' },
  mcpExcludedFolders: { type: 'string', max: 4000 },
  osSearchEnabled: { type: 'boolean' },
  syncHandwritingModel: { type: 'boolean' },
  syncNoteHistory: { type: 'boolean' },
  schoolNotify: { type: 'boolean' },
  schoolNotifyGrades: { type: 'boolean' },
  schoolNotifyTimetable: { type: 'boolean' },
  schoolNotifyExams: { type: 'boolean' },
  schoolNotifyShowGrade: { type: 'boolean' },
  syncAttachments: { type: 'boolean' },
  shareMode: { type: 'enum', values: ['copy', 'live', 'edit'] },
  // JSON of the last share directory (src/lib/sync/share.ts serializeShareDirectory).
  shareRecent: { type: 'string', max: 200000 },
  deviceUsername: { type: 'string', max: 32 },
  profileOwnerId: { type: 'string', max: 32 },
  profileUsername: { type: 'string', max: 24 },
  profilePublic: { type: 'boolean' },
  marginTranscript: { type: 'boolean' },
  showWordCount: { type: 'boolean' },
  hideMarkdownKeyButtons: { type: 'boolean' },
  showFormattingMarks: { type: 'boolean' },
  pdfFormFields: { type: 'boolean' },
  toolbarPosition: { type: 'enum', values: ['top', 'side'] },
  showOutline: { type: 'boolean' },
  defaultFolder: { type: 'relative', max: 480 },
  dailyNotesFolder: { type: 'relative', max: 480 },
  dateFormat: { type: 'string', max: 80 },
  paperStyle: { type: 'enum', values: ['blank', 'dots', 'squares', 'grid', 'lines', 'millimeter'] },
  paperSquareMm: { type: 'number', min: 0, max: 20 },
  penColor: { type: 'color' },
  penWidth: { type: 'number', min: 0.1, max: 40 },
  pressureEnabled: { type: 'boolean' },
  penOnly: { type: 'boolean' },
  tabletButtons: { type: 'tablet-buttons' },
  penBindings: { type: 'pen-bindings' },
  smoothing: { type: 'number', min: 0, max: 1 },
  beautifyHandwriting: { type: 'boolean' },
  beautifyStrength: { type: 'enum', values: ['subtle', 'medium', 'strong'] },
  scribbleEraseSensitivity: { type: 'number', min: 0, max: 100 },
  shapeSnapSensitivity: { type: 'number', min: 0, max: 100 },
  turnSnapDegrees: { type: 'enum', values: [0, 1, 3, 6] },
  recognitionMode: { type: 'enum', values: ['auto', 'math', 'text'] },
  lastRecognitionMode: { type: 'enum', values: ['math', 'text'] },
  recognitionLanguage: { type: 'enum', values: ['de', 'en', 'fr'] },
  autoOpenConversion: { type: 'boolean' },
  keepDrawingAfterInsert: { type: 'boolean' },
  autoCheckUpdates: { type: 'boolean' },
  autoDownloadUpdates: { type: 'boolean' },
  installUpdatesOnQuit: { type: 'boolean' },
  backgroundUpdates: { type: 'boolean' },
  updateChannel: { type: 'enum', values: ['stable', 'beta', 'nightly'] },
  channelAutoStableDoneAt: { type: 'string', max: 40 },
  memoryBudgetMb: { type: 'enum', values: [0, 1536, 2048, 3072, 4096, 6144, 8192] },
  ocrThreadLimit: { type: 'enum', values: [0, 1, 2, 3, 4] },
  desktopOcrModel: { type: 'enum', values: ['compact', 'extended'] },
  enhancedMathRecognition: { type: 'boolean' },
  enhancedMathLicenseAccepted: { type: 'boolean' },
  qwenVisionRecognition: { type: 'boolean' },
  qwenVisionLicenseAccepted: { type: 'boolean' },
  experimentalHandwritingToText: { type: 'boolean' },
  experimentalHandwritingToTextSeenVersion: { type: 'string', max: 40 },
  whatsNewSeenVersion: { type: 'string', max: 40 },
  experimentalHomeworkApi: { type: 'boolean' },
  experimentalRemoteSupport: { type: 'boolean' },
  experimentalNoteBackup: { type: 'boolean' },
  experimentalFanoteFormat: { type: 'boolean' },
  experimentalSendData: { type: 'boolean' },
  diagnosticsEnabled: { type: 'boolean' },
  diagnosticsCrashes: { type: 'boolean' },
  diagnosticsLogs: { type: 'boolean' },
  diagnosticsPerf: { type: 'boolean' },
  diagnosticsUsage: { type: 'boolean' },
  diagnosticsSettingsVersion: { type: 'number', min: 0, max: 100 },
  diagnosticsNoticeSeen: { type: 'boolean' },
  lastOpenNotePath: { type: 'string', max: 1024 },
  dashboardLayout: { type: 'string', max: 100000 },
  homeworkApiChannelId: { type: 'string', max: 32 },
  homeworkApiSecret: { type: 'string', max: 256 },
  ocrModelKeepAliveSeconds: { type: 'enum', values: [0, 30, 120, 300, 600] },
  backgroundTaskLimit: { type: 'enum', values: [0, 1, 2, 4, 8, 16, 24] },
  lmStudioBaseUrl: { type: 'string', max: 2048 },
  lmStudioModel: { type: 'string', max: 500 },
  lmStudioApiToken: { type: 'string', max: 4096 },
  aiProvider: { type: 'enum', values: ['lmstudio', 'ollama', 'openai', 'gemini', 'anthropic', 'grok', 'opencode', 'claudecli', 'codexcli', 'geminicli'] },
  // Provider order: the first connected one is the default, the others are the fallbacks. Comma-separated provider ids.
  aiProviderOrder: { type: 'string', max: 200 },
  // Subscription CLIs the user switched on (the CLI itself keeps the login). Comma-separated provider ids.
  aiCliProviders: { type: 'string', max: 100 },
  ollamaBaseUrl: { type: 'string', max: 2048 },
  ollamaModel: { type: 'string', max: 500 },
  ollamaApiToken: { type: 'string', max: 4096 },
  openAiModel: { type: 'string', max: 500 },
  openAiApiKey: { type: 'string', max: 4096 },
  geminiModel: { type: 'string', max: 500 },
  geminiApiKey: { type: 'string', max: 4096 },
  anthropicModel: { type: 'string', max: 500 },
  anthropicApiKey: { type: 'string', max: 4096 },
  grokModel: { type: 'string', max: 500 },
  grokApiKey: { type: 'string', max: 4096 },
  grokUsage: { type: 'enum', values: ['api', 'build'] },
  grokBuildAccessToken: { type: 'string', max: 8192 },
  grokBuildRefreshToken: { type: 'string', max: 8192 },
  grokBuildExpiresAt: { type: 'number', min: 0, max: 4000000000000 },
  openCodeBaseUrl: { type: 'string', max: 2048 },
  openCodeModel: { type: 'string', max: 500 },
  openCodeUsername: { type: 'string', max: 200 },
  openCodePassword: { type: 'string', max: 4096 },
  customCss: { type: 'string', max: 100000 },
})

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// The browser reads "\75 rl(" as "url(" and "\69mport" as "import", so the check must see the decoded text.
function decodeCssEscapes(text) {
  return text.replace(/\\(?:([0-9a-f]{1,6})[ \t\n\r\f]?|([^\n\r\f]))|\\/giu, (_match, hex, character) => {
    if (hex === undefined) return character ?? ''
    const codePoint = Number.parseInt(hex, 16)
    return codePoint === 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff) ? '\ufffd' : String.fromCodePoint(codePoint)
  })
}

// Drops /* ... */ comments the way a CSS tokenizer does: a "/*" inside a string is text, not a comment. A filter
// that strips comments without tracking strings can be made to delete a url() between a string and a later "*/".
function stripCssComments(text) {
  let out = ''
  for (let i = 0; i < text.length;) {
    const char = text[i]
    if (char === '\\' && i + 1 < text.length && text[i + 1] !== '\n' && text[i + 1] !== '\r' && text[i + 1] !== '\f') {
      // An escape consumes the next character: `\/*` is an escaped slash and a star, not a comment start.
      out += text.slice(i, i + 2)
      i += 2
    } else if (char === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2)
      if (end === -1) break
      i = end + 2
    } else if (char === '"' || char === "'") {
      let j = i + 1
      while (j < text.length && text[j] !== char && text[j] !== '\n' && text[j] !== '\r' && text[j] !== '\f') j += text[j] === '\\' ? 2 : 1
      const stop = Math.min(j + 1, text.length)
      out += text.slice(i, text[j] === char ? stop : j)
      i = text[j] === char ? stop : j
    } else {
      out += char
      i += 1
    }
  }
  return out
}

// True when custom CSS holds something the filter must refuse. The text is checked in every reading an attacker could
// aim for: comments removed with and without string awareness (the naive reading is the stricter one for a "/*" in
// a string), and with escapes decoded.
function isBlockedCustomCss(value) {
  const readings = [stripCssComments(value), value.replace(/\/\*[\s\S]*?\*\//gu, '')]
  return readings.some((reading) => DANGEROUS_CUSTOM_CSS.test(decodeCssEscapes(reading)))
}

function sanitizeCustomCss(value) {
  if (typeof value !== 'string' || !value.trim()) return ''
  if (isBlockedCustomCss(value)) return ''
  return value.length > 100000 ? value.slice(0, 100000) : value
}

function cleanRelativeSetting(value, max) {
  if (typeof value !== 'string' || value.length > max || value.includes('\0')) return null
  const normalized = value.trim().replaceAll('\\', '/')
  if (!normalized) return ''
  if (normalized.startsWith('/') || path.posix.isAbsolute(normalized)) return null
  // "D:/Notes" and "C:x" are not vault-relative on Windows: the main process refuses them when a note is created.
  if (/^[A-Za-z]:/u.test(normalized) || path.win32.isAbsolute(normalized)) return null
  const segments = normalized.split('/')
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) return null
  return segments.join('/')
}

function sanitizeSettings(candidate, base = {}, defaults = {}) {
  const safeDefaults = isPlainObject(defaults) ? defaults : {}
  const result = { ...safeDefaults, ...(isPlainObject(base) ? base : {}) }
  if (!isPlainObject(candidate)) return result

  for (const [key, rule] of Object.entries(SETTINGS_SCHEMA)) {
    const value = candidate[key]
    if (value === undefined) continue

    if (rule.type === 'boolean' && typeof value === 'boolean') result[key] = value
    if (rule.type === 'enum' && rule.values.includes(value)) result[key] = value
    if (
      rule.type === 'number' &&
      typeof value === 'number' &&
      Number.isFinite(value) &&
      value >= rule.min &&
      value <= rule.max
    ) {
      result[key] = value
    }
    if (rule.type === 'string' && typeof value === 'string' && value.length <= rule.max && !value.includes('\0')) {
      result[key] = value
    }
    if (rule.type === 'color' && typeof value === 'string' && /^#[\da-f]{6}([\da-f]{2})?$/i.test(value)) {
      result[key] = value
    }
    if (rule.type === 'relative') {
      const cleaned = cleanRelativeSetting(value, rule.max)
      if (cleaned !== null) result[key] = cleaned
    }
    if (rule.type === 'tablet-buttons') {
      result[key] = sanitizeTabletButtonMap(value)
    }
    if (rule.type === 'pen-bindings') {
      result[key] = sanitizePenBindings(value)
    }
  }
  if (typeof result.customCss === 'string') result.customCss = sanitizeCustomCss(result.customCss)

  return result
}

module.exports = {
  SETTINGS_SCHEMA,
  isBlockedCustomCss,
  sanitizeSettings,
}

// Guard: every setting has a class, so that a new one holding a key or a link cannot be forgotten.
//   device  never leaves the device (LOCAL_ONLY_SETTING_KEYS) and, on the desktop, is stored like a secret
//   other   may be in a server backup
// Where electron/audit/settings-classes.cjs exists (the audit journal's table), it is the source of truth for which
// setting is a secret; until then the list below is. A new setting belongs in one of the two: if in doubt, `device`.
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')

const OTHER = `
  uiLanguage theme workspaceBackground accent accentSecondary uiFont editorFont editorFontSize previewFontSize lineHeight
  readableLineLength contentWidth showLineNumbers spellcheck autocorrect vimMode autosaveDelay sidebarWidth rightPanelWidth
  compactMode glassEffects reduceMotion viewZoomSpeed viewZoomMax viewZoomMaxMigrated addonsAutoUpdate addonSource
  syncAutomatic syncVaultEnabled syncDeviceName syncExcludedFolders syncAttachments syncHandwritingModel syncNoteHistory
  mcpEnabled mcpWriteAccess mcpHttpEnabled mcpExcludedFolders osSearchEnabled schoolNotify schoolNotifyGrades
  schoolNotifyTimetable schoolNotifyExams schoolNotifyShowGrade shareMode deviceUsername profileUsername profilePublic
  marginTranscript showWordCount hideMarkdownKeyButtons showFormattingMarks pdfFormFields toolbarPosition showOutline
  defaultFolder dateFormat paperStyle paperSquareMm penColor penWidth pressureEnabled penOnly tabletButtons penBindings
  smoothing beautifyHandwriting beautifyStrength scribbleEraseSensitivity shapeSnapSensitivity turnSnapDegrees
  recognitionMode lastRecognitionMode recognitionLanguage autoOpenConversion keepDrawingAfterInsert autoCheckUpdates
  autoDownloadUpdates installUpdatesOnQuit backgroundUpdates updateChannel channelAutoStableDoneAt memoryBudgetMb
  ocrThreadLimit desktopOcrModel enhancedMathRecognition enhancedMathLicenseAccepted qwenVisionRecognition
  qwenVisionLicenseAccepted experimentalHandwritingToText experimentalHandwritingToTextSeenVersion whatsNewSeenVersion
  experimentalHomeworkApi experimentalRemoteSupport experimentalNoteBackup experimentalFanoteFormat experimentalSendData
  diagnosticsEnabled diagnosticsCrashes diagnosticsLogs diagnosticsPerf diagnosticsUsage diagnosticsSettingsVersion
  diagnosticsNoticeSeen lastOpenNotePath dashboardLayout ocrModelKeepAliveSeconds backgroundTaskLimit aiProvider
  aiProviderOrder aiCliProviders lmStudioBaseUrl lmStudioModel ollamaBaseUrl ollamaModel openAiModel geminiModel
  anthropicModel grokModel grokUsage grokBuildExpiresAt openCodeBaseUrl openCodeModel openCodeUsername customCss
`.trim().split(/\s+/u)

// Names that sound like a secret or a link but are neither.
const NOT_A_SECRET = new Set(['shareMode', 'hideMarkdownKeyButtons'])
// Device-only, but still plain in the desktop's config.json. Moving one needs its own load-before-use work.
const PLAIN_ON_DESKTOP = new Set(['profileOwnerId', 'homeworkApiChannelId'])

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
try {
  const { LOCAL_ONLY_SETTING_KEYS, settingsForServerBackup } = await server.ssrLoadModule('/src/lib/serverBackupSettings.ts')
  const { DEFAULT_SETTINGS } = await server.ssrLoadModule('/src/defaults.ts')
  const { SETTINGS_SCHEMA } = require('../electron/settings-sanitize.cjs')
  const keys = [...new Set([...Object.keys(DEFAULT_SETTINGS), ...Object.keys(SETTINGS_SCHEMA)])]
  const device = new Set(LOCAL_ONLY_SETTING_KEYS)
  const main = read('../electron/main.cjs')
  const block = (name) => {
    const start = main.indexOf(`const ${name} = Object.freeze([`)
    assert.ok(start >= 0, `${name} not found in main.cjs`)
    return [...main.slice(start, main.indexOf('])', start)).matchAll(/'(\w+)'/gu)].map((match) => match[1])
  }
  const sealed = new Set([...block('SECRET_SETTING_KEYS'), ...block('SECRET_LIST_SETTING_KEYS')])

  const table = new URL('../electron/audit/settings-classes.cjs', import.meta.url)
  if (existsSync(table)) {
    const { SETTINGS_CLASSES } = require(table.pathname)
    assert.deepEqual(keys.filter((key) => !SETTINGS_CLASSES[key]), [], 'settings without a class')
    assert.deepEqual(keys.filter((key) => String(SETTINGS_CLASSES[key]).startsWith('secret') && !device.has(key)), [], 'secrets that would leave the device: add them to LOCAL_ONLY_SETTING_KEYS')
  } else {
    assert.deepEqual(keys.filter((key) => !device.has(key) && !OTHER.includes(key)), [], 'settings without a class: a key, token, password or link goes into LOCAL_ONLY_SETTING_KEYS (src/lib/serverBackupSettings.ts), anything else into OTHER in this check')
    assert.deepEqual(OTHER.filter((key) => device.has(key)), [], 'classified twice')
    assert.deepEqual(OTHER.filter((key) => !keys.includes(key)), [], 'classes of settings that are gone')
  }
  const sounds = /(?:key|token|secret|password|passwd|credential|cookie|ownerid|link|share)/iu
  assert.deepEqual(keys.filter((key) => sounds.test(key) && !device.has(key) && !NOT_A_SECRET.has(key)), [], 'sounds like a key or a link: add it to LOCAL_ONLY_SETTING_KEYS')

  // Desktop: what never leaves the device is stored like a secret, and the other way round.
  assert.deepEqual([...device].filter((key) => !sealed.has(key) && !PLAIN_ON_DESKTOP.has(key)), [], 'device-only settings the desktop stores in the clear: add them to SECRET_SETTING_KEYS')
  assert.deepEqual([...sealed].filter((key) => !device.has(key)), [], 'encrypted on the desktop, yet uploaded by the web version')

  // Whatever is uploaded carries no value of a device-only setting.
  const marked = Object.fromEntries(keys.map((key) => [key, `value-of-${key}`]))
  const sent = JSON.stringify(settingsForServerBackup(marked))
  for (const key of device) assert.ok(!sent.includes(`value-of-${key}"`), `${key} is uploaded`)

  // And the server's own allow-list takes none of them.
  const service = read('../../fanotes-site/backup-service.mjs')
  const start = service.indexOf('const SETTING_KEYS = new Set([')
  assert.ok(start >= 0, 'SETTING_KEYS not found in backup-service.mjs')
  const allowed = [...service.slice(start, service.indexOf('])', start)).matchAll(/'(\w+)'/gu)].map((match) => match[1])
  assert.ok(allowed.length > 20)
  assert.deepEqual(allowed.filter((key) => device.has(key)), [], 'the server stores a device-only setting')
  console.log(`setting classes ok (${keys.length} settings, ${device.size} device-only)`)
} finally {
  await server.close()
}

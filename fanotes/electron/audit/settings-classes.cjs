'use strict'

// One class for every setting. It decides what the journal and the audit tools may show of its value:
//   plain          a switch, a number or a fixed word of the program
//   name           typed or chosen by the user (folder, address, model, CSS): only on request, through the redactor
//   secret         never; only whether it is set
//   secret-inside  holds secrets among other things: only the summary written for it below
// A setting without a class is not shown, and settings-classes.test.cjs fails until it gets one. When in doubt it is
// not `plain`. The journal is stricter still: it takes a value only when the settings schema leaves no room for text
// (journalValue).

const { SETTINGS_SCHEMA } = require('../settings-sanitize.cjs')

const PLAIN = [
  'uiLanguage', 'theme', 'workspaceBackground', 'accent', 'accentSecondary', 'editorFontSize',
  'previewFontSize', 'lineHeight', 'readableLineLength', 'contentWidth', 'showLineNumbers', 'spellcheck', 'autocorrect',
  'vimMode', 'autosaveDelay', 'sidebarWidth', 'rightPanelWidth', 'compactMode', 'glassEffects', 'reduceMotion',
  'viewZoomSpeed', 'viewZoomMax', 'viewZoomMaxMigrated', 'addonsAutoUpdate', 'syncAutomatic', 'syncVaultEnabled',
  'mcpEnabled', 'mcpWriteAccess', 'mcpHttpEnabled', 'osSearchEnabled', 'syncHandwritingModel', 'syncNoteHistory',
  'schoolNotify', 'schoolNotifyGrades', 'schoolNotifyTimetable', 'schoolNotifyExams', 'schoolNotifyShowGrade',
  'syncAttachments', 'shareMode', 'profilePublic', 'marginTranscript', 'showWordCount', 'hideMarkdownKeyButtons',
  'showFormattingMarks', 'pdfFormFields', 'toolbarPosition', 'showOutline', 'paperStyle', 'paperSquareMm',
  'penColor', 'penWidth', 'pressureEnabled', 'penOnly', 'tabletButtons', 'penBindings', 'smoothing',
  'beautifyHandwriting', 'beautifyStrength', 'scribbleEraseSensitivity', 'shapeSnapSensitivity', 'turnSnapDegrees',
  'recognitionMode', 'lastRecognitionMode', 'recognitionLanguage', 'autoOpenConversion', 'keepDrawingAfterInsert',
  'autoCheckUpdates', 'autoDownloadUpdates', 'installUpdatesOnQuit', 'backgroundUpdates', 'updateChannel',
  'channelAutoStableDoneAt', 'memoryBudgetMb', 'ocrThreadLimit', 'desktopOcrModel', 'enhancedMathRecognition',
  'enhancedMathLicenseAccepted', 'qwenVisionRecognition', 'qwenVisionLicenseAccepted', 'experimentalHandwritingToText',
  'experimentalHandwritingToTextSeenVersion', 'whatsNewSeenVersion', 'experimentalHomeworkApi',
  'experimentalRemoteSupport', 'experimentalNoteBackup', 'experimentalFanoteFormat', 'experimentalSendData',
  'diagnosticsEnabled', 'diagnosticsCrashes', 'diagnosticsLogs', 'diagnosticsPerf', 'diagnosticsUsage',
  'diagnosticsSettingsVersion', 'diagnosticsNoticeSeen', 'ocrModelKeepAliveSeconds', 'backgroundTaskLimit',
  'aiProvider', 'aiProviderOrder', 'aiCliProviders', 'grokUsage', 'grokBuildExpiresAt',
]

const NAME = [
  'addonSource', 'syncDeviceName', 'syncExcludedFolders', 'mcpExcludedFolders', 'deviceUsername',
  'profileUsername', 'defaultFolder', 'dateFormat', 'lastOpenNotePath', 'dashboardLayout', 'lmStudioBaseUrl', 'lmStudioModel',
  'ollamaBaseUrl', 'ollamaModel', 'openAiModel', 'geminiModel', 'anthropicModel', 'grokModel', 'openCodeBaseUrl',
  'openCodeModel', 'openCodeUsername', 'customCss', 'uiFont', 'editorFont',
]

// profileOwnerId works like a password for the public profile.
const SECRETS = [
  'profileOwnerId',
  'homeworkApiChannelId', 'homeworkApiSecret', 'lmStudioApiToken', 'ollamaApiToken', 'openAiApiKey', 'geminiApiKey',
  'anthropicApiKey', 'grokApiKey', 'grokBuildAccessToken', 'grokBuildRefreshToken', 'openCodePassword',
]

const SHARE_MODES = ['copy', 'live', 'edit']
/** What may be said about a setting that holds secrets among other things. */
const SUMMARIES = {
  // Links with their key, owner keys, titles and editor names.
  shareRecent(value) {
    let shares = []
    try { shares = JSON.parse(value)?.shares } catch { return { unreadable: true } }
    if (!Array.isArray(shares)) return { unreadable: true }
    return {
      count: shares.length,
      shares: shares.slice(0, 200).map((share) => {
        const created = Date.parse(share?.createdAt)
        return {
          mode: SHARE_MODES.includes(share?.mode) ? share.mode : 'copy',
          kind: share?.kind === 'folder' ? 'folder' : 'note',
          stopped: Boolean(share?.stopped),
          ...(Number.isFinite(created) ? { created: new Date(created).toISOString().slice(0, 10) } : {}),
        }
      }),
    }
  },
}

const SETTINGS_CLASSES = Object.freeze(Object.assign(Object.create(null),
  Object.fromEntries(PLAIN.map((key) => [key, 'plain'])),
  Object.fromEntries(NAME.map((key) => [key, 'name'])),
  Object.fromEntries(SECRETS.map((key) => [key, 'secret'])),
  Object.fromEntries(Object.keys(SUMMARIES).map((key) => [key, 'secret-inside'])),
))

/** 'plain', 'name', 'secret', 'secret-inside', or undefined for a setting nobody has classified. */
const settingClass = (key) => (typeof key === 'string' ? SETTINGS_CLASSES[key] : undefined)
const isSet = (value) => !(value === undefined || value === null || value === '')

/**
 * What may be shown of one setting, or null when it has no class. `names`: the owner asked for names and texts.
 * `redactor` (redact.cjs) cleans every value that goes out.
 */
function describeSetting(key, value, { redactor, names = false } = {}) {
  const type = settingClass(key)
  if (!type) return null
  if (type === 'secret') return { class: type, set: isSet(value) }
  if (type === 'secret-inside') return { class: type, set: isSet(value), ...(isSet(value) ? { summary: SUMMARIES[key](value) } : {}) }
  if (type === 'name' && !names) return { class: type, set: isSet(value), ...(typeof value === 'string' ? { length: value.length } : {}) }
  // Pen buttons are objects of the program's own words with fields such as `key`, which value() would blank.
  return { class: type, set: isSet(value), value: type === 'plain' && value && typeof value === 'object' ? structuredClone(value) : redactor.value(value) }
}

/** Schema types that hold no text of a person. */
const WORDLESS = new Set(['boolean', 'number', 'enum', 'color'])
/** The value of a setting for the journal, or undefined when only "changed" may be said. */
const journalValue = (key, value) => {
  const rule = Object.hasOwn(SETTINGS_SCHEMA, key) ? SETTINGS_SCHEMA[key] : undefined
  if (settingClass(key) !== 'plain' || !WORDLESS.has(rule?.type)) return undefined
  if (rule.type === 'enum') return rule.values.includes(value) ? value : undefined
  if (rule.type === 'color') return typeof value === 'string' && /^#[0-9a-f]{3,8}$/iu.test(value) ? value : undefined
  return typeof value === rule.type ? value : undefined
}

/** All settings that may be shown, and how many could not be because they have no class. */
function describeSettings(settings, options) {
  const known = {}
  let unclassified = 0
  for (const key of Object.keys(settings ?? {})) {
    const described = describeSetting(key, settings[key], options)
    if (described) known[key] = described
    else unclassified += 1
  }
  return { settings: known, unclassified }
}

/** The key in a share link: `#k=<key>`. Without the `k=`, so it is also found where it stands alone. */
const keysOfLink = (link) => String(link ?? '').split('#').slice(1).flatMap((part) => part.split('&')).map((part) => part.replace(/^[a-z]{1,8}=/iu, ''))
let last = { sources: [], found: [] }
/**
 * The secret values among these settings, for the exact comparison in redact.cjs. The same array as long as none of them
 * changed: it is asked for with every line, and the share list can be long.
 */
const secretsOf = (settings) => {
  const sources = [...SECRETS, 'shareRecent'].map((key) => settings?.[key])
  if (sources.length === last.sources.length && sources.every((value, index) => value === last.sources[index])) return last.found
  const found = sources.slice(0, -1)
  try {
    for (const share of JSON.parse(settings?.shareRecent || '{}').shares ?? []) found.push(share?.ownerKey, ...keysOfLink(share?.link))
  } catch { /* not a list: nothing to compare with */ }
  last = { sources, found: found.filter((value) => typeof value === 'string' && value) }
  return last.found
}

module.exports = { SETTINGS_CLASSES, describeSetting, describeSettings, journalValue, secretsOf, settingClass }

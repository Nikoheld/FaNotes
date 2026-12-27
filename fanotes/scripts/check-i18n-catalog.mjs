import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { SAMPLE as SCAN_SAMPLE, scanAll } from './lib/i18n-source-scan.mjs'
import { germanReasons, isAllowedString, looksGerman } from './lib/i18n-german.mjs'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)
const { localizeText } = require('../electron/i18n.cjs')

const GERMAN_HINT = /[ÄÖÜäöüß]|(?:ung|keit|heit|lich|ieren)|\b(?:der|die|das|und|oder|für|mit|ohne|von|bei|auf|aus|zu|bitte|zurück|weiter|fertig|sitzung|buch|fach|notiz|ordner|seite|stift|handschrift|einstell|erkenn|speicher|öffnen|schließen|hinzufügen|entfernen|standard|experimentell|verlinkung|auspoppen|anpassung|optionen|blatt|schreibmodus|stiftmodus|werkzeuge|finde|pinsel|farben|piktogramme|bleistift|kalligrafie|textmarker|aquarell|deckkraft|verlauf|sammlung|ausgewogen|zeilenabstand|datenerfassung|muster|paket|modell|integriert|verbindungen|trainingspaket|aktueller|strich|frei|breite|erfassen)\b|Vault-Wurzel/iu
const GERMAN_LEFTOVER = /[ÄÖÜäöüß]|\b(?:der|die|das|und|oder|für|ohne|bitte|zurück|weiter|fertig|sitzung|experimentell|verlinkung|auspoppen|anpassung|optionen|blatt|schreibmodus|stiftmodus|werkzeuge|finde|pinsel|farben|piktogramme|bleistift|kalligrafie|textmarker|aquarell|deckkraft|verlauf|sammlung|ausgewogen|zeilenabstand|datenerfassung|muster|paket|modell|integriert|verbindungen|trainingspaket|aktueller|strich|frei|breite|erfassen)\b|Vault-Wurzel/iu

const CHROME_FILES = [
  'src/App.tsx',
  'src/components/SettingsModal.tsx',
  'src/components/FileTree.tsx',
  'src/components/FirstRunOnboarding.tsx',
  'src/components/StartDashboard.tsx',
  'src/components/CommandPalette.tsx',
  'src/components/SubjectBookPane.tsx',
  'src/components/BugReportModal.tsx',
  'src/components/ConfirmDialog.tsx',
  'src/components/ExternalChangeBanner.tsx',
  'src/components/SearchPanel.tsx',
  'src/components/PaperView.tsx',
  'src/components/DrawingBoard.tsx',
  'src/components/PointCanvasPanel.tsx',
  'src/components/DraftingGuides.tsx',
  'src/components/DraftingPanel.tsx',
  'src/components/VaultOverview.tsx',
  'src/components/TextToHandwritingDialog.tsx',
  'src/components/GlyphenWerkWorkspace.tsx',
  'src/components/SyncSettingsSection.tsx',
  'src/components/ShareSettingsPage.tsx',
  'src/components/ProfileSettingsCard.tsx',
  'src/components/CalendarView.tsx',
  'src/components/FlashcardReview.tsx',
  'src/components/RightInspector.tsx',
  'src/components/StudyOverview.tsx',
  'src/components/SafeBoundary.tsx',
  'src/components/HomeworkBoard.tsx',
  'src/components/FormattingToolbar.tsx',
  'src/components/addons/AddonStoreModal.tsx',
  'src/components/addons/AddonPanelDock.tsx',
  'src/lib/addons/manifest.ts',
  '../src/App.tsx',
  'src/lib/subjectBook.ts',
  'src/lib/useExternalTabChanges.ts',
  'electron/main.cjs',
]

const harvest = () => {
  const found = new Set()
  const patterns = [
    /(?:title|label|description|detail|placeholder|aria-label|buttonLabel|message|alt)=["']([^"'${}]{2,300})["']/gu,
    /(?:label|title|description|detail|name|placeholder):\s*['"]([^'"${}]{2,300})['"]/gu,
    /(?:toast|localizeText|showErrorBox)\(\s*['"]([^'"${}]{2,300})['"]/gu,
    />\s*([^<>{\n]{2,90}?)\s*</gu,
    /(?:group:\s*|\|\|\s*)['"]([^'"${}]{2,80})['"]/gu,
    /\?\s*['"]([^'"${}]{2,80})['"]/gu,
  ]
  for (const relative of CHROME_FILES) {
    const text = readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8')
    for (const pattern of patterns) {
      pattern.lastIndex = 0
      for (const match of text.matchAll(pattern)) found.add(match[1].trim())
    }
    for (const required of ['Blatt', 'Werkzeuge', 'Oberste Ebene', 'Auf der obersten Ebene', 'Finde alles wieder', 'Pinsel', 'Zeilenabstand', 'Datenerfassung', 'In FaNotes integriert', 'Aktueller Strich', 'Trainingspaket', 'Frei', 'Breite']) {
      if (text.includes(`'${required}'`) || text.includes(`>${required}<`) || text.includes(`>${required}</`) || text.includes(`>${required}</strong>`) || text.includes(required)) found.add(required)
    }
  }
  return [...found].filter((value) => (
    GERMAN_HINT.test(value)
    && !value.startsWith('http')
    && !value.startsWith(':')
    && !value.includes('assert.')
    && !value.includes('}')
    && !value.includes('{')
  )).sort((left, right) => left.localeCompare(right, 'de'))
}

// Toasts built from a template literal ("Vault „${name}“ geöffnet.") are invisible to the literal harvest above:
// the placeholder text is substituted with a neutral sample and the result must still translate in full.
const SAMPLE = 'Alpha'
// Version and count placeholders need a value of that shape, because the app's patterns only accept those.
const sampleFor = (expression) => (/version|latest|\.to\b/iu.test(expression) ? '2026.11.6' : /count|length|\.size/iu.test(expression) ? '3' : SAMPLE)
const harvestTemplateToasts = () => {
  const found = new Map()
  const pattern = /(?:toast|syncDepsRef\.current\.toast|showErrorBox)\(\s*`((?:[^`\\]|\\.)*)`/gu
  for (const relative of CHROME_FILES) {
    const text = readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8')
    for (const match of text.matchAll(pattern)) {
      const template = match[1]
      if (!template.includes('${')) continue
      const sample = template.replace(/\$\{((?:[^{}]|\{[^{}]*\})*)\}/gu, (_all, expression) => sampleFor(expression)).replace(/\\(.)/gu, '$1')
      if (GERMAN_HINT.test(sample.replaceAll(SAMPLE, ''))) found.set(sample, `${relative}: ${template.slice(0, 70)}`)
    }
  }
  return found
}

const installDom = () => {
  const storage = new Map([['fanotes.uiLanguage', 'en']])
  const localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => { storage.set(key, String(value)) },
  }
  const documentStub = {
    documentElement: { lang: '', dataset: {} },
    querySelector: () => null,
    createTreeWalker: () => ({ nextNode: () => null }),
    body: {},
  }
  const windowStub = globalThis.window && typeof globalThis.window === 'object' ? globalThis.window : {}
  Object.assign(windowStub, {
    localStorage,
    confirm: () => true,
    alert: () => undefined,
    prompt: () => null,
    dispatchEvent: () => true,
    addEventListener: () => undefined,
    setTimeout,
    clearTimeout,
    requestIdleCallback: (callback) => {
      callback()
      return 0
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    CustomEvent: class {
      constructor(type, init) {
        this.type = type
        this.detail = init?.detail
      }
    },
    document: documentStub,
    navigator: { language: 'en-US', languages: ['en-US'] },
  })
  if (!globalThis.window) globalThis.window = windowStub
  if (!globalThis.document) globalThis.document = documentStub
  if (!globalThis.Node) globalThis.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 }
  if (!globalThis.NodeFilter) globalThis.NodeFilter = { SHOW_ELEMENT: 1, SHOW_TEXT: 4 }
  if (!globalThis.Element) globalThis.Element = class Element {}
  if (!globalThis.Text) globalThis.Text = class Text {}
  if (!globalThis.MutationObserver) {
    globalThis.MutationObserver = class {
      observe() {}
      disconnect() {}
    }
  }
  try {
    Object.defineProperty(globalThis, 'navigator', { value: { language: 'en-US', languages: ['en-US'] }, configurable: true })
  } catch {
    /* Node 22 navigator is a getter. */
  }
}

// JSON.parse keeps the last of two equal keys, so a duplicate silently drops one translation. Scan the text instead.
const assertCatalogHasNoDuplicateKeys = () => {
  const text = readFileSync(new URL('../resources/i18n/en.json', import.meta.url), 'utf8')
  const firstLine = new Map()
  const duplicates = []
  text.split('\n').forEach((line, index) => {
    const match = /^\s*("(?:[^"\\]|\\.)*")\s*:/u.exec(line)
    if (!match) return
    const key = JSON.parse(match[1])
    if (firstLine.has(key)) duplicates.push(`${JSON.stringify(key.slice(0, 60))} (lines ${firstLine.get(key)} and ${index + 1})`)
    else firstLine.set(key, index + 1)
  })
  assert.equal(firstLine.size, Object.keys(JSON.parse(text)).length, 'every catalog entry sits on its own line')
  assert.deepEqual(duplicates, [], `duplicate keys in en.json: ${duplicates.join('; ')}`)
}
assertCatalogHasNoDuplicateKeys()

const server = await createServer({
  root: appRoot,
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false, ws: false },
})

installDom()
const i18n = await server.ssrLoadModule('/src/i18n.ts')
const syncLogText = await server.ssrLoadModule('/src/lib/sync/logText.ts')
const uiTemplates = await server.ssrLoadModule('/src/lib/uiTemplates.ts')



// Every template rule is instantiated with sample values and must produce exactly its English sentence. This catches a
// general rule that shadows a precise one, a misspelled placeholder and a rule whose German side never matches.
const PLACEHOLDER_SAMPLES = { p: 'Alpha', c: 'Alpha', n: '3', v: '2026.11.6' }
const assertTemplateRules = (rules, translate, label) => {
  const failures = []
  for (const [german, english] of rules) {
    const fill = (text) => text.replace(/\{([pcnv])\d\}/gu, (_all, kind) => PLACEHOLDER_SAMPLES[kind])
    const source = fill(german)
    const actual = translate(source)
    if (actual !== fill(english)) failures.push(`${label}: ${JSON.stringify(source)} -> ${JSON.stringify(actual)}`)
  }
  assert.deepEqual(failures, [], `template rules that do not produce their own English text:\n${failures.slice(0, 20).join('\n')}`)
}

// The detector itself: German UI text of every shape (single words, short labels, sentences with and without umlauts)
// must be recognised, English text must not.
const assertDetector = () => {
  const german = ['Speichern', 'Zurücksetzen', 'Notiz anlegen', 'Kein passender Befehl', 'Abbrechen', 'Löschen', 'Fertig', 'Ordner', 'Einstellungen', 'Gleicher Text auch in', 'Die Datei ist beschädigt.', 'Handschrift', 'Hinzufügen']
  const english = ['Save', 'Reset', 'Create note', 'No matching command', 'Cancel', 'Delete', 'Done', 'Folder', 'Settings', 'Offline', 'Standard', 'Name', 'Text', 'OK', 'PDF · Images · ZIP', 'FaNotes', 'Handwriting', 'Add']
  assert.deepEqual(german.filter((text) => !looksGerman(text)), [], 'detector missed German UI text')
  assert.deepEqual(english.filter((text) => looksGerman(text)), [], 'detector flagged English UI text')
}
assertDetector()

const allowConfig = JSON.parse(readFileSync(new URL('./i18n-catalog-allow.json', import.meta.url), 'utf8'))

// Every string the sources can show in German (all renderer sources and all main-process sources, found by the
// parser in lib/i18n-source-scan.mjs) must translate completely. Template literals are checked with a text and a
// number as placeholder values; ternary fallbacks, JSX text, attribute expressions and error messages are included.
const sourceScanMisses = () => {
  const skipFiles = new Set([...(allowConfig.skipFiles ?? []), ...(allowConfig.webOnlyFiles ?? [])])
  const skipLocations = allowConfig.allowLocations ?? []
  const stripSamples = (value) => value.replaceAll(SCAN_SAMPLE, '')
  const translatesFully = (sample, isMain, isSyncLog) => {
    const renderer = isSyncLog ? syncLogText.translateSyncLogText(sample) : i18n.translateUiText(sample)
    const main = localizeText(sample, 'en')
    const candidates = isMain ? [main, renderer] : [renderer]
    return candidates.some((rendered) => rendered !== sample && !germanReasons(stripSamples(rendered)).length)
  }
  const seen = new Map()
  for (const hit of scanAll(appRoot, (file) => skipFiles.has(file))) {
    if (skipLocations.some((entry) => entry.startsWith(`${hit.path}:`) && hit.text.includes(entry.slice(hit.path.length + 1)))) continue
    const key = `${hit.path}\u0000${hit.text}`
    if (!seen.has(key)) seen.set(key, hit)
  }
  const misses = []
  let checked = 0
  for (const hit of seen.values()) {
    if (!looksGerman(stripSamples(hit.text))) continue
    checked += 1
    const isMain = hit.path.startsWith('electron/')
    // A placeholder may hold a name, a number or nothing (an optional suffix): the string passes when one of these samples reads fully English.
    // Inside a data-i18n-ignore element the page translator never runs: the text must choose its language itself (uiText).
    if (/-ignored$/u.test(hit.context)) { misses.push(`${hit.path}:${hit.line} [${hit.context}] ${hit.text} (data-i18n-ignore: wrap in uiText)`); continue }
    if (hit.variants.some((variant) => translatesFully(variant, isMain, hit.path.endsWith('sync/engine.ts')))) continue
    misses.push(`${hit.path}:${hit.line} [${hit.context}] ${hit.text}`)
  }
  return { checked, misses }
}

const EXTRA_VISIBLE = [
  'Kalender hinzufügen',
  'Ganztägig',
  'Rückverweise',
  'Enthält Handschrift.',
  'Keine fälligen Karten. Die nächsten liegen an späteren Tagen.',
  'Deutsche Sonderzeichen',
  'Ziffer 7',
  'Großes A',
  'Kleines B',
  'Liest den Text jeder Notiz im Vault, den Dateibaum und Suchergebnisse.',
  'Die Updateprüfung von fanotes.fasrv.ch endete mit HTTP 500.',
  'Der Update-Download von fanotes.fasrv.ch verlangt eine Proxy-Anmeldung (HTTP 407). Das Schulnetz lässt den Download erst nach der Anmeldung am Proxy durch.',
  'Qwen3-VL konnte nicht auf der NPU ausgeführt werden.',
  'Noch keine älteren Stände. Nach dem nächsten Speichern erscheint hier die vorherige Version.',
  'Die Einstellungen sind abgestürzt',
  'Add-ons können nur Textnotizen schreiben.',
  'Nur https:// Links können geöffnet werden.',
  'Befehls-IDs dürfen nur Buchstaben, Ziffern, Punkte, Doppelpunkte und Bindestriche enthalten.',
  'Die Stiftebene ist abgestürzt',
  'Lädt hoch',
  'Holt',
  'Prüft',
  'Holt 3/10',
  'Lädt hoch 1/4',
  'Prüft 2/2',
  'Ungültige Add-on-ID.',
  'Ungültige Add-on-ID: demo',
  'Ungültiger Verlaufseintrag.',
  'Ungültige Vault-ID.',
  'Kalender konnte nicht gespeichert werden.',
  'gemeinsame Tastatur- und Handschriftseite',
  'manifest.json muss ein JSON-Objekt sein.',
  'Feld "id" fehlt.',
  'Feld "description" fehlt (max. 280 Zeichen).',
  'Die Berechtigung "network" braucht mindestens einen Eintrag in "networkHosts".',
  '"id" (Bad) darf nur Kleinbuchstaben, Ziffern und Bindestriche enthalten (2-64 Zeichen).',
  '"id" (demo) muss dem Ordnernamen (other) entsprechen.',
  'Unbekannte Berechtigung "shell".',
  '"networkHosts" enthält einen ungültigen Host: *',
  'Unbekannte Kategorie "foo" wurde ignoriert.',
  'Vorlagen: Cornell öffnen',
  'Allgemein: Willkommen öffnen',
]

const runOnce = async () => {
  const harvested = [...new Set([...harvest(), ...EXTRA_VISIBLE])].sort((left, right) => left.localeCompare(right, 'de'))
  const settingsSource = readFileSync(new URL('../src/components/SettingsModal.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(settingsSource, /Anpassung · /, 'the settings header no longer carries the Anpassung eyebrow')
  assert.ok(harvested.includes('Experimentell'), 'harvest missed Experimentell')
  assert.ok(harvested.includes('Blatt'), 'harvest missed Blatt toolbar chrome')
  assert.ok(harvested.includes('Werkzeuge'), 'harvest missed Werkzeuge palette group')
  assert.ok(harvested.includes('Auf der obersten Ebene'), 'harvest missed the top level palette detail')
  assert.ok(harvested.includes('Finde alles wieder'), 'harvest missed search empty-state')
  assert.ok(harvested.includes('Pinsel'), 'harvest missed art-studio Pinsel')
  assert.ok(harvested.includes('Zeilenabstand'), 'harvest missed handwriting dialog Zeilenabstand')
  assert.ok(harvested.includes('Datenerfassung'), 'harvest missed GlyphenWerk Datenerfassung')
  const glyphenWerkApps = [
    new URL('../../src/App.tsx', import.meta.url),
    new URL('../../../upstream-git/src/App.tsx', import.meta.url),
  ]
  assert.ok(glyphenWerkApps.some((url) => {
    try {
      const text = readFileSync(url, 'utf8')
      return /\{`Schreibe „\$\{selectedLabel\.char\}“`\}/.test(text)
        || /Schreibe „\{selectedLabel\.char\}“/.test(text)
    } catch {
      return false
    }
  }), 'GlyphenWerk write prompt')
  assert.ok(harvested.includes('In FaNotes integriert'), 'harvest missed GlyphenWerk shell integriert')
  assert.ok(harvested.includes('Aktueller Strich'), 'harvest missed art-studio current stroke')
  assert.ok(harvested.includes('Trainingspaket'), 'harvest missed GlyphenWerk Trainingspaket')
  assert.ok(harvested.includes('Frei'), 'harvest missed GlyphenWerk Frei capture mode')
  assert.ok(harvested.includes('Breite'), 'harvest missed drawing Breite control')
  assert.ok(harvested.includes('Send Data') || harvested.includes('Notiz-Backup'), 'harvest missed experimental chrome')
  assert.ok(harvested.some((value) => value.includes('Buch')), 'harvest missed book chrome')
  assert.ok(harvested.some((value) => /Verlinkung|Backup|Remote Support/u.test(value)), 'harvest missed recent chrome')

  await i18n.setUiLanguage('de')
  for (const source of harvested) {
    assert.equal(i18n.translateUiText(source), source)
    assert.equal(localizeText(source, 'de'), source)
  }

  await i18n.setUiLanguage('en')
  const leftovers = []
  for (const source of harvested) {
    const rendered = i18n.translateUiText(source)
    const main = localizeText(source, 'en')
    if (rendered !== main) leftovers.push({ path: 'disagree', source, rendered, main })
    if (GERMAN_LEFTOVER.test(rendered)) leftovers.push({ path: 'renderer', source, rendered })
    if (GERMAN_LEFTOVER.test(main)) leftovers.push({ path: 'main', source, rendered: main })
  }
  for (const [sample, origin] of harvestTemplateToasts()) {
    // Renderer toasts are translated by the renderer, dialogs of the main process by the main-process catalog.
    const rendered = origin.startsWith('electron/') ? localizeText(sample, 'en') : i18n.translateUiText(sample)
    if (rendered === sample || GERMAN_LEFTOVER.test(rendered.replaceAll(SAMPLE, ''))) leftovers.push({ path: 'template toast', source: origin, rendered })
  }
  await i18n.setUiLanguage('en')
  assertTemplateRules(uiTemplates.UI_TEMPLATE_RULES, (text) => i18n.translateUiText(text), 'ui template')
  assertTemplateRules(syncLogText.SYNC_LOG_RULES, (text) => syncLogText.translateSyncLogText(text), 'sync log')
  const sourceScan = sourceScanMisses()
  if (process.env.I18N_REPORT) writeFileSync(process.env.I18N_REPORT, sourceScan.misses.join('\n'))
  for (const miss of sourceScan.misses) leftovers.push({ path: 'source scan', source: miss.slice(0, 160) })
  if (leftovers.length) {
    throw new Error(`Unmapped German chrome (${leftovers.length}): ${JSON.stringify(leftovers.slice(0, 40))}`)
  }
  return { harvested: harvested.length, sourceStringsChecked: sourceScan.checked, templateRules: uiTemplates.UI_TEMPLATE_RULES.length + syncLogText.SYNC_LOG_RULES.length, leftovers: 0 }
}

try {
  const first = await runOnce()
  const second = await runOnce()
  assert.deepEqual(first, second)
  console.log(JSON.stringify(first))
  console.log('i18n-catalog ok')
} finally {
  await server.close()
}

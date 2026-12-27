'use strict'

const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const drawing = fs.readFileSync(path.join(root, 'src', 'components', 'DrawingBoard.tsx'), 'utf8')
const app = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8')
const tree = fs.readFileSync(path.join(root, 'src', 'components', 'FileTree.tsx'), 'utf8')
const settings = fs.readFileSync(path.join(root, 'src', 'components', 'SettingsModal.tsx'), 'utf8')
const styles = fs.readFileSync(path.join(root, 'src', 'styles.css'), 'utf8')

// What the sidebar tree is given: the object of handlers that is spread into <FileTree>.
const treeHandlers = /const treeHandlers = useStableHandlers\(\{([\s\S]*?)\n  \} satisfies Partial<FileTreeProps>\)/u.exec(app)?.[1] ?? ''

const requirements = [
  [app, '<FileTree\n                {...treeHandlers}', 'Seitenleiste bekommt ihre Aktionen'],
  [drawing, "type ArtStudioTab = 'brushes' | 'colors' | 'symbols'", 'drei eindeutige Zeichenstudio-Bereiche'],
  [drawing, 'role="tablist" aria-label="Bereiche des Zeichenstudios"', 'zugängliche Zeichenstudio-Navigation'],
  [drawing, "artStudioTab === 'brushes' && <section", 'nur der gewählte Pinselbereich wird dargestellt'],
  [drawing, "artStudioTab === 'colors' && <section", 'nur der gewählte Farbbereich wird dargestellt'],
  [drawing, "artStudioTab === 'symbols' && <section", 'nur der gewählte Piktogrammbereich wird dargestellt'],
  [app, 'className="editor-more-menu" role="menu"', 'gruppiertes Notizmenü'],
  [app, "view: 'Ansicht'", 'Ansichtsgruppe im Notizmenü'],
  [app, "file: 'Datei'", 'Dateigruppe im Notizmenü'],
  [app, 'aria-haspopup="menu" aria-expanded={editorMenuOpen}', 'semantischer Menüschalter'],
  [tree, 'className="file-tree__menu-head"', 'Kontextmenü mit erkennbarem Objektkopf'],
  [settings, "label: 'Schreiben & Arbeitsbereich'", 'kompakte Einstellungsgruppe für Schreiben und Arbeitsbereich'],
  [settings, "label: 'Sync & Verbindungen'", 'kompakte Einstellungsgruppe für Sync'],
  [settings, "label: 'Konto & Daten'", 'kompakte Einstellungsgruppe für Konto und Daten'],
  [settings, "label: 'App'", 'kompakte Einstellungsgruppe für die App'],
  [tree, 'file-tree__menu-label">Erstellen', 'Erstellen-Gruppe im Ordner-Menü'],
  [tree, 'file-tree__menu-label">Verwalten', 'Verwalten-Gruppe im Datei-Menü'],
  [tree, "renderDisclosure('share'", 'Teilen im Datei- und Ordner-Menü'],
  [treeHandlers, '\n    onShare: shareVaultEntry,', 'Seitenleiste teilt die gewählte Notiz oder den Ordner'],
  [settings, 'placeholder="Einstellungen suchen"', 'durchsuchbares Einstellungsmenü'],
  [settings, 'className="settings-search-results" aria-live="polite"', 'zugängliche Einstellungssuche'],
  [settings, 'id="settings-onenote"', 'direkt anspringbarer OneNote-Import'],
  [styles, '@keyframes editor-menu-in', 'ruhige Menüanimation'],
  [styles, '@media (prefers-reduced-motion: reduce)', 'respektierte reduzierte Bewegung'],
]

for (const [source, needle, label] of requirements) {
  if (!source.includes(needle)) throw new Error(`Menüprüfung fehlgeschlagen: ${label}.`)
}

const tabs = drawing.match(/role="tab" id="lw-art-tab-/gu) ?? []
if (tabs.length !== 3) throw new Error(`Das Zeichenstudio besitzt ${tabs.length} statt 3 Tabs.`)

const preservedSettings = [
  'Farbschema', 'Arbeitsflächen-Design', 'Akzentfarbe', 'Zweite Akzentfarbe',
  'Kompakte Oberfläche', 'Glas-Effekte', 'Oberflächen-Schrift', 'Editor-Schrift',
  'Editor-Schriftgröße', 'AI-Vorschau-Schriftgröße', 'Zeilenhöhe',
  'Lesbare Zeilenlänge', 'Maximale Inhaltsbreite', 'Zeilennummern',
  'Rechtschreibprüfung', 'Papier',
  'Stiftfarbe', 'Stiftbreite', 'Druckempfindlichkeit', 'Strichglättung',
  'Durchkritzel-Empfindlichkeit', 'Erkennungsmodus', 'Textsprache',
  'Lokales Kontextlernen', 'Unsichtbarer Suchindex', 'Zeichnung nach Einfügen behalten',
  'Automatisch speichern', 'Standardordner', 'Datumsformat',
  'Automatisch nach Updates suchen', 'Updates automatisch herunterladen',
  'Automatisch installieren', 'Bewegung reduzieren', 'Seitenleiste',
  'Breite der Gliederung',
]
// Two switches without any effect: there is no status bar, and the outline opens and closes from the note menu alone.
for (const key of ['showWordCount', 'showOutline']) {
  if (settings.includes(`checked={settings.${key}}`)) throw new Error(`Die wirkungslose Einstellung ${key} steht wieder da.`)
}
if (/inspectorVisible && settings\.showOutline/u.test(app)) throw new Error('„Gliederung anzeigen“ im Notizmenü kann wieder ohne Wirkung sein.')
for (const title of preservedSettings) {
  if (!settings.includes(`title="${title}"`)) throw new Error(`Die vorhandene Einstellung „${title}“ fehlt.`)
}

// FN-90: no row that cannot be changed, the accent colour once, the running logs beside the other diagnostics switches.
if (/<SettingRow title="Live-Ansicht"/u.test(settings)) throw new Error('Die feste Zeile „Live-Ansicht“ steht wieder in den Einstellungen.')
if (!/aria-label="Eigene Akzentfarbe"[^\n]*className=\{ACCENTS\.includes\(settings\.accent\) \? '' : 'is-custom'\}/u.test(settings) || !styles.includes('.color-swatches input:not(.is-custom)')) {
  throw new Error('Die freie Akzentfarbe zeigt die gewählte Farbe ein zweites Mal.')
}
if (!/\.color-swatches input\.is-custom \{[^}]*outline: 2px solid/u.test(styles) || !/\.color-swatches input\[type="color"\]::-webkit-color-swatch-wrapper \{ padding: 0; \}/u.test(styles)) {
  throw new Error('Die gewählte freie Akzentfarbe hat keinen Ring oder füllt ihren Kreis nicht.')
}
const sendDataPage = settings.slice(settings.indexOf("{active === 'senddata' && !isWeb"), settings.indexOf('<AuditSettingsSection'))
if (!sendDataPage.includes('<DiagnosticsCard') || !sendDataPage.includes('{sendDataRow}') || !settings.includes('{isWeb && sendDataRow}')) {
  throw new Error('„Laufende Logs senden“ steht nicht bei den anderen Diagnose-Schaltern.')
}
if (!/item\.target === 'settings-send-data' \? \{ \.\.\.item, detail: 'Daten senden', section: 'senddata'/u.test(settings)) {
  throw new Error('Die Einstellungssuche öffnet für „Laufende Logs senden“ die falsche Seite.')
}

const settingTargets = settings.match(/id="settings-[a-z-]+"/gu) ?? []
if (settingTargets.length < 16) throw new Error(`Das Einstellungsmenü hat nur ${settingTargets.length} direkt anspringbare Bereiche.`)

if (settings.includes("label: 'FaNotes & System'") || settings.includes("sections: ['sync', 'share', 'addons', 'updates', 'accessibility', 'experimental', 'advanced']")) {
  throw new Error('Die alte Sammelgruppe FaNotes & System ist noch vorhanden.')
}

const sliceBetween = (start, end) => {
  const from = settings.indexOf(start)
  const to = end ? settings.indexOf(end, from + start.length) : settings.length
  if (from < 0 || to < 0 || to <= from) throw new Error(`Abschnitt ${start} fehlt.`)
  return settings.slice(from, to)
}
const drawingPage = sliceBetween("active === 'drawing'", "active === 'files'")
const filesPage = sliceBetween("active === 'files'", "active === 'sync'")
const syncPage = sliceBetween("active === 'sync'", "active === 'mcp'")
const syncSection = fs.readFileSync(path.join(root, 'src', 'components', 'SyncSettingsSection.tsx'), 'utf8')
const updatesPage = sliceBetween("active === 'updates'", "active === 'accessibility'")
const experimentalPage = sliceBetween("active === 'experimental'", "active === 'advanced'")
const advancedPage = sliceBetween("active === 'advanced'", '')
if (!drawingPage.includes('id="settings-enhanced-math"') || !drawingPage.includes('id="settings-qwen-vision"') || !drawingPage.includes('Präzises Formelmodell') || !drawingPage.includes('Qwen3-VL')) {
  throw new Error('Die Handschriftmodelle fehlen auf der Stift-Seite.')
}
if (drawingPage.includes('App-Daten zurücksetzen') || drawingPage.includes('id="settings-css"') || drawingPage.includes('id="settings-reset"')) {
  throw new Error('Die Stift-Seite enthält App-Daten oder eigenes CSS.')
}
if (advancedPage.includes('id="settings-enhanced-math"') || advancedPage.includes('id="settings-qwen-vision"') || advancedPage.includes('Präzises Formelmodell') || advancedPage.includes('Qwen3-VL')) {
  throw new Error('Die Erweitert-Seite zeigt noch Handschriftmodelle.')
}
if (!advancedPage.includes('id="settings-css"') || !advancedPage.includes('id="settings-reset"') || !advancedPage.includes('App-Daten zurücksetzen') || !advancedPage.includes('Eigenes CSS') || !advancedPage.includes('id="settings-bug-report"')) {
  throw new Error('Die Erweitert-Seite enthält nicht mehr CSS, Zurücksetzen und Fehler melden.')
}
if (!filesPage.includes('id="settings-backup"') || !filesPage.includes('id="settings-note-backup"') || !filesPage.includes('Server-Backup') || !filesPage.includes('Notiz-Backup') || !filesPage.includes('Experimentell') || !filesPage.includes('Standard aus')) {
  throw new Error('Beide Backups liegen nicht auf der Dateien-Seite.')
}
if (experimentalPage.includes('id="settings-note-backup"') || experimentalPage.includes('title="Notiz-Backup"')) {
  throw new Error('Notiz-Backup liegt noch unter Experimentell.')
}
if (!syncPage.includes('SyncSettingsSection') || /active === 'profile'/u.test(settings) || !syncSection.includes('<ProfileSettingsCard')) {
  throw new Error('Konto, Sync und Profil sind nicht eine Seite.')
}
if (updatesPage.includes('id="settings-bug-report"') || updatesPage.includes('Fehler melden')) {
  throw new Error('Fehler melden liegt noch zwischen Update-Status und Automatisierung.')
}
const updateStatus = updatesPage.indexOf('update-hero')
const updateAutomation = updatesPage.indexOf('id="settings-update-automation"')
if (updateStatus < 0 || updateAutomation < updateStatus) throw new Error('Die Update-Automatisierung folgt nicht auf den Update-Status.')
const searchTargets = [
  ["label: 'Handschrift zu Text', detail: 'Experimentell', section: 'experimental', target: 'settings-experimental'"],
  ["label: 'Freigaben', detail: 'Teilen', section: 'share', target: 'settings-share'"],
  ["label: 'Öffentliche Aktivitätsübersicht', detail: 'Konto & Sync', section: 'sync', target: 'settings-profile'"],
  ["label: 'Präzises Formelmodell', detail: 'Stift & Erkennung', section: 'drawing', target: 'settings-enhanced-math'"],
  ["label: 'Empfohlen: Qwen3-VL Texterkennung (Intel NPU)', detail: 'Stift & Erkennung', section: 'drawing', target: 'settings-qwen-vision'"],
  ["label: 'Microsoft OneNote importieren', detail: 'Dateien & Vault', section: 'files', target: 'settings-onenote'"],
  ["label: 'Notiz-Backup', detail: 'Dateien & Vault', section: 'files', target: 'settings-note-backup'"],
  ["label: 'Stable-, Beta- oder Nightly-Kanal', detail: 'Updates', section: 'updates', target: 'settings-update-channel'"],
  ["label: 'Fehler melden', detail: 'Erweitert', section: 'advanced', target: 'settings-bug-report'"],
  ["label: 'App-Daten zurücksetzen', detail: 'Erweitert', section: 'advanced', target: 'settings-reset'"],
]
for (const needle of searchTargets) {
  if (!settings.includes(needle)) throw new Error(`Suchziel fehlt: ${needle}`)
}
if (settings.includes('Anpassung · ')) throw new Error('Der Anpassung-Titel mit Optionszahl ist zurück im Einstellungskopf.')

console.log(`Menüprüfung erfolgreich: Notizmenü, Datei-Kontextmenü, Zeichenstudio und ${preservedSettings.length} vorhandene Einstellungen sind gruppiert, durchsuchbar, zugänglich und responsiv.`)
console.log('Gruppen Schreiben & Arbeitsbereich|Sync & Verbindungen|Konto & Daten|App')
console.log('Sammelgruppe FaNotes & System fehlt')

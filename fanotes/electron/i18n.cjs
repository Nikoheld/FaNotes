'use strict'

// Per language state: 'en' (with the rule helpers below) and the plain German -> target catalogs 'fr' and 'it'.
const catalogs = Object.create(null)
let englishCatalogState = null
const TRANSLATED_LANGUAGES = ['en', 'fr', 'it']

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
// Text that carries any of these is a composed label ("A · B"), a sentence or a list: fragments may be replaced.
const COMPOSED_TEXT = /[·–—:;,()|/]|\s-\s|[.!?]\s/u

// Core file operations must remain available even when a package is damaged or
// an old delta update omitted the full localization catalog. The complete
// catalog is still loaded lazily during normal operation; these few entries are
// only the fail-safe needed by the main process before it can show/recover from
// that packaging problem.
const CORE_ENGLISH_CATALOG = Object.freeze(Object.assign(Object.create(null), {
  'Unbenannte Notiz': 'Untitled note',
  'Neuer Ordner': 'New folder',
  'FaNotes konnte nicht gestartet werden': 'FaNotes failed to start',
}))

function loadEnglishCatalog() {
  // electron/i18n-en.json sits in the same directory as this file. The Windows
  // packager includes that directory and has been dropping resources/i18n.
  const candidates = ['./i18n-en.json', '../resources/i18n/en.json']
  let lastError = null
  for (const candidate of candidates) {
    try {
      const loaded = require(candidate)
      if (!loaded || typeof loaded !== 'object' || Array.isArray(loaded)) {
        throw new TypeError('The English localization catalog is not an object.')
      }
      return Object.freeze(Object.assign(Object.create(null), CORE_ENGLISH_CATALOG, loaded))
    } catch (error) {
      lastError = error
    }
  }
  // Do not turn a missing translation asset into a vault I/O failure. This is
  // intentionally a narrow fallback rather than a silent replacement for the
  // complete catalog, so packaging checks still catch the missing resource.
  console.warn('FaNotes: Englischer Übersetzungskatalog fehlt; Kern-Fallback aktiv:', lastError?.message ?? lastError)
  return CORE_ENGLISH_CATALOG
}

// Whole-string-only entries: too short or too common to replace inside longer text.
const EXACT_ONLY_REPLACEMENTS = new Set(['Frei', 'Breite', 'Pinsel', 'Farben', 'Strich', 'gespeichert', 'werden', 'Holt', 'Kopie', 'Textfeld'])

function translateComposedChrome(source) {
  const syncing = /^(Holt|Lädt hoch|Prüft) (\d+)\/(\d+)$/u.exec(source)
  if (syncing) {
    const phase = syncing[1] === 'Holt' ? 'Fetching' : syncing[1] === 'Lädt hoch' ? 'Uploading' : 'Checking'
    return `${phase} ${syncing[2]}/${syncing[3]}`
  }
  const idShape = /^"id" \((.+)\) darf nur Kleinbuchstaben, Ziffern und Bindestriche enthalten \(2-64 Zeichen\)\.$/u.exec(source)
  if (idShape) return `"id" (${idShape[1]}) may only contain lowercase letters, digits, and hyphens (2-64 characters).`
  const idFolder = /^"id" \((.+)\) muss dem Ordnernamen \((.+)\) entsprechen\.$/u.exec(source)
  if (idFolder) return `"id" (${idFolder[1]}) must match the folder name (${idFolder[2]}).`
  const versionShape = /^"version" \((.+)\) muss wie 1\.0\.0 aufgebaut sein\.$/u.exec(source)
  if (versionShape) return `"version" (${versionShape[1]}) must look like 1.0.0.`
  const api = /^"api" (\S+) wird nicht unterstützt \(diese FaNotes-Version spricht API (\d+)\)\.$/u.exec(source)
  if (api) return `"api" ${api[1]} is not supported (this FaNotes version speaks API ${api[2]}).`
  const permission = /^Unbekannte Berechtigung "(.+)"\.$/u.exec(source)
  if (permission) return `Unknown permission "${permission[1]}".`
  const host = /^"networkHosts" enthält einen ungültigen Host: (.+)$/u.exec(source)
  if (host) return `"networkHosts" contains an invalid host: ${host[1]}`
  const category = /^Unbekannte Kategorie "(.+)" wurde ignoriert\.$/u.exec(source)
  if (category) return `Unknown category "${category[1]}" was ignored.`
  const mainFile = /^"main" muss (\S+) sein; andere Einstiegsdateien werden nicht geladen\.$/u.exec(source)
  if (mainFile) return `"main" must be ${mainFile[1]}; other entry files are not loaded.`
  const icon = /^"icon" muss (\S+) sein\.$/u.exec(source)
  if (icon) return `"icon" must be ${icon[1]}.`
  const addonId = /^Ungültige Add-on-ID: (.+)$/u.exec(source)
  if (addonId) return `Invalid add-on ID: ${addonId[1]}`
  return null
}

function translateUpdateDiagnosis(source) {
  const phaseName = (label) => (label === 'Die Updateprüfung' ? 'The update check' : 'The update download')
  const redirected = /^(Die Updateprüfung|Der Update-Download) von (\S+) wurde mit HTTP (\d+) umgeleitet(?: nach (\S+))?(?: \(„([^”]*)“\))?\. So blockiert oft ein Schul-WLAN oder eine Anmeldeseite den Update-Server\.$/u.exec(source)
  if (redirected) {
    const via = redirected[4] ? ` to ${redirected[4]}` : ''
    const title = redirected[5] ? ` (“${redirected[5]}”)` : ''
    return `${phaseName(redirected[1])} from ${redirected[2]} was redirected with HTTP ${redirected[3]}${via}${title}. A school Wi-Fi network or a sign-in page often blocks the update server this way.`
  }
  const proxy = /^(Die Updateprüfung|Der Update-Download) von (\S+) verlangt eine Proxy-Anmeldung \(HTTP (\d+)\)\. Das Schulnetz lässt den Download erst nach der Anmeldung am Proxy durch\.$/u.exec(source)
  if (proxy) return `${phaseName(proxy[1])} from ${proxy[2]} requires a proxy sign-in (HTTP ${proxy[3]}). The school network allows the download only after you sign in to the proxy.`
  const blocked = /^(Die Updateprüfung|Der Update-Download) von (\S+) wurde mit HTTP (\d+) abgewiesen(?: \(„([^”]*)“\))?\.(?: Ein Schul- oder Netzfilter blockiert (\S+)\.)?$/u.exec(source)
  if (blocked) {
    const title = blocked[4] ? ` (“${blocked[4]}”)` : ''
    const filter = blocked[5] ? ` A school or network filter is blocking ${blocked[5]}.` : ''
    return `${phaseName(blocked[1])} from ${blocked[2]} was rejected with HTTP ${blocked[3]}${title}.${filter}`
  }
  if (source === 'GitHub hat zu viele Anfragen gemeldet. FaNotes versucht es später erneut.') return 'GitHub reported too many requests. FaNotes will try again later.'
  const htmlPage = /^(Die Updateprüfung|Der Update-Download) von (\S+) lieferte HTTP (\d+) als HTML-Seite(?: „([^”]*)“)?\. Das Schul-WLAN hat die Updatedatei durch eine Sperr- oder Anmeldeseite ersetzt\.$/u.exec(source)
  if (htmlPage) {
    const title = htmlPage[4] ? ` “${htmlPage[4]}”` : ''
    return `${phaseName(htmlPage[1])} from ${htmlPage[2]} returned HTTP ${htmlPage[3]} as an HTML page${title}. The school Wi-Fi replaced the update file with a block or sign-in page.`
  }
  const httpEnd = /^(Die Updateprüfung|Der Update-Download) von (\S+) endete mit HTTP (\d+)\.$/u.exec(source)
  if (httpEnd) return `${phaseName(httpEnd[1])} from ${httpEnd[2]} ended with HTTP ${httpEnd[3]}.`
  const replaced = /^Statt der Update-Datei von (\S+) kam eine HTML-Seite(?: „([^”]*)“)?\. Ein Schul-WLAN oder Filter hat die Antwort ersetzt\.$/u.exec(source)
  if (replaced) {
    const title = replaced[2] ? ` “${replaced[2]}”` : ''
    return `Instead of the update file from ${replaced[1]}, an HTML page arrived${title}. A school Wi-Fi network or filter replaced the response.`
  }
  const tls = /^Die HTTPS-Verbindung zu (\S+) scheiterte \(([^)]+)\)\. Ein Schul-Proxy prüft den Datenverkehr und tauscht das Zertifikat — FaNotes bricht das zum Schutz ab\.$/u.exec(source)
  if (tls) return `The HTTPS connection to ${tls[1]} failed (${tls[2]}). A school proxy inspects the traffic and substitutes the certificate — FaNotes stops it for protection.`
  const dnsHijack = /^(\S+) zeigt auf (\S+) \(lokales Netz\) statt auf den FaNotes-Server\. Das Schul-WLAN fängt den Namen ab\.$/u.exec(source)
  if (dnsHijack) return `${dnsHijack[1]} points to ${dnsHijack[2]} (local network) instead of the FaNotes server. The school Wi-Fi is intercepting the name.`
  const dns = /^Der Name (\S+) ließ sich nicht auflösen \(([^)]+)\)\. Das Schul-WLAN filtert oder unterdrückt die Namensauflösung für den Update-Server\.$/u.exec(source)
  if (dns) return `The name ${dns[1]} could not be resolved (${dns[2]}). The school Wi-Fi is filtering or suppressing name resolution for the update server.`
  const connection = /^Die Verbindung zu (\S+) wurde abgebrochen \(([^)]+)\)\. Eine Firewall oder ein Filter des Schulnetzes lässt den Update-Server nicht durch\.$/u.exec(source)
  if (connection) return `The connection to ${connection[1]} was interrupted (${connection[2]}). A firewall or school-network filter is not letting the update server through.`
  const timeout = /^(Die Updateprüfung|Der Update-Download) von (\S+) hat nicht geantwortet\. Das Schulnetz kann große Downloads oder unbekannte Ziele still verwerfen\.$/u.exec(source)
  if (timeout) return `${phaseName(timeout[1])} from ${timeout[2]} did not respond. The school network can silently drop large downloads or unknown destinations.`
  const proxyStatus = /^HTTP (\d+) \(Proxy-Anmeldung\)$/u.exec(source)
  if (proxyStatus) return `HTTP ${proxyStatus[1]} (proxy sign-in)`
  const contentFilter = /^HTTP (\d+) \(Inhaltsfilter\)$/u.exec(source)
  if (contentFilter) return `HTTP ${contentFilter[1]} (content filter)`
  const filterPage = /^Filterseite „([^”]*)“$/u.exec(source)
  if (filterPage) return `Filter page “${filterPage[1]}”`
  return null
}

// Fixed labels of the drawing/handwriting UI that have no catalog entry of their own.
const EXACT_UNITS = new Map([
  ['Finde alles wieder', 'Find everything again'],
  ['Pinsel', 'Brush'],
  ['Farben', 'Colors'],
  ['Piktogramme', 'Pictograms'],
  ['Bleistift', 'Pencil'],
  ['Kalligrafie', 'Calligraphy'],
  ['Textmarker', 'Highlighter'],
  ['Aquarell', 'Watercolor'],
  ['Fineliner: klar & präzise', 'Fineliner: clear & precise'],
  ['Bleistift: weich texturiert', 'Pencil: softly textured'],
  ['Marker: satt & gleichmässig', 'Marker: bold & even'],
  ['Pinsel: dynamischer Druck', 'Brush: dynamic pressure'],
  ['Kalligrafie: schräge Breitfeder', 'Calligraphy: angled broad nib'],
  ['Textmarker: transparent', 'Highlighter: transparent'],
  ['Aquarell: lasierende Kanten', 'Watercolor: glazing edges'],
  ['Spray: feine Partikel', 'Spray: fine particles'],
  ['Breite', 'Width'],
  ['Deckkraft', 'Opacity'],
  ['Aktueller Strich', 'Current stroke'],
  ['Strich', 'Stroke'],
  ['1 Strich', '1 stroke'],
  ['Zeilenabstand', 'Line spacing'],
  ['Datenerfassung', 'Data capture'],
  ['Frei', 'Free'],
  ['Ausgewogen', 'Balanced'],
  ['Sammlung', 'Collection'],
  ['Erkennung testen', 'Test recognition'],
  ['In FaNotes integriert', 'Built into FaNotes'],
  ['Training & Modell', 'Training & model'],
  ['Training &amp; Modell', 'Training & model'],
  ['Trainingspaket', 'Training package'],
  ['Was steckt im Paket?', 'What is in the package?'],
  ['Zeichenstudio', 'Art studio'],
])

function applyEnglishUnits(source) {
  const exact = EXACT_UNITS.get(source)
  if (exact !== undefined) return exact
  const composed = translateComposedChrome(source)
  if (composed) return composed
  const generalOpen = /^Allgemein: (.+) öffnen$/u.exec(source)
  if (generalOpen) return `General: open ${generalOpen[1]}`
  const openNamed = /^(.+): (.+) öffnen$/u.exec(source)
  if (openNamed) return `${openNamed[1]}: open ${openNamed[2]}`
  const updateMessage = translateUpdateDiagnosis(source)
  if (updateMessage) return updateMessage
  if (/^\d+ Striche$/u.test(source)) return source.replace('Striche', 'strokes')
  if (/^\d+ Werkzeuge$/u.test(source)) return source.replace('Werkzeuge', 'Tools')
  const inHistory = /^(\d+) im Verlauf$/u.exec(source)
  if (inHistory) return `${Number(inHistory[1])} in history`
  const glyphenwerkStatus = /^GlyphenWerk · (.+)$/u.exec(source)
  if (glyphenwerkStatus) {
    const label = glyphenwerkStatus[1]
    const view = applyEnglishUnits(label)
    return `GlyphenWerk · ${view ?? catalog()[label] ?? label}`
  }
  if (source === 'Schreibe „') return 'Write “'
  const writeGlyph = /^Schreibe „(.+)“$/u.exec(source)
  if (writeGlyph) return `Write “${writeGlyph[1]}”`
  const namedColor = /^Farbe (.+)$/u.exec(source)
  if (namedColor) return `Color ${namedColor[1]}`
  const artColor = /^Zeichenfarbe (.+)$/u.exec(source)
  if (artColor) return `Drawing color ${artColor[1]}`
  const specialInk = /^(.+) Spezialtinte$/u.exec(source)
  if (specialInk) return `${catalog()[specialInk[1]] ?? specialInk[1]} special ink`
  const insertNamed = /^(.+) einfügen$/u.exec(source)
  if (insertNamed) return `Insert ${catalog()[insertNamed[1]] ?? insertNamed[1]}`
  const tthPreview = /^(\d+) Zeichen · (\d+) Zeilen · (\d+) Verbindungen$/u.exec(source)
  if (tthPreview) {
    const glyphs = Number(tthPreview[1])
    const lines = Number(tthPreview[2])
    const joins = Number(tthPreview[3])
    return `${glyphs} ${glyphs === 1 ? 'character' : 'characters'} · ${lines} ${lines === 1 ? 'line' : 'lines'} · ${joins} ${joins === 1 ? 'connection' : 'connections'}`
  }
  const patternCount = /^(\d+) Muster$/u.exec(source)
  if (patternCount) {
    const count = Number(patternCount[1])
    return `${count} ${count === 1 ? 'pattern' : 'patterns'}`
  }
  const activeSamples = /^(\d+) Beispiele direkt in FaNotes aktiv$/u.exec(source)
  if (activeSamples) {
    const count = Number(activeSamples[1])
    return `${count} ${count === 1 ? 'sample' : 'samples'} active directly in FaNotes`
  }
  return null
}

// Same rule as src/i18n.ts: whole-word fragment replacement, and only when the
// text between the matches carries no German words (otherwise stay German).
const GERMAN_HINT = /[ÄÖÜäöüß]|(?<![\p{L}\p{N}_])(?:der|die|das|den|dem|des|ein|eine|einen|einem|und|oder|für|mit|ohne|von|bei|auf|aus|zu|zum|zur|dein|deine|deinen|deinem|wird|werden|ist|sind|nicht|noch|nur|alle|keine|bitte|dieser|dieses|diesen|diesem|einer|jede|jeden|jeder|auch|wurde|wurden|kann|dort|sondern|nach|über|unter|zuerst|neue|neuen|weder)(?![\p{L}\p{N}_])|(?:ung|keit|heit|lich|isch|ieren)(?![\p{L}\p{N}_])/iu

/** Catalog state for one language: the translations plus the fragment list/regex built lazily from them. */
function createCatalogState(translations) {
  const entries = Object.entries(translations)
    .filter(([source, translated]) => typeof translated === 'string' && source !== translated && source.length >= 4 && !EXACT_ONLY_REPLACEMENTS.has(source))
    .sort(([left], [right]) => right.length - left.length)
  return { translations, entries, expression: null }
}

// Same as src/i18n.ts: quotation marks hold a name of the user, and a folder path is no text at all.
const QUOTED_NAME = /[„“”«»"]/u
const FOLDER_PATH = /^(?:~?[\\/]|[A-Za-z]:[\\/])\S/u

function replaceFragments(source, state) {
  if (!COMPOSED_TEXT.test(source) || QUOTED_NAME.test(source) || FOLDER_PATH.test(source) || !state.entries.length) return source
  state.expression ??= new RegExp(`(?<![\\p{L}\\p{N}])(?:${state.entries.map(([german]) => escapeRegExp(german)).join('|')})(?![\\p{L}\\p{N}])`, 'gu')
  let result = ''
  let cursor = 0
  let matched = false
  for (const match of source.matchAll(state.expression)) {
    const between = source.slice(cursor, match.index)
    if (GERMAN_HINT.test(between)) return source
    result += between + (state.translations[match[0]] ?? match[0])
    cursor = match.index + match[0].length
    matched = true
  }
  const tail = source.slice(cursor)
  if (matched && GERMAN_HINT.test(tail)) return source
  return matched ? result + tail : source
}

function loadForeignCatalog(language) {
  if (catalogs[language]) return catalogs[language]
  let loaded = {}
  for (const candidate of [`./i18n-${language}.json`, `../resources/i18n/${language}.json`]) {
    try {
      const value = require(candidate)
      if (value && typeof value === 'object' && !Array.isArray(value)) { loaded = value; break }
    } catch { /* try the next location */ }
  }
  // No prototype: a text such as "constructor" must not resolve to Object.prototype members.
  catalogs[language] = createCatalogState(Object.assign(Object.create(null), loaded))
  return catalogs[language]
}

function localizeForeign(source, language) {
  const state = loadForeignCatalog(language)
  if (state.translations[source] !== undefined) return state.translations[source]
  // As in src/lib/uiTemplates.ts: the note and its folder are names.
  const openNamed = /^(.+): (.+) öffnen$/u.exec(source)
  if (openNamed) return language === 'fr' ? `${openNamed[1]} : ouvrir ${openNamed[2]}` : `${openNamed[1]}: apri ${openNamed[2]}`
  return replaceFragments(source, state)
}

function englishState() {
  englishCatalogState ??= createCatalogState(loadEnglishCatalog())
  return englishCatalogState
}

function catalog() {
  return englishState().translations
}

function resolveLanguage(preference = 'system', systemLocale = '') {
  if (preference === 'de' || TRANSLATED_LANGUAGES.includes(preference)) return preference
  const locale = systemLocale || process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || ''
  const match = /^(de|fr|it)(?:[-_.@]|$)/iu.exec(locale)
  return match ? match[1].toLowerCase() : 'en'
}

function localizeText(value, language) {
  if (language === 'de' || !TRANSLATED_LANGUAGES.includes(language) || typeof value !== 'string' || !value.trim()) return value
  const leading = value.match(/^\s*/u)?.[0] || ''
  const trailing = value.match(/\s*$/u)?.[0] || ''
  const source = value.trim()
  if (language !== 'en') return `${leading}${localizeForeign(source, language)}${trailing}`
  // These names are used by the vault IPC handlers on the note/folder creation
  // hot path. Resolve them before touching the optional catalog so a damaged
  // package or an incomplete delta can never turn a basic file operation into
  // a MODULE_NOT_FOUND error.
  const coreTranslation = CORE_ENGLISH_CATALOG[source]
  if (coreTranslation !== undefined) return `${leading}${coreTranslation}${trailing}`
  const translations = catalog()
  if (translations[source] !== undefined) return `${leading}${translations[source]}${trailing}`
  const unit = applyEnglishUnits(source)
  if (unit !== null) return `${leading}${unit}${trailing}`
  return `${leading}${replaceFragments(source, englishState())}${trailing}`
}

function localizeDialogOptions(options, language) {
  if (language === 'de' || !TRANSLATED_LANGUAGES.includes(language) || !options || typeof options !== 'object') return options
  const localized = { ...options }
  for (const key of ['title', 'message', 'detail', 'buttonLabel', 'nameLabel']) {
    if (typeof localized[key] === 'string') localized[key] = localizeText(localized[key], language)
  }
  if (Array.isArray(localized.buttons)) localized.buttons = localized.buttons.map((button) => localizeText(button, language))
  if (Array.isArray(localized.filters)) {
    localized.filters = localized.filters.map((filter) => ({
      ...filter,
      name: localizeText(filter.name, language),
    }))
  }
  return localized
}

module.exports = { localizeDialogOptions, localizeText, resolveLanguage }

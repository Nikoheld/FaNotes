import { applyTemplateRules } from './lib/templateText'
import { compileForeignTemplates, translateTemplatedText, type CompiledUiTemplates } from './lib/uiTemplates'
import type { UiLanguagePreference } from './types'

export type UiLanguage = 'de' | 'en' | 'fr' | 'it'

/** Languages whose catalog is a German -> target map (de is the source language and needs none). */
export const TRANSLATED_UI_LANGUAGES = ['en', 'fr', 'it'] as const
const isTranslatedLanguage = (language: UiLanguage) => language !== 'de'

type EnglishCatalog = Record<string, string>
type AttributeSnapshot = { source: string; translated: string }

const STORAGE_KEY = 'fanotes.uiLanguage'
const LANGUAGE_PATTERN = /^(de|en|fr|it)(?:[-_]|$)/iu
const TRANSLATED_ATTRIBUTES = ['aria-label', 'alt', 'placeholder', 'title', 'data-tooltip'] as const
/**
 * Names and texts of the user are never translated: the element carries `data-i18n-ignore` (text and attributes), or
 * `data-i18n-ignore-attrs="title aria-label"` when only its attributes hold a name. The classes below do the same for
 * lists that render names in many places. `scripts/check-i18n-user-names.mjs` fails on a name without a mark.
 */
const USER_CONTENT_SELECTOR = [
  '[data-i18n-ignore]',
  '[translate="no"]',
  '[contenteditable="true"]',
  '.cm-content',
  '.markdown-preview',
  '.file-tree__name',
  '.file-tree__rename-input',
  '.note-tab-main',
  '.tab-close',
  '.tab-context-menu .file-tree__menu-head strong',
  '.search-result-title > strong',
  '.search-results > button > small',
  '.search-results > button > p',
  '.lm-result-source',
  '.lm-preview-empty b',
  '.palette-note .palette-action-copy',
  '.study-subjects > div > b',
  '.vault-overview__recent-copy',
  '.vault-overview__name',
  '.homework-card-body',
  '.homework-day li',
  '.homework-field input',
  '.homework-field textarea',
].join(',')

/** Attributes that hold a name while the text inside the element is the app's own. */
const USER_ATTRIBUTE_SELECTORS: Readonly<Partial<Record<(typeof TRANSLATED_ATTRIBUTES)[number], string>>> = {
  title: '.note-tab, .vault-overview__recent-item, .palette-note',
}

function userAttribute(element: Element, attribute: (typeof TRANSLATED_ATTRIBUTES)[number]): boolean {
  if (element.getAttribute('data-i18n-ignore-attrs')?.split(' ').includes(attribute)) return true
  const selector = USER_ATTRIBUTE_SELECTORS[attribute]
  return Boolean(selector && element.matches(selector))
}

let preference: UiLanguagePreference = readStoredPreference()
let activeLanguage: UiLanguage = resolveUiLanguage(preference)
let catalog: EnglishCatalog | null = null
let catalogPromise: Promise<EnglishCatalog> | null = null
let observer: MutationObserver | null = null
let replacements: Array<[string, string]> = []
let replacementExpression: RegExp | null = null
let replacementPreparationScheduled = false
const GERMAN_HINT = /[ÄÖÜäöüß]|(?<![\p{L}\p{N}_])(?:der|die|das|den|dem|des|ein|eine|einen|einem|und|oder|für|mit|ohne|von|bei|auf|aus|zu|zum|zur|dein|deine|deinen|deinem|dieser|dieses|diesen|diesem|einer|jede|jeden|jeder|auch|wurde|wurden|kann|dort|sondern|nach|über|unter|zuerst|neue|neuen|weder|hat|wird|werden|ist|sind|nicht|noch|nur|alle|keine|bitte|schritt|willkommen|zurück|weiter|fertig|anpassung|optionen|blatt|schreibmodus|stiftmodus|werkzeuge|experimentell|verlinkung|sitzung|auspoppen|finde|pinsel|farben|piktogramme|bleistift|kalligrafie|textmarker|aquarell|deckkraft|verlauf|sammlung|ausgewogen|zeilenabstand|datenerfassung|muster|paket|modell|integriert|verbindungen|trainingspaket|aktueller|strich|frei|breite|erfassen)(?![\p{L}\p{N}_])|Vault-Wurzel|(?:ung|keit|heit|lich|isch|ieren|zeichen|schrift|farbe|ordner|notiz|seite|speicher|erkenn|einstell)/iu
const EXACT_ONLY_REPLACEMENTS = new Set(['Frei', 'Breite', 'Pinsel', 'Farben', 'Strich', 'gespeichert', 'werden', 'Holt', 'Kopie', 'Textfeld',
  // Study tools: single words that also occur inside longer German phrases.
  'Frage', 'Ergebnis', 'Zweig', 'Merkmal', 'Gruppe', 'Gruppen', 'Nummer', 'Mischen', 'Boxen', 'Pfeile', 'Pfeil', 'Auftrag', 'Aufträge', 'Begriff', 'Stapel', 'Beispiel', 'Beispiel:', 'Zeit', 'Spalten', 'Vergleich', 'Minuten', 'Tabelle', 'Markierungen', 'Ursache', 'Wirkung', 'Fortschritt', 'Sortieren', 'Reihenfolge', 'Bildtafel', 'Beschriftung', 'Gruppenname', 'Schliessen', 'Bearbeiten', 'Entfernen', 'Hinzufügen', 'Übernehmen', 'Begriffsnetz', 'Quelle'])

/** Composed chrome strings join catalog phrases with punctuation (Sync · Zuletzt, Name: Wert, Titel (2)). */
const QUOTED_NAME = /[„“”«»"]/u
/** The path of a folder on the computer is a name, never a text. */
const FOLDER_PATH = /^(?:~?[\\/]|[A-Za-z]:[\\/])\S/u
const COMPOSED_SEPARATOR = /[·–—:;,()|/]|\s-\s|[.!?]\s/u

const textSnapshots = new WeakMap<Text, { source: string; translated: string }>()
const attributeSnapshots = new WeakMap<Element, Map<string, AttributeSnapshot>>()

function readStoredPreference(): UiLanguagePreference {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY)
    return value === 'de' || value === 'en' || value === 'fr' || value === 'it' || value === 'system' ? value : 'system'
  } catch {
    return 'system'
  }
}

function systemLanguage(): UiLanguage {
  const languages = navigator.languages?.length ? navigator.languages : [navigator.language]
  // German anywhere in the list wins (as it always did); otherwise the first shipped language of the list, else English.
  if (languages.some((language) => /^de(?:[-_]|$)/iu.test(language || ''))) return 'de'
  for (const language of languages) {
    const match = LANGUAGE_PATTERN.exec(language || '')
    if (match) return match[1].toLowerCase() as UiLanguage
  }
  return 'en'
}

export function resolveUiLanguage(value: UiLanguagePreference): UiLanguage {
  return value === 'system' ? systemLanguage() : value
}

/** Picks the German or English variant for text that embeds user data (names, paths) and so must bypass the DOM translator. */
export const uiText = (german: string, english: string): string => {
  if (activeLanguage === 'de') return german
  if (activeLanguage === 'en') return english
  // fr / it: the catalog entry for the German source when it exists, else the English text.
  // Without a catalog (the chunk failed) the DOM stays German, so uiText stays German too.
  if (!catalog) return german
  return catalog[german] ?? english
}

/**
 * `uiText` for a sentence with values (names, counts): the German source holds `{p1}`, `{p2}` placeholders and is the
 * catalog key, so fr and it get a real translation instead of the English fallback. Never build the key with a template
 * literal (`check-ui-text-dynamic` fails on it); choose between two keys for singular and plural.
 */
export const uiFormat = (german: string, english: string, values: Readonly<Record<string, string | number | null | undefined>>): string => (
  uiText(german, english).replace(/\{(p\d+)\}/gu, (_, name: string) => String(values[name] ?? ''))
)

/**
 * `uiText` for a sentence that already holds its values. fr and it translate the German sentence with the catalog and the
 * templates; without an entry they show the English one, never the German one.
 */
export const uiSentence = (german: string, english: string): string => {
  if (activeLanguage === 'de') return german
  if (activeLanguage === 'en') return english
  if (!catalog) return german
  const exact = catalog[german]
  if (exact !== undefined) return exact
  const translated = translateUiText(german)
  return translated === german ? english : translated
}

const localizedCopies = new WeakMap<object, { language: UiLanguage; copy: unknown }>()

/** A German/English table of interface texts in the language shown: fr and it read every German text through `uiSentence`. */
export function localizedCopy<T extends object>(german: T, english: unknown): T {
  if (activeLanguage === 'de') return german
  if (activeLanguage === 'en') return english as T
  if (!catalog) return german
  const cached = localizedCopies.get(german)
  if (cached?.language === activeLanguage) return cached.copy as T
  const localize = (de: unknown, en: unknown): unknown => {
    if (typeof de === 'string') return uiSentence(de, String(en))
    if (typeof de === 'function') return (...values: unknown[]) => localize(de(...values), (en as (...input: unknown[]) => unknown)(...values))
    if (Array.isArray(de)) return de.map((value, index) => localize(value, (en as unknown[])[index]))
    if (de && typeof de === 'object') return Object.fromEntries(Object.entries(de).map(([key, value]) => [key, localize(value, (en as Record<string, unknown>)[key])]))
    return de
  }
  const copy = localize(german, english)
  localizedCopies.set(german, { language: activeLanguage, copy })
  return copy as T
}

/** Short weekday names in the UI language, Sunday first (the order of `Date.getDay()`). */
export const uiWeekdays = (): string[] => {
  const format = new Intl.DateTimeFormat(getUiLocale(), { weekday: 'short', timeZone: 'UTC' })
  return Array.from({ length: 7 }, (_, day) => format.format(new Date(Date.UTC(2023, 0, 1 + day))))
}

/** German or English text for places that only ship those two (templates, files written to disk): fr and it use English. */
export function getUiContentLanguage(): 'de' | 'en' {
  return activeLanguage === 'de' ? 'de' : 'en'
}

/** German or English source text that is rendered in the DOM: fr and it keep the German source so the catalog translates it. */
export function getUiSourceLanguage(): 'de' | 'en' {
  return activeLanguage === 'en' ? 'en' : 'de'
}

export function getUiLanguage(): UiLanguage {
  return activeLanguage
}

export function getUiLocale(): 'de-CH' | 'en-US' | 'fr-CH' | 'it-CH' {
  return activeLanguage === 'de' ? 'de-CH' : activeLanguage === 'fr' ? 'fr-CH' : activeLanguage === 'it' ? 'it-CH' : 'en-US'
}

/** Locale for dates and times in the UI language; English keeps the day/month order (en-GB) the app always used. */
export function getUiDateLocale(): 'de-CH' | 'en-GB' | 'fr-CH' | 'it-CH' {
  const locale = getUiLocale()
  return locale === 'en-US' ? 'en-GB' : locale
}

export function getUiLanguagePreference(): UiLanguagePreference {
  return preference
}

const CATALOG_LOADERS: Record<'en' | 'fr' | 'it', () => Promise<{ default: unknown }>> = {
  en: () => import('../resources/i18n/en.json'),
  fr: () => import('../resources/i18n/fr.json'),
  it: () => import('../resources/i18n/it.json'),
}
const TEMPLATE_LOADERS: Record<'fr' | 'it', () => Promise<{ default: unknown }>> = {
  fr: () => import('../resources/i18n/templates.fr.json'),
  it: () => import('../resources/i18n/templates.it.json'),
}
let catalogLanguage: UiLanguage | null = null
let foreignTemplates: CompiledUiTemplates | null = null

/** Loads the catalog of the active language (German -> target); switching language drops the previous catalog and its indexes. */
async function loadEnglishCatalog(): Promise<EnglishCatalog> {
  const wanted = activeLanguage
  if (wanted === 'de') return {}
  if (catalog && catalogLanguage === wanted) return catalog
  if (catalogLanguage !== wanted) {
    catalog = null
    catalogPromise = null
    replacements = []
    replacementExpression = null
    derivedMemo.clear()
    foreignTemplates = null
    catalogLanguage = wanted
  }
  catalogPromise ??= Promise.all([
    CATALOG_LOADERS[wanted](),
    wanted === 'en' ? null : TEMPLATE_LOADERS[wanted](),
  ]).then(([module, templates]) => {
    if (catalogLanguage === wanted) {
      catalog = module.default as EnglishCatalog
      if (templates && wanted !== 'en') foreignTemplates = compileForeignTemplates(wanted, templates.default as Record<string, string>)
    }
    return module.default as EnglishCatalog
  })
  const pending = catalogPromise
  try {
    return await pending
  } catch (error) {
    // A failed import is not kept: the next language switch tries again.
    if (catalogPromise === pending) catalogPromise = null
    throw error
  }
}

/** The catalog of the active language, or false when it cannot be loaded: the German source text then stays on screen. */
async function loadCatalogOrKeepGerman(): Promise<boolean> {
  if (!isTranslatedLanguage(activeLanguage)) return true
  try {
    await loadEnglishCatalog()
    return true
  } catch (error) {
    console.warn('FaNotes: Übersetzungskatalog konnte nicht geladen werden, die Oberfläche bleibt deutsch.', error)
    return false
  }
}

function prepareReplacementIndex() {
  if (!catalog || replacementExpression) return
  replacements = Object.entries(catalog)
    .filter(([source, translated]) => source !== translated && source.length >= 4 && !EXACT_ONLY_REPLACEMENTS.has(source))
    .sort(([left], [right]) => right.length - left.length)
  // Whole-word matches only: a catalog key must never be replaced inside a longer word ("ein" in "einem").
  replacementExpression = new RegExp(`(?<![\\p{L}\\p{N}])(?:${replacements.map(([source]) => source.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|')})(?![\\p{L}\\p{N}])`, 'gu')
  if (isTranslatedLanguage(activeLanguage)) translateTree(document)
}

/** Builds the fragment index right away (the app defers it until idle); used by the i18n checks. */
export function warmUiTranslator() {
  prepareReplacementIndex()
}

function scheduleReplacementIndex() {
  if (replacementPreparationScheduled || replacementExpression || !isTranslatedLanguage(activeLanguage)) return
  replacementPreparationScheduled = true
  // Built right after the catalog is loaded (a one-time build): composed strings must not stay German for long.
  window.setTimeout(() => {
    window.requestIdleCallback(() => {
      replacementPreparationScheduled = false
      prepareReplacementIndex()
    }, { timeout: 1_500 })
  }, 50)
}

const preserveOuterWhitespace = (source: string, translated: string) => {
  const leading = source.match(/^\s*/u)?.[0] ?? ''
  const trailing = source.match(/\s*$/u)?.[0] ?? ''
  return `${leading}${translated}${trailing}`
}

/**
 * Strings that missed the catalog and went through the rule chain below. The
 * DOM observer re-translates every changed text node and attribute, so the
 * same handful of toolbar labels hit this path on each re-render; the chain
 * is a few hundred regex tests per miss.
 */
const derivedMemo = new Map<string, string>()
const DERIVED_MEMO_LIMIT = 4096

function rememberDerived(source: string, translated: string): string {
  if (derivedMemo.size >= DERIVED_MEMO_LIMIT) derivedMemo.clear()
  derivedMemo.set(source, translated)
  return translated
}

const SHORTCUT_WORDS: Readonly<Record<string, readonly [en: string, fr: string, it: string]>> = {
  Strg: ['Ctrl', 'Ctrl', 'Ctrl'],
  Umschalt: ['Shift', 'Maj', 'Maiusc'],
  Entf: ['Del', 'Suppr', 'Canc'],
  Leertaste: ['Space', 'Espace', 'Spazio'],
  Mausrad: ['mouse wheel', 'molette', 'rotellina'],
}
const SHORTCUT = /^(?:(.+) \()?((?:Strg|Umschalt|Alt|Ctrl)(?:\/⌘)?[+ ](?:(?:Strg|Umschalt|Alt)[+ ])*(?:Entf|Leertaste|Mausrad|Enter|Esc|Tab|F\d{1,2}|\S))(\))?$/u

/** A key combination ("Strg+Umschalt+B") alone or behind a label in brackets: the keys carry the names on the keyboard of that language. */
function translateShortcut(source: string): string | null {
  const match = SHORTCUT.exec(source)
  if (!match || Boolean(match[1]) !== Boolean(match[3])) return null
  const column = activeLanguage === 'en' ? 0 : activeLanguage === 'fr' ? 1 : 2
  const keys = match[2].replace(/\p{L}+/gu, (word) => SHORTCUT_WORDS[word]?.[column] ?? word)
  return match[1] ? `${translateCore(match[1])} (${keys})` : keys
}

function translateCore(source: string): string {
  if (activeLanguage === 'de' || !catalog) return source
  const exact = catalog[source]
  if (exact !== undefined) return exact
  const keys = translateShortcut(source)
  if (keys !== null) return keys
  const remembered = derivedMemo.get(source)
  if (remembered !== undefined) return remembered
  // The rule chain builds English sentences; fr / it translate through the catalog and its fragments only.
  const derived = activeLanguage === 'en'
    ? translateDerived(source, catalog)
    : foreignTemplates ? applyTemplateRules(foreignTemplates, source, translateCore) : null
  if (derived !== null) return rememberDerived(source, derived)

  if (!GERMAN_HINT.test(source)) return rememberDerived(source, source)

  if (!replacementExpression) {
    // Not memoised: once the index exists this string may translate.
    scheduleReplacementIndex()
    return source
  }
  // A bare name ("Fach A", "Ebene 3 mit Leerzeichen") has no separator: it is user data or a plain
  // phrase that belongs in the catalog, never something to patch word by word.
  if (!COMPOSED_SEPARATOR.test(source)) return rememberDerived(source, source)
  // Quotation marks wrap a user-chosen name (note, folder, file): patching around it would rewrite the name
  // or garble the sentence, so a quoted string must match a catalog entry or a template as a whole.
  if (QUOTED_NAME.test(source) || FOLDER_PATH.test(source)) return rememberDerived(source, source)
  return rememberDerived(source, replaceCatalogFragments(source, replacementExpression, catalog))
}

/**
 * Fragment replacement is only safe for strings that are made of catalog
 * phrases plus neutral glue (numbers, names, punctuation). When any text left
 * between the matches still looks German the string is a real sentence that
 * has no catalog entry: leave it German instead of producing half-translated
 * nonsense ("mit onem Key"). Add the sentence to en.json to translate it.
 */
export function replaceCatalogFragments(source: string, expression: RegExp, translations: EnglishCatalog): string {
  let result = ''
  let cursor = 0
  let matched = false
  for (const match of source.matchAll(expression)) {
    const between = source.slice(cursor, match.index)
    if (GERMAN_HINT.test(between)) return source
    result += between + (translations[match[0]] ?? match[0])
    cursor = (match.index ?? 0) + match[0].length
    matched = true
  }
  const tail = source.slice(cursor)
  if (matched && GERMAN_HINT.test(tail)) return source
  return matched ? result + tail : source
}

function translateComposedChrome(source: string): string | null {
  const syncing = /^(Holt|Lädt hoch|Prüft) (\d+)\/(\d+)$/u.exec(source)
  if (syncing) {
    const phase = syncing[1] === 'Holt' ? 'Fetching' : syncing[1] === 'Lädt hoch' ? 'Uploading' : 'Checking'
    return `${phase} ${syncing[2]}/${syncing[3]}`
  }
  // Sync status (src/lib/sync/status.ts): the pause the server asked for, and changes that wait for a note.
  const syncPaused = /^Sync pausiert – geht um (\d{2}:\d{2}) weiter$/u.exec(source)
  if (syncPaused) return `Sync paused – resumes at ${syncPaused[1]}`
  const syncHeld = /^(Synchron|Sync pausiert|Sync pausiert – geht um \d{2}:\d{2} weiter) · (\d+) Änderung(?:en)? von (?:einem anderen Gerät|anderen Geräten) wart(?:et|en)$/u.exec(source)
  if (syncHeld) {
    const count = Number(syncHeld[2])
    return `${translateCore(syncHeld[1])} · ${count} ${count === 1 ? 'change from another device is' : 'changes from other devices are'} waiting`
  }
  const syncTitle = /^Sync · (\S+@\S+) · (.+)$/u.exec(source)
  if (syncTitle) return `Sync · ${syncTitle[1]} · ${translateCore(syncTitle[2])}`
  const idShape =/^"id" \((.+)\) darf nur Kleinbuchstaben, Ziffern und Bindestriche enthalten \(2-64 Zeichen\)\.$/u.exec(source)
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

function translateUpdateDiagnosis(source: string): string | null {
  const phaseName = (label: string) => (label === 'Die Updateprüfung' ? 'The update check' : 'The update download')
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

/** Rule-based translations for composed strings. `null` when no rule applies. */
function translateDerived(source: string, catalog: EnglishCatalog): string | null {
  const composed = translateComposedChrome(source)
  if (composed) return composed
  const templated = translateTemplatedText(source, translateCore)
  if (templated) return templated
  const updateMessage = translateUpdateDiagnosis(source)
  if (updateMessage) return updateMessage
  const ipcError = /^Error invoking remote method '([^']*)':\s*(?:Error:\s*)?([\s\S]+)$/u.exec(source)
  if (ipcError) return `Error invoking remote method '${ipcError[1]}': Error: ${translateCore(ipcError[2].trim())}`
  if (/^1 Treffer$/u.test(source)) return '1 match'
  if (/^\d+ Treffer$/u.test(source)) return source.replace('Treffer', 'matches')
  const arrivedFiles = /^(\d+) neue(?:s|n)? (?:Datei|Dateien)(?: in (.+))?$/u.exec(source)
  if (arrivedFiles) return `${arrivedFiles[1]} new ${arrivedFiles[1] === '1' ? 'file' : 'files'}${arrivedFiles[2] ? ` in ${arrivedFiles[2]}` : ''}`
  const selectedOf = /^(\d+) von (\d+) ausgewählt$/u.exec(source)
  if (selectedOf) return `${selectedOf[1]} of ${selectedOf[2]} selected`
  if (/^Nur Eingang$/u.test(source)) return 'Only Inbox'
  if (/^(\d+) (?:Fach|Fächer) \+ Eingang$/u.test(source)) {
    const count = Number(source.match(/^\d+/u)?.[0] ?? 0)
    return `${count} ${count === 1 ? 'subject' : 'subjects'} + Inbox`
  }
  if (/^(\d+) Ordner \+ Eingang$/u.test(source)) {
    const count = Number(source.match(/^\d+/u)?.[0] ?? 0)
    return `${count} ${count === 1 ? 'folder' : 'folders'} + Inbox`
  }
  if (/^Nur Eingang wird angelegt\.$/u.test(source)) return 'Only Inbox will be created.'
  if (/^(\d+) (?:Fach|Fächer) \+ Eingang wird angelegt\.$/u.test(source)) {
    const count = Number(source.match(/^\d+/u)?.[0] ?? 0)
    return `${count} ${count === 1 ? 'subject' : 'subjects'} + Inbox will be created.`
  }
  if (/^1 (?:Fach|Fächer)(.*)$/u.test(source)) return source.replace(/^1 (?:Fach|Fächer)/u, '1 subject')
  if (/^\d+ (?:Fach|Fächer)(.*)$/u.test(source)) return source.replace(/^([\d]+) (?:Fach|Fächer)/u, '$1 subjects')
  if (/^1 Ordner$/u.test(source)) return '1 folder'
  if (/^\d+ Ordner$/u.test(source)) return source.replace('Ordner', 'folders')
  if (/^1 Unterordner$/u.test(source)) return '1 subfolder'
  if (/^\d+ Unterordner$/u.test(source)) return source.replace('Unterordner', 'subfolders')
  if (/^\d+ Einträge$/u.test(source)) return source.replace('Einträge', 'entries')
  if (/^1 Eintrag$/u.test(source)) return '1 entry'
  if (source === 'Ein Update ist verfügbar.') return 'An update is available.'
  const availableUpdates = /^(\d+) Updates sind verfügbar\.$/u.exec(source)
  if (availableUpdates) {
    const count = Number(availableUpdates[1])
    return `${count} ${count === 1 ? 'update is' : 'updates are'} available.`
  }
  const spellingMistake = /^Möglicher Rechtschreibfehler · (Deutsch|Englisch)$/u.exec(source)
  if (spellingMistake) return `Possible spelling mistake · ${spellingMistake[1] === 'Deutsch' ? 'German' : 'English'}`
  const tabState = /^(.+?)(, angeheftet)?(, in der zweiten Spalte)?(, nicht gespeicherte Änderungen)?$/u.exec(source)
  if (tabState && (tabState[2] || tabState[3] || tabState[4])) {
    return `${tabState[1]}${tabState[2] ? ', pinned' : ''}${tabState[3] ? ', in the second pane' : ''}${tabState[4] ? ', unsaved changes' : ''}`
  }
  if (/^1 Zeichen$/u.test(source)) return '1 character'
  if (/^\d+ Zeichen$/u.test(source)) return source.replace('Zeichen', 'characters')
  if (/^1 Wort$/u.test(source)) return '1 word'
  const wordCount = /^(\d+) Wörter$/u.exec(source)
  if (wordCount) {
    const count = Number(wordCount[1])
    return `${count} ${count === 1 ? 'word' : 'words'}`
  }
  if (source === 'Notizen ·') return 'notes ·'
  if (source === 'Notizen') return 'Notes'
  if (source === 'Offene Notizen') return 'Open notes'
  if (source === 'Seitenleiste einklappen') return 'Collapse sidebar'
  if (source === 'Seitenleiste einblenden') return 'Expand sidebar'
  if (source === 'Ordner-Seitenleiste einklappen') return 'Collapse folder sidebar'
  if (source === 'GlyphenWerk-Seitenleiste einklappen') return 'Collapse GlyphenWerk sidebar'
  if (source === 'Gliederung umschalten') return 'Toggle outline'
  if (source === 'Fineliner: klar & präzise') return 'Fineliner: clear & precise'
  if (source === 'Bleistift: weich texturiert') return 'Pencil: softly textured'
  if (source === 'Marker: satt & gleichmässig') return 'Marker: bold & even'
  if (source === 'Pinsel: dynamischer Druck') return 'Brush: dynamic pressure'
  if (source === 'Kalligrafie: schräge Breitfeder') return 'Calligraphy: angled broad nib'
  if (source === 'Textmarker: transparent') return 'Highlighter: transparent'
  if (source === 'Aquarell: lasierende Kanten') return 'Watercolor: glazing edges'
  if (source === 'Spray: feine Partikel') return 'Spray: fine particles'
  if (source === 'Zeichen & Varianten erfassen') return 'Capture symbols & variants'
  if (source === 'Zurück zu Fächern & Notizen') return 'Back to folders & notes'
  if (source === 'Verlinkung') return 'Link'
  if (source === 'Verlinkung setzen') return 'Place a link'
  if (source === 'Verlinkungsstil') return 'Link style'
  if (source === 'Symbol und Text') return 'Symbol and text'
  if (source === 'Verlinkung gesetzt. Tippen öffnet die neue Notiz.') return 'Link placed. Tap it to open the new note.'
  if (source === 'Öffne zuerst eine Notiz, um eine Verlinkung zu setzen.') return 'Open a note first to place a link.'
  if (source === 'Die Verlinkung konnte nicht erstellt werden.') return 'The link could not be created.'
  if (source === 'Der Verlinkungsstil konnte nicht gespeichert werden.') return 'The link style could not be saved.'
  if (source === 'Irgendwo auf der Seite eine neue Notiz verlinken') return 'Link a new note anywhere on the page'
  if (source === 'Backup') return 'Backup'
  if (source === 'Weiteres Backup') return 'Another backup'
  if (source === 'Notiz-Backup') return 'Note backup'
  if (source === 'Backup gespeichert.') return 'Backup saved.'
  if (source === 'Backup wiederhergestellt.') return 'Backup restored.'
  if (source === 'Das Backup konnte nicht erstellt werden.') return 'The backup could not be created.'
  if (source === 'Dieses Backup gibt es nicht.') return 'That backup does not exist.'
  if (source === 'Öffne zuerst eine Notiz, die gesichert werden kann.') return 'Open a note first that can be backed up.'
  if (source === 'Aktuelle Notiz so sichern, wie sie ist') return 'Save the current note as it is'
  if (source === 'Backup der aktuellen Notiz') return 'Backup of the current note'
  if (source === 'Backup: weiteres Backup oder wiederherstellen') return 'Backup: take another snapshot or restore'
  if (source === 'Send Data') return 'Send Data'
  if (source === 'Buch') return 'Book'
  if (source === 'Buchansicht') return 'Book view'
  if (source === 'Buch hinzufügen') return 'Add book'
  if (source === 'Buch entfernen') return 'Remove book'
  if (source === 'Buchplatzierung') return 'Book placement'
  if (source === 'Buch schließen') return 'Close book'
  if (source === 'Buch einblenden') return 'Show book'
  if (source === 'Buch ausblenden') return 'Hide book'
  if (source === 'Links') return 'Left'
  if (source === 'Rechts') return 'Right'
  if (source === 'Oben') return 'Top'
  if (source === 'Unten') return 'Bottom'
  if (source === 'Auspoppen') return 'Pop out'
  if (source === 'Experimentell') return 'Experimental'
  if (source === 'Remote Support') return 'Remote Support'
  if (source === 'Sitzung starten') return 'Start session'
  if (source === 'Sitzung beenden') return 'End session'
  if (source === 'Code kopieren') return 'Copy code'
  if (source === 'Sitzungscode') return 'Session code'
  if (source === 'Fehler melden') return 'Report a bug'
  if (source === 'Blatt') return 'Sheet'
  if (source === 'Finde alles wieder') return 'Find everything again'
  if (source === 'Pinsel') return 'Brush'
  if (source === 'Farben') return 'Colors'
  if (source === 'Piktogramme') return 'Pictograms'
  if (source === 'Bleistift') return 'Pencil'
  if (source === 'Kalligrafie') return 'Calligraphy'
  if (source === 'Textmarker') return 'Highlighter'
  if (source === 'Aquarell') return 'Watercolor'
  if (source === 'Breite') return 'Width'
  if (source === 'Deckkraft') return 'Opacity'
  if (source === 'Aktueller Strich') return 'Current stroke'
  if (source === 'Strich') return 'Stroke'
  if (source === '1 Strich') return '1 stroke'
  if (/^\d+ Striche$/u.test(source)) return source.replace('Striche', 'strokes')
  if (source === 'Zeilenabstand') return 'Line spacing'
  if (source === 'Datenerfassung') return 'Data capture'
  if (source === 'Frei') return 'Free'
  if (source === 'Ausgewogen') return 'Balanced'
  if (source === 'Sammlung') return 'Collection'
  if (source === 'Erkennung testen') return 'Test recognition'
  if (source === 'Exportieren') return 'Export'
  if (source === 'In FaNotes integriert') return 'Built into FaNotes'
  if (source === 'Training & Modell' || source === 'Training &amp; Modell') return 'Training & model'
  if (source === 'Trainingspaket') return 'Training package'
  if (source === 'Icons & Piktogramme' || source === 'Icons &amp; Piktogramme') return 'Icons & pictograms'
  if (source === 'Was steckt im Paket?') return 'What is in the package?'
  if (source === 'Zeichenstudio') return 'Art studio'
  if (source === 'Blatt im Uhrzeigersinn drehen') return 'Rotate the sheet clockwise'
  if (source === 'Blatt gegen den Uhrzeigersinn drehen') return 'Rotate the sheet counterclockwise'
  if (source === 'Schreibmodus') return 'Writing mode'
  if (source === 'Stiftmodus') return 'Pen mode'
  if (source === 'Werkzeuge') return 'Tools'
  if (/^\d+ Werkzeuge$/u.test(source)) return source.replace('Werkzeuge', 'Tools')
  if (source === 'Navigation') return 'Navigation'
  if (source === 'Vault-Wurzel') return 'vault root'
  if (source === 'In Vault-Wurzel') return 'In vault root'
  if (source === 'Notizen im Buch') return 'Notes in the book'
  if (source === 'Buch zum Fach hinzugefügt. Oben blendest du die Ansicht ein.') return 'Book added to the subject. Use the top bar to show it.'
  if (source === 'Buch vom Fach entfernt. Die PDF-Datei bleibt im Ordner.') return 'Book removed from the subject. The PDF file stays in the folder.'
  if (source === 'Öffne eine Notiz in einem Fach, um ein Buch hinzuzufügen.') return 'Open a note in a subject to add a book.'
  if (source === 'Neue Notiz in diesem Ordner') return 'New note in this folder'
  const newNoteIn = /^Neue Notiz in (.+)$/u.exec(source)
  if (newNoteIn) return `New note in ${newNoteIn[1]}`
  const newSubfolderIn = /^Neuer Unterordner in (.+)$/u.exec(source)
  if (newSubfolderIn) return `New subfolder in ${newSubfolderIn[1]}`
  const dragIntoFolder = /^(.+) · Ziehen, um in einen Ordner oder auf die oberste Ebene zu legen$/u.exec(source)
  if (dragIntoFolder) return `${dragIntoFolder[1]} · Drag to move into a folder or back to the top level`
  const openBeside = /^(.+) · Umschalt\+Klick öffnet rechts · Ziehen zum Verschieben$/u.exec(source)
  if (openBeside) return `${openBeside[1]} · Shift+click opens on the right · Drag to move`
  const actionsFor = /^Aktionen für (.+)$/u.exec(source)
  if (actionsFor) return `Actions for ${actionsFor[1]}`
  const secondPane = /^(.+) · zweite (Spalte|Notiz)$/u.exec(source)
  if (secondPane) return `${secondPane[1]} · second ${secondPane[2] === 'Spalte' ? 'pane' : 'note'}`
  const revealCrumb = /^„(.+)“ in der Dateileiste zeigen$/u.exec(source)
  if (revealCrumb) return `Show “${revealCrumb[1]}” in the file tree`
  const revertAutocorrect = /^Autokorrektur rückgängig: „(.+)“$/u.exec(source)
  if (revertAutocorrect) return `Undo autocorrect: “${revertAutocorrect[1]}”`
  const firstNoteIn = /^(.+): erste Notiz erstellen$/u.exec(source)
  if (firstNoteIn) return `Create first note in ${firstNoteIn[1]}`
  const generalOpen = /^Allgemein: (.+) öffnen$/u.exec(source)
  if (generalOpen) return `General: open ${generalOpen[1]}`
  const openNamed = /^(.+): (.+) öffnen$/u.exec(source)
  if (openNamed) return `${openNamed[1]}: open ${openNamed[2]}`
  const knowledgeGraph = /^Visueller Wissensgraph mit (\d+) (?:Fach|Fächern) und (\d+) Notizen$/u.exec(source)
  if (knowledgeGraph) {
    const subjects = Number(knowledgeGraph[1])
    const notes = Number(knowledgeGraph[2])
    return `Visual knowledge graph with ${subjects} ${subjects === 1 ? 'subject' : 'subjects'} and ${notes} ${notes === 1 ? 'note' : 'notes'}`
  }
  const closeNamed = /^(.+) schließen$/u.exec(source)
  if (closeNamed) return `Close ${closeNamed[1]}`
  const trashEntry = /^(Notiz|Ordner) „(.+)“ in den Papierkorb verschieben\?$/u.exec(source)
  if (trashEntry) return `Move ${trashEntry[1] === 'Ordner' ? 'folder' : 'note'} “${trashEntry[2]}” to the trash?`
  const pageTimestamps = /^Erstellt (.+) · Geändert (.+)$/u.exec(source)
  if (pageTimestamps) return `Created ${pageTimestamps[1]} · Modified ${pageTimestamps[2]}`
  const openConflicts = /^Sync · (\d+) offen$/u.exec(source)
  if (openConflicts) return `Sync · ${openConflicts[1]} open`
  const openCount = /^(\d+) offen$/u.exec(source)
  if (openCount) return `${openCount[1]} open`
  const conflictCount = /^(\d+) Konflikt\(e\)$/u.exec(source)
  if (conflictCount) return `${conflictCount[1]} ${conflictCount[1] === '1' ? 'conflict' : 'conflicts'}`
  const twoVersions = /^(\d+) Dateien haben zwei Fassungen$/u.exec(source)
  if (twoVersions) return `${twoVersions[1]} files have two versions`
  const conflictToast = /^Sync-Konflikt bei „(.+)“ – beide Fassungen sind gesichert\. Vergleichen unter Einstellungen → Konflikte\.$/u.exec(source)
  if (conflictToast) return `Sync conflict in “${conflictToast[1]}”: both versions are saved. Compare them under Settings → Conflicts.`
  const liveMergeCopy = /^Deine Änderungen aus der Zeit ohne Verbindung konnten nicht zusammengeführt werden\. Sie liegen als Kopie unter „(.+)“\.$/u.exec(source)
  if (liveMergeCopy) return `Your changes from the time you were offline could not be merged. They are saved as a copy named “${liveMergeCopy[1]}”.`
  const updateNotStarted = /^Das Update konnte nicht gestartet werden: (.+)$/u.exec(source)
  if (updateNotStarted) return `The update could not be started: ${translateCore(updateNotStarted[1])}`
  const startFailedRestored = /^FaNotes (\d+(?:\.\d+){2}(?:-beta\.\d+|-nightly\.\d{14}\.[a-f0-9]{7,40})?) ließ sich nicht starten\. Die bisherige Version (\d+(?:\.\d+){2}(?:-beta\.\d+|-nightly\.\d{14}\.[a-f0-9]{7,40})?) wurde wiederhergestellt\.(?: (.+))?$/u.exec(source)
  if (startFailedRestored) return `FaNotes ${startFailedRestored[1]} did not start. The previous version ${startFailedRestored[2]} was restored.${startFailedRestored[3] ? ` ${translateCore(startFailedRestored[3])}` : ''}`
  const vaultTrouble = /^(.+?) Du kannst in den Einstellungen einen anderen Vault wählen\.$/u.exec(source)
  if (vaultTrouble) return `${translateCore(vaultTrouble[1])} ${translateCore('Du kannst in den Einstellungen einen anderen Vault wählen.')}`
  const createdNotOpened = /^Die Notiz wurde erstellt, konnte aber nicht geöffnet werden: (.+)$/u.exec(source)
  if (createdNotOpened) return `The note was created but could not be opened: ${translateCore(createdNotOpened[1])}`
  const pdfNowNote = /^PDF „(.+)“ ist jetzt eine Notiz\.$/u.exec(source)
  if (pdfNowNote) return `PDF “${pdfNowNote[1]}” is now a note.`
  const vaultOpened = /^Vault „(.+)“ geöffnet\.$/u.exec(source)
  if (vaultOpened) return `Vault “${vaultOpened[1]}” opened.`
  const trainingSamples = /^(\d+) persönliche Trainingsbeispiele sind aktiv\.$/u.exec(source)
  if (trainingSamples) return `${trainingSamples[1]} personal training ${trainingSamples[1] === '1' ? 'sample is' : 'samples are'} active.`
  const worksheetNote = /^Arbeitsblatt „(.+)“ wurde (als neue Notiz angelegt|in die Notiz eingefügt)\.$/u.exec(source)
  if (worksheetNote) return `Worksheet “${worksheetNote[1]}” was ${worksheetNote[2] === 'in die Notiz eingefügt' ? 'inserted into the note' : 'created as a new note'}.`
  const removedFromNote = /^„(.+)“ wurde aus der Notiz entfernt\.$/u.exec(source)
  if (removedFromNote) return `“${removedFromNote[1]}” was removed from the note.`
  const deviceSignedOut = /^„(.+)“ wurde abgemeldet\.$/u.exec(source)
  if (deviceSignedOut) return `“${deviceSignedOut[1]}” was signed out.`
  const syncErrorTitle = /^Sync-Fehler(?:: (.+))?\. Klicken, um es erneut zu versuchen; Details in den Sync-Einstellungen\.$/u.exec(source)
  if (syncErrorTitle) return `Sync error${syncErrorTitle[1] ? `: ${translateCore(syncErrorTitle[1])}` : ''}. Click to try again; details are in the sync settings.`
  const oneNoteOverflow = /^„(.+)“: Textblöcke über dem Limit stehen nur in der Suche\.$/u.exec(source)
  if (oneNoteOverflow) return `“${oneNoteOverflow[1]}”: text blocks over the limit are only available in search.`
  const customizationOptions = /^Anpassung · (\d+) Optionen$/u.exec(source)
  if (customizationOptions) {
    const count = Number(customizationOptions[1])
    return `Customization · ${count} ${count === 1 ? 'option' : 'options'}`
  }
  const changedCount = /^(\d+) geändert$/u.exec(source)
  if (changedCount) return `${changedCount[1]} changed`
  const resetCount = /^(\d+) zurücksetzen\?$/u.exec(source)
  if (resetCount) return `Reset ${resetCount[1]}?`
  const defaultReset = /^Auf Standard zurücksetzen \((.+)\)$/u.exec(source)
  if (defaultReset) return `Reset to default (${defaultReset[1] === 'an' ? 'on' : defaultReset[1] === 'aus' ? 'off' : defaultReset[1] === 'leer' ? 'empty' : defaultReset[1]})`
  const bookNamed = /^Buch (.+)$/u.exec(source)
  if (bookNamed) return `Book ${bookNamed[1]}`
  const pdfPageNamed = /^PDF-Seite (\d+)$/u.exec(source)
  if (pdfPageNamed) return `PDF page ${pdfPageNamed[1]}`
  const inHistory = /^(\d+) im Verlauf$/u.exec(source)
  if (inHistory) {
    const count = Number(inHistory[1])
    return `${count} in history`
  }
  const glyphenwerkStatus = /^GlyphenWerk · (.+)$/u.exec(source)
  if (glyphenwerkStatus) {
    const view = catalog[glyphenwerkStatus[1]] ?? (
      glyphenwerkStatus[1] === 'Erkennung testen' ? 'Test recognition'
        : glyphenwerkStatus[1] === 'Sammlung' ? 'Collection'
          : glyphenwerkStatus[1] === 'Exportieren' ? 'Export'
            : glyphenwerkStatus[1] === 'Training' ? 'Training'
              : glyphenwerkStatus[1]
    )
    return `GlyphenWerk · ${view}`
  }
  if (source === 'Schreibe „') return 'Write “'
  const writeGlyph = /^Schreibe „(.+)“$/u.exec(source)
  if (writeGlyph) return `Write “${writeGlyph[1]}”`
  const namedColor = /^Farbe (.+)$/u.exec(source)
  if (namedColor) return `Color ${namedColor[1]}`
  const artColor = /^Zeichenfarbe (.+)$/u.exec(source)
  if (artColor) return `Drawing color ${artColor[1]}`
  const specialInk = /^(.+) Spezialtinte$/u.exec(source)
  if (specialInk) return `${catalog[specialInk[1]] ?? specialInk[1]} special ink`
  const insertNamed = /^(.+) einfügen$/u.exec(source)
  if (insertNamed) return `Insert ${catalog[insertNamed[1]] ?? insertNamed[1]}`
  const tthPreview = /^(\d+) Zeichen · (\d+) Zeilen · (\d+) Verbindungen$/u.exec(source)
  if (tthPreview) {
    const glyphs = Number(tthPreview[1])
    const lines = Number(tthPreview[2])
    const joins = Number(tthPreview[3])
    return `${glyphs} ${glyphs === 1 ? 'character' : 'characters'} · ${lines} ${lines === 1 ? 'line' : 'lines'} · ${joins} ${joins === 1 ? 'connection' : 'connections'}`
  }
  const hitPosition = /^(\d+) von (\d+)$/u.exec(source)
  if (hitPosition) return `${hitPosition[1]} of ${hitPosition[2]}`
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
  const canvasWith = /^Zeichenfläche mit (.+)$/u.exec(source)
  if (canvasWith) return `Canvas with ${canvasWith[1]}`
  const currentVersion = /^(FaNotes(?: Web)? \d+(?:\.\d+){2}(?:-beta\.\d+|-nightly\.\d{14}\.[a-f0-9]{7,40})?) ist aktuell$/u.exec(source)
  if (currentVersion) return `${currentVersion[1]} is up to date`
  const availableVersion = /^(FaNotes(?: Web)? \d+(?:\.\d+){2}(?:-beta\.\d+|-nightly\.\d{14}\.[a-f0-9]{7,40})?) ist verfügbar(\.)?$/u.exec(source)
  if (availableVersion) return `${availableVersion[1]} is available${availableVersion[2] ?? ''}`
  const checkedOnExit = /^(FaNotes \d+(?:\.\d+){2}(?:-beta\.\d+|-nightly\.\d{14}\.[a-f0-9]{7,40})?) ist geprüft und wird beim Beenden installiert\.$/u.exec(source)
  if (checkedOnExit) return `${checkedOnExit[1]} is checked and will be installed on exit.`
  const updatedTo = /^Auf Version (\d+(?:\.\d+){2}(?:-beta\.\d+|-nightly\.\d{14}\.[a-f0-9]{7,40})?) aktualisiert$/u.exec(source)
  if (updatedTo) return `Updated to version ${updatedTo[1]}`
  const rolledBack = /^FaNotes (\d+(?:\.\d+){2}(?:-beta\.\d+|-nightly\.\d{14}\.[a-f0-9]{7,40})?) ließ sich nicht starten und wurde zurückgesetzt\. Die automatische Installation wartet auf die nächste Version\.$/u.exec(source)
  if (rolledBack) return `FaNotes ${rolledBack[1]} did not start and was rolled back. Automatic installation waits for the next version.`
  const notInstalled = /^FaNotes (\d+(?:\.\d+){2}(?:-beta\.\d+|-nightly\.\d{14}\.[a-f0-9]{7,40})?) konnte nicht installiert werden\. Die automatische Installation wartet auf die nächste Version\.$/u.exec(source)
  if (notInstalled) return `FaNotes ${notInstalled[1]} could not be installed. Automatic installation waits for the next version.`
  const notInstalledNote = /^FaNotes (\d+(?:\.\d+){2}(?:-beta\.\d+|-nightly\.\d{14}\.[a-f0-9]{7,40})?) wurde nicht installiert\. (.+?) Das Update wird nicht erneut automatisch versucht; du kannst es unter Einstellungen › Updates manuell installieren\.$/u.exec(source)
  if (notInstalledNote) return `FaNotes ${notInstalledNote[1]} was not installed. ${translateCore(notInstalledNote[2])} The update is not retried automatically; you can install it manually under Settings › Updates.`
  const readyToInstall = /^(FaNotes \d+(?:\.\d+){2}(?:-beta\.\d+|-nightly\.\d{14}\.[a-f0-9]{7,40})?) ist installationsbereit$/u.exec(source)
  if (readyToInstall) return `${readyToInstall[1]} is ready to install`
  const downloadingUpdate = /^Update wird geladen · (\d+) %$/u.exec(source)
  if (downloadingUpdate) return `Loading update · ${downloadingUpdate[1]} %`
  const installAndRestart = /^(FaNotes \d+(?:\.\d+){2}(?:-beta\.\d+|-nightly\.\d{14}\.[a-f0-9]{7,40})?) installieren und neu starten$/u.exec(source)
  if (installAndRestart) return `Install ${installAndRestart[1]} and restart`
  const learnedCorrection = /^Korrektur sofort gelernt: (.+)$/u.exec(source)
  if (learnedCorrection) return `Correction learned immediately: ${learnedCorrection[1]}`
  const localAiStatus = /^(.+) verarbeitet die Notiz über (.+)$/u.exec(source)
  if (localAiStatus) return `${localAiStatus[1]} processes the note via ${localAiStatus[2]}`
  const onboardingStep = /^Schritt (\d+): (.+)$/u.exec(source)
  if (onboardingStep) return `Step ${onboardingStep[1]}: ${catalog[onboardingStep[2]] ?? onboardingStep[2]}`
  if (source.startsWith('– ') && catalog[source.slice(2)]) return `– ${catalog[source.slice(2)]}`
  const drafting = translateDraftingReadout(source)
  if (drafting !== null) return drafting
  return null
}

/** German decimal commas in drafting measurements ("2,5 cm", "6,30″") become points. */
const englishMeasure = (text: string) => text.replace(/(\d),(\d)/gu, '$1.$2')

const DRAFTING_TOOL_NAMES: Record<string, string> = { Lineal: 'Ruler', Geodreieck: 'Set square', Zirkel: 'Compass' }

/**
 * Ruler, set square and compass captions, live readouts and panel captions:
 * names are translated, measurements keep their value with English decimals,
 * degree marks stay as they are.
 */
function translateDraftingReadout(source: string): string | null {
  const toolReadout = /^(Lineal|Geodreieck|Zirkel) · (.+)$/u.exec(source)
  if (toolReadout) {
    const rest = englishMeasure(toolReadout[2]).replace(/ · gesperrt$/u, ' · locked')
    return `${DRAFTING_TOOL_NAMES[toolReadout[1]]} · ${rest}`
  }
  const bothEdges = /^(.+) · beide Kanten zeichnen$/u.exec(source)
  if (bothEdges) return `${englishMeasure(bothEdges[1])} · draws along both edges`
  const squareCaption = /^(.+) · Skala ab Mitte, Winkelmesser 0–180°$/u.exec(source)
  if (squareCaption) return `${englishMeasure(squareCaption[1])} · scale from the centre, protractor 0–180°`
  const compassCaption = /^r (.+) · Ø (.+)$/u.exec(source)
  if (compassCaption) return englishMeasure(source)
  const angleRaster = /^Drehen und Zirkelbögen rasten alle (\d+)°$/u.exec(source)
  if (angleRaster) return `Rotation and compass arcs snap every ${angleRaster[1]}°`
  const presetArc = /^Bogen von (\d+)° ab der Mine zeichnen$/u.exec(source)
  if (presetArc) return `Draw a ${presetArc[1]}° arc from the pencil`
  if (/^[+−-]?\d+(?:,\d+)? ?(?:cm|mm|″)$/u.test(source)) return englishMeasure(source)
  return null
}

export function translateUiText(value: string): string {
  if (activeLanguage === 'de' || !catalog || !value.trim()) return value
  const core = value.trim()
  return preserveOuterWhitespace(value, translateCore(core))
}

let searchCatalog: EnglishCatalog | null = null
/** Loads the English names for `uiTextVariants`; true when they came just now. */
export async function loadUiTextVariants(): Promise<boolean> {
  if (searchCatalog) return false
  try { searchCatalog = (await CATALOG_LOADERS.en()).default as EnglishCatalog } catch { return false }
  return true
}

/**
 * A fixed text of the app in every language that is loaded: the one shown first, then the German source and the English
 * text. For searches over names the app itself gives (commands), so that they are found by the name on the screen.
 */
export function uiTextVariants(german: string): string[] {
  const shown = translateUiText(german)
  const english = searchCatalog?.[german]
  return [...new Set([shown, german, ...(english ? [english] : [])])]
}

function ignored(element: Element | null): boolean {
  return Boolean(element?.closest(USER_CONTENT_SELECTOR))
}

/** For the audit tools (lib/audit/windowView.ts): whether a text in this element is a fixed one of the app, in the language shown. */
export async function ownUiTexts(): Promise<(element: Element, text: string) => boolean> {
  const known = new Set(activeLanguage === 'de' ? Object.keys((await CATALOG_LOADERS.en()).default as EnglishCatalog) : Object.values(await loadEnglishCatalog()))
  return (element, text) => known.has(text) && !ignored(element)
}

function translateTextNode(node: Text) {
  if (ignored(node.parentElement)) return
  const current = node.data
  const previous = textSnapshots.get(node)
  const source = previous && (current === previous.source || current === previous.translated)
    ? previous.source
    : current
  const translated = isTranslatedLanguage(activeLanguage) ? translateUiText(source) : source
  textSnapshots.set(node, { source, translated })
  if (current !== translated) node.data = translated
}

function translateAttributes(element: Element) {
  if (ignored(element)) return
  const snapshots = attributeSnapshots.get(element) ?? new Map<string, AttributeSnapshot>()
  for (const attribute of TRANSLATED_ATTRIBUTES) {
    if (userAttribute(element, attribute)) continue
    const current = element.getAttribute(attribute)
    if (current === null) continue
    const previous = snapshots.get(attribute)
    const source = previous && (current === previous.source || current === previous.translated)
      ? previous.source
      : current
    const translated = isTranslatedLanguage(activeLanguage) ? translateUiText(source) : source
    snapshots.set(attribute, { source, translated })
    if (translated !== current) element.setAttribute(attribute, translated)
  }
  if (snapshots.size) attributeSnapshots.set(element, snapshots)
}

function translateTree(root: Node) {
  if (root.nodeType === Node.TEXT_NODE) {
    translateTextNode(root as Text)
    return
  }
  if (!(root instanceof Element) && root !== document) return
  if (root instanceof Element) translateAttributes(root)
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT)
  let node = walker.nextNode()
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) translateTextNode(node as Text)
    else translateAttributes(node as Element)
    node = walker.nextNode()
  }
}

function observeDocument() {
  observer?.disconnect()
  observer = null
  if (!isTranslatedLanguage(activeLanguage)) return
  observer = new MutationObserver((mutations) => {
    const addedRoots: Node[] = []
    for (const mutation of mutations) {
      if (mutation.type === 'characterData') translateTextNode(mutation.target as Text)
      if (mutation.type === 'attributes') translateAttributes(mutation.target as Element)
      mutation.addedNodes.forEach((node) => {
        if (addedRoots.some((root) => root === node || root.contains?.(node))) return
        for (let index = addedRoots.length - 1; index >= 0; index -= 1) {
          if (node.contains?.(addedRoots[index])) addedRoots.splice(index, 1)
        }
        addedRoots.push(node)
      })
    }
    addedRoots.forEach(translateTree)
  })
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [...TRANSLATED_ATTRIBUTES],
  })
}

function updateDocumentLanguage() {
  document.documentElement.lang = activeLanguage === 'en' ? 'en' : `${activeLanguage}-CH`
  document.documentElement.dataset.uiLanguage = activeLanguage
  document.querySelector('link[rel="manifest"]')?.setAttribute(
    'href',
    activeLanguage === 'en' ? './manifest.en.webmanifest' : './manifest.webmanifest',
  )
}

export async function setUiLanguage(nextPreference: UiLanguagePreference): Promise<void> {
  const previousPreference = preference
  const previousLanguage = activeLanguage
  preference = nextPreference
  try { window.localStorage.setItem(STORAGE_KEY, nextPreference) } catch { /* private storage */ }
  activeLanguage = resolveUiLanguage(nextPreference)
  await loadCatalogOrKeepGerman()
  updateDocumentLanguage()
  if (previousPreference === preference && previousLanguage === activeLanguage) return
  observeDocument()
  translateTree(document)
  window.dispatchEvent(new CustomEvent('fanotes:language-changed', { detail: { language: activeLanguage, preference } }))
}

export async function initializeUiLocalization(): Promise<void> {
  // main.tsx renders only after this resolves: a missing catalog must not leave the window blank.
  await loadCatalogOrKeepGerman()
  updateDocumentLanguage()
  observeDocument()

  const nativeConfirm = window.confirm.bind(window)
  const nativeAlert = window.alert.bind(window)
  const nativePrompt = window.prompt.bind(window)
  window.confirm = (message) => nativeConfirm(translateUiText(String(message)))
  window.alert = (message) => nativeAlert(translateUiText(String(message)))
  window.prompt = (message, defaultValue) => nativePrompt(translateUiText(String(message)), defaultValue)
}

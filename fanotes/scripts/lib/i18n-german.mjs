// German detection for UI strings. A string counts as German when it holds an umlaut or sharp s, a German function
// word, a common German UI word, a long word with a German-only ending, or a word of the German vocabulary that the
// English catalog itself defines (see buildVocabulary). Brand names and technical terms that
// legitimately stay German live in i18n-catalog-allow.json, never in the detection itself.
import { readFileSync } from 'node:fs'

const config = JSON.parse(readFileSync(new URL('../i18n-catalog-allow.json', import.meta.url), 'utf8'))

// Function words that are not English words.
const FUNCTION_WORDS = [
  'der', 'die', 'das', 'dem', 'den', 'des', 'und', 'oder', 'für', 'mit', 'ohne', 'von', 'vom', 'bei', 'beim', 'auf', 'aus', 'zum', 'zur',
  'nicht', 'kein', 'keine', 'keinen', 'keinem', 'keiner', 'ein', 'einen', 'einem', 'einer', 'eines', 'ist', 'sind', 'wird', 'werden', 'wurde',
  'wurden', 'haben', 'hatte', 'kann', 'können', 'konnte', 'konnten', 'muss', 'müssen', 'darf', 'sollte', 'bitte', 'noch', 'nur', 'auch',
  'wenn', 'dann', 'als', 'wie', 'wo', 'wer', 'wen', 'wem', 'wohin', 'alle', 'allen', 'aller', 'alles', 'neue', 'neuen', 'neuer', 'neues',
  'wieder', 'jetzt', 'hier', 'dein', 'deine', 'deinen', 'deinem', 'deiner', 'dir', 'dich', 'sich', 'über', 'unter', 'nach', 'vor', 'ins',
  'im', 'mehr', 'viel', 'sehr', 'gerade', 'dieser', 'diese', 'diesen', 'diesem', 'dieses', 'jede', 'jeden', 'jeder', 'jedes', 'beide', 'beiden',
  'andere', 'anderen', 'anderer', 'anderes', 'oben', 'unten', 'rechts', 'mitte', 'sonst', 'oder', 'aber', 'weil', 'damit', 'dass',
  'wurde', 'bereits', 'schon', 'erst', 'zuerst', 'danach', 'davor', 'dabei', 'dafür', 'dazu', 'doch', 'immer', 'nie', 'niemals', 'fehlt',
  'gibt', 'gilt', 'lässt', 'liegt', 'steht', 'stehen', 'bleibt', 'bleiben', 'wählen', 'zwischen', 'während', 'gegen', 'seit', 'bis', 'durch',
  'euch', 'eure', 'unser', 'unsere', 'ihr', 'ihre', 'ihren', 'ihrem', 'ihrer', 'sie', 'wir', 'uns', 'man', 'etwas', 'nichts', 'sowie',
]
// Common German UI words (verbs, nouns, adjectives) that have no umlaut and are not English words.
const UI_WORDS = [
  'abbrechen', 'speichern', 'schliessen', 'bearbeiten', 'umbenennen', 'duplizieren', 'exportieren', 'importieren', 'suchen', 'suche',
  'weiter', 'fertig', 'fehler', 'hinweis', 'hinweise', 'einstellungen', 'einstellung', 'notiz', 'notizen', 'ordner', 'seite', 'seiten', 'datei',
  'dateien', 'ansicht', 'farbe', 'farben', 'stift', 'radierer', 'linie', 'kreis', 'breite', 'titel', 'vorschau', 'auswahl', 'optionen',
  'verlauf', 'vorlage', 'vorlagen', 'aufgabe', 'aufgaben', 'fach', 'stunde', 'stunden', 'heute', 'morgen', 'gestern', 'woche', 'monat', 'hilfe',
  'bild', 'bilder', 'anhang', 'konto', 'anmelden', 'abmelden', 'passwort', 'benutzer', 'benutzername', 'verbindung', 'senden', 'empfangen',
  'teilen', 'freigabe', 'sperren', 'entsperren', 'wiederholen', 'ausschneiden', 'kopieren', 'markieren', 'zeile', 'zeilen', 'spalte', 'spalten',
  'tabelle', 'absatz', 'liste', 'fett', 'kursiv', 'unterstrichen', 'durchgestrichen', 'rahmen', 'hintergrund', 'muster', 'papier', 
  'kariert', 'liniert', 'blanko', 'drucken', 'starten', 'beenden', 'pausieren', 'fortsetzen', 'laden', 'fehlgeschlagen', 'erfolgreich',
  'installieren', 'aktualisieren', 'aktiv', 'inaktiv', 'ja', 'nein', 'neu', 'alle', 'keine', 'zurücksetzen', 'entfernen', 'hinzufügen',
  'anlegen', 'erstellen', 'erstellt', 'gelöscht', 'geändert', 'gespeichert', 'geöffnet', 'verschieben', 'verschoben', 'ablegen', 'wiederherstellen',
  'zusammenführen', 'zusammenfassung', 'beispiel', 'beispiele', 'zeichnen', 'zeichnung', 'schreiben', 'schrift', 'handschrift',
  'tinte', 'farbton', 'dicke', 'stärke', 'abstand', 'ränder', 'ebene', 'ebenen', 'werkzeug', 'werkzeuge', 'leiste', 'menü', 'fenster',
  'tafel', 'blatt', 'buch', 'bücher', 'heft', 'mappe', 'eingang', 'archiv', 'papierkorb', 'sammlung', 'schüler', 'lehrer', 'klasse', 'prüfung',
  'prüfungen', 'noten', 'stundenplan', 'kalender', 'termin', 'termine', 'erinnerung', 'wecker', 'zeit', 'datum', 'uhr', 'minuten',
  'sekunde', 'sekunden', 'tage', 'jahr', 'jahre', 'bereit', 'läuft', 'wartet', 'gestartet', 'beendet', 'abgebrochen', 'verfügbar',
  'nicht', 'ungültig', 'unbekannt', 'unbekannter', 'leer', 'voll', 'verbunden', 'getrennt', 'synchronisiert', 'synchronisieren',
  'schlüssel', 'zugriff', 'berechtigung', 'berechtigungen', 'erlauben', 'verweigern', 'ablehnen', 'annehmen', 'bestätigen', 'überspringen',
  'zurück', 'vor', 'weiter', 'anzeigen', 'ausblenden', 'einblenden', 'aufklappen', 'einklappen', 'ausklappen', 'vergrößern', 'verkleinern',
  'übernehmen', 'verwerfen', 'vergleichen', 'wählen', 'auswählen', 'öffnen', 'schließen', 'löschen', 'ändern', 'prüfen', 'laden', 'lädt',
]
const GERMAN_SUFFIX = /^[\p{L}-]{6,}(?:ung|ungen|keit|keiten|heit|heiten|schaft|schaften|lich|liche|lichen|licher|liches|ieren|iert|ierte|ierten|isch|ische|ischen|gkeit)$/iu

// The catalog is the best dictionary of the app's German: every word of a catalog key that is not also an English word
// of any catalog value is German vocabulary. Words that merely start like such a word (the first five letters, when no
// English catalog word starts that way) count too, so a new inflected form ("Befehl" next to "Befehle") is caught
// before it is translated. This is what flags single-word labels without an umlaut ("Sortieren", "Technik").
const buildVocabulary = () => {
  const catalog = JSON.parse(readFileSync(new URL('../../resources/i18n/en.json', import.meta.url), 'utf8'))
  const wordsIn = (text) => (text.match(/\p{L}[\p{L}'’-]*/gu) ?? []).map((word) => word.toLowerCase())
  const english = new Set()
  const englishStems = new Set()
  for (const value of Object.values(catalog)) {
    for (const word of wordsIn(value)) {
      english.add(word)
      if (word.length >= 5) englishStems.add(word.slice(0, 5))
    }
  }
  const german = new Set()
  const germanStems = new Set()
  for (const [key, value] of Object.entries(catalog)) {
    if (key === value) continue
    for (const word of wordsIn(key)) {
      if (word.length < 4 || english.has(word)) continue
      german.add(word)
      if (word.length >= 5) germanStems.add(word.slice(0, 5))
    }
  }
  return { german, germanStems, englishStems }
}
const vocabulary = buildVocabulary()
const inVocabulary = (lower) => vocabulary.german.has(lower)
  || (lower.length >= 6 && vocabulary.germanStems.has(lower.slice(0, 5)) && !vocabulary.englishStems.has(lower.slice(0, 5)))

const functionWords = new Set(FUNCTION_WORDS)
const uiWords = new Set(UI_WORDS)
const allowWords = new Set((config.allowWords ?? []).map((word) => word.toLowerCase()))
const allowStrings = new Set(config.allowStrings ?? [])
const allowPatterns = (config.allowPatterns ?? []).map((pattern) => new RegExp(pattern, 'u'))

/** Words of a string (letters only), without URLs and code-looking tokens. */
const wordsOf = (text) => text.replace(/https?:\/\/\S+/gu, ' ').replace(/[\p{L}\p{N}_-]+\.(?:md|json|png|jpe?g|svg|ts|tsx|cjs|mjs|js|log|py|txt|zip|famd|pdf|html|css|yml|yaml)\b/gu, ' ').replace(/[\p{L}\p{N}_-]*[_/\\@=][\p{L}\p{N}_/\\@=.-]*/gu, ' ').match(/[\p{L}][\p{L}'’-]*/gu) ?? []

export const isAllowedString = (text) => allowStrings.has(text) || allowPatterns.some((pattern) => pattern.test(text))

/** Reasons a string reads as German (empty when it does not). */
export const germanReasons = (text) => {
  const reasons = []
  for (const word of wordsOf(text)) {
    const lower = word.toLowerCase()
    if (allowWords.has(lower)) continue
    if (/[äöüß]/iu.test(word)) { reasons.push(word); continue }
    if (functionWords.has(lower) || uiWords.has(lower) || inVocabulary(lower)) { reasons.push(word); continue }
    if (GERMAN_SUFFIX.test(word) && !/^(?:\p{Lu}[\p{Ll}]*)?(?:[a-z]+ing)$/u.test(word)) reasons.push(word)
  }
  return reasons
}

export const looksGerman = (text) => !isAllowedString(text) && germanReasons(text).length > 0

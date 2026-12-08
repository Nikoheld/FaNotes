'use strict'

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { localizeDialogOptions, localizeText, resolveLanguage } = require('./i18n.cjs')

const i18nDir = path.join(__dirname, '..', 'resources', 'i18n')
const readCatalog = (language) => JSON.parse(fs.readFileSync(path.join(i18nDir, `${language}.json`), 'utf8'))

// Strings that go through the unit rules (applyEnglishUnits) rather than the catalog.
const UNIT_SAMPLES = [
  'Holt 3/10', 'Lädt hoch 1/2', 'Prüft 7/7', 'Allgemein: Einstellungen öffnen', 'Mathematik: Notiz öffnen',
  'Finde alles wieder', 'Pinsel', 'Farben', 'Piktogramme', 'Bleistift', 'Kalligrafie', 'Textmarker', 'Aquarell',
  'Fineliner: klar & präzise', 'Spray: feine Partikel', 'Breite', 'Deckkraft', 'Aktueller Strich', 'Strich', '1 Strich',
  '5 Striche', 'Zeilenabstand', 'Datenerfassung', 'Frei', 'Ausgewogen', 'Sammlung', 'Erkennung testen',
  'In FaNotes integriert', 'Training & Modell', 'Training &amp; Modell', 'Trainingspaket', 'Was steckt im Paket?',
  'Zeichenstudio', '12 Werkzeuge', '4 im Verlauf', 'GlyphenWerk · Pinsel', 'Schreibe „', 'Schreibe „ä“', 'Farbe Rot',
  'Zeichenfarbe Blau', 'Pinsel Spezialtinte', 'Bild einfügen', '1 Zeichen · 2 Zeilen · 1 Verbindungen',
  '3 Zeichen · 1 Zeilen · 0 Verbindungen', '1 Muster', '7 Muster', '1 Beispiele direkt in FaNotes aktiv',
  '"id" (Abc) darf nur Kleinbuchstaben, Ziffern und Bindestriche enthalten (2-64 Zeichen).',
  'Unbekannte Berechtigung "x".', 'Ungültige Add-on-ID: Q',
  'Die Updateprüfung von github.com wurde mit HTTP 302 umgeleitet nach x.y („T“). So blockiert oft ein Schul-WLAN oder eine Anmeldeseite den Update-Server.',
  'Der Name a.b ließ sich nicht auflösen (ENOTFOUND). Das Schul-WLAN filtert oder unterdrückt die Namensauflösung für den Update-Server.',
  'HTTP 407 (Proxy-Anmeldung)', 'Filterseite „X“', 'Unbenannte Notiz', 'Neuer Ordner', 'Kopie', 'Buch · Kopie',
  'Fehler: Datei nicht gefunden, bitte erneut versuchen.', '  Pinsel  ', '', '   ', 'unbekannter Text ohne Übersetzung',
]

function corpus() {
  const keys = new Set(UNIT_SAMPLES)
  for (const language of ['en', 'fr', 'it']) for (const key of Object.keys(readCatalog(language))) keys.add(key)
  return [...keys]
}

test('translations of the whole catalog corpus stay byte-identical (characterization)', () => {
  const hash = crypto.createHash('sha256')
  for (const language of ['de', 'en', 'fr', 'it', 'xx']) {
    for (const source of corpus()) hash.update(`${language}\u0000${source}\u0000${localizeText(source, language)}\n`)
  }
  assert.equal(hash.digest('hex'), '04762c00fd3dd87c7cb5f10c90a7ceb0d1112ab34e9aa60402df1adf383af53f')
})

test('resolveLanguage picks a translated language or falls back to English', () => {
  assert.equal(resolveLanguage('de'), 'de')
  assert.equal(resolveLanguage('fr'), 'fr')
  assert.equal(resolveLanguage('system', 'it_CH.UTF-8'), 'it')
  assert.equal(resolveLanguage('system', 'de-AT'), 'de')
  assert.equal(resolveLanguage('system', 'pt-BR'), 'en')
  assert.equal(resolveLanguage('klingon', 'fr'), 'fr')
})

test('text that equals an Object.prototype member is not looked up in the catalog', () => {
  for (const language of ['en', 'fr', 'it']) {
    for (const word of ['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__', 'isPrototypeOf']) {
      assert.equal(localizeText(word, language), word, `${language}: ${word}`)
      assert.equal(localizeText(`  ${word} `, language), `  ${word} `)
    }
  }
})

test('dialog options localize title, message, buttons and filter names only', () => {
  const options = { title: 'Neuer Ordner', message: 'Kopie', buttons: ['Pinsel'], filters: [{ name: 'Farben', extensions: ['md'] }], defaultPath: 'Kopie' }
  const localized = localizeDialogOptions(options, 'en')
  assert.equal(localized.title, 'New folder')
  assert.deepEqual(localized.filters[0].extensions, ['md'])
  assert.equal(localized.defaultPath, 'Kopie')
  assert.equal(localizeDialogOptions(options, 'de'), options)
  assert.equal(options.title, 'Neuer Ordner', 'the input object is not mutated')
})

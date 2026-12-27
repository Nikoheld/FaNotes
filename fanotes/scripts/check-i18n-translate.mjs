import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)
const { localizeText } = require('../electron/i18n.cjs')

const GERMAN_LEFTOVER = /[ÄÖÜäöüß]|\b(?:der|die|das|und|oder|für|ohne|bitte|zurück|weiter|fertig|sitzung|einstell|handschrift|verlinkung|experimentell|auspoppen|anpassung|optionen|blatt|schreibmodus|stiftmodus|werkzeuge|finde|pinsel|farben|piktogramme|bleistift|kalligrafie|textmarker|aquarell|deckkraft|verlauf|sammlung|ausgewogen|zeilenabstand|datenerfassung|muster|paket|modell|integriert|verbindungen|trainingspaket|aktueller|strich|frei|breite|erfassen)\b|Vault-Wurzel/iu

const CHROME = [
  'Experimentell',
  'Experimentelle Funktionen',
  'Neue Funktionen, die sich noch ändern können',
  'Handschrift zu Text',
  'Hausaufgaben API',
  'Notiz-Backup',
  'Send Data',
  'Remote Support',
  'Sitzung starten',
  'Sitzung beenden',
  'Code kopieren',
  'Sitzungscode',
  'Buch',
  'Buch hinzufügen',
  'Buch entfernen',
  'Buchansicht',
  'Buchplatzierung',
  'Buch schließen',
  'Links',
  'Rechts',
  'Oben',
  'Unten',
  'Auspoppen',
  'Notizen im Buch',
  'Verlinkung',
  'Verlinkung setzen',
  'Verlinkung entfernen',
  'Backup',
  'Weiteres Backup',
  'Darstellung',
  'Editor',
  'Stift & Erkennung',
  'Dateien & Vault',
  'Bedienung',
  'Erweitert',
  'FaNotes-Vault auswählen',
  'FaNotes ist abgestürzt',
  'PDF-Buch zum Fach hinzufügen',
  'Einrichtungsschritte',
  'Neue Notiz',
  'Einstellungen öffnen',
  'Fehler melden',
  'Glas-Effekte',
  'Notiz herunterladen',
  'Unfertige Erkennung: Ergebnisse können falsch sein. GlyphenWerk-Training und Text → Handschrift bleiben unabhängig von diesem Schalter nutzbar.',
  'Blatt',
  'Schreibmodus',
  'Stiftmodus',
  'Werkzeuge',
  'Oberste Ebene',
  'Auf der obersten Ebene',
  'Finde alles wieder',
  'Pinsel',
  'Farben',
  'Piktogramme',
  'Bleistift',
  'Kalligrafie',
  'Textmarker',
  'Aquarell',
  'Deckkraft',
  'Aktueller Strich',
  'Zeilenabstand',
  'Datenerfassung',
  'Frei',
  'Ausgewogen',
  'Sammlung',
  'Erkennung testen',
  'Exportieren',
  'In FaNotes integriert',
  'Training & Modell',
  'Was steckt im Paket?',
  'Trainingspaket',
  'GlyphenWerk · Erkennung testen',
  'GlyphenWerk · Sammlung',
  '1 im Verlauf',
  '8 im Verlauf',
  'Schreibe „∫“',
  '3 Zeichen · 1 Zeilen · 2 Verbindungen',
  '0 Muster',
  '4 Beispiele direkt in FaNotes aktiv',
  'Die Einstellungen sind abgestürzt',
  'Add-ons können nur Textnotizen schreiben.',
  'Nur https:// Links können geöffnet werden.',
  'Befehls-IDs dürfen nur Buchstaben, Ziffern, Punkte, Doppelpunkte und Bindestriche enthalten.',
  'Die Stiftebene ist abgestürzt',
  'Lädt hoch',
  'Holt',
  'Prüft',
  'Ungültige Add-on-ID.',
  'Ungültiger Verlaufseintrag.',
  'Ungültige Vault-ID.',
  'Kalender konnte nicht gespeichert werden.',
  'gemeinsame Tastatur- und Handschriftseite',
  'manifest.json muss ein JSON-Objekt sein.',
  'Die Berechtigung "network" braucht mindestens einen Eintrag in "networkHosts".',
]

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
    /* Node 22 navigator is a getter; i18n.ts reads window.navigator via systemLanguage through navigator global in browser only. */
  }
}

const server = await createServer({
  root: appRoot,
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

installDom()
const i18n = await server.ssrLoadModule('/src/i18n.ts')

const runOnce = async () => {
  await i18n.setUiLanguage('de')
  for (const source of CHROME) {
    assert.equal(i18n.translateUiText(source), source, `German renderer changed «${source}»`)
    assert.equal(localizeText(source, 'de'), source, `German main process changed «${source}»`)
  }

  await i18n.setUiLanguage('en')
  const english = []
  for (const source of CHROME) {
    const rendered = i18n.translateUiText(source)
    const main = localizeText(source, 'en')
    assert.notEqual(rendered.trim(), '', `empty renderer translation for «${source}»`)
    assert.match(rendered, /\S/u)
    if (GERMAN_LEFTOVER.test(rendered) && rendered === source && /[ÄÖÜäöüß]/.test(source)) {
      throw new Error(`Renderer left German chrome untranslated: «${source}» → «${rendered}»`)
    }
    if (GERMAN_LEFTOVER.test(rendered)) {
      throw new Error(`Renderer English leftover in «${source}»: «${rendered}»`)
    }
    if (GERMAN_LEFTOVER.test(main)) {
      throw new Error(`Main-process English leftover in «${source}»: «${main}»`)
    }
    assert.equal(rendered, main, `renderer and main disagree on «${source}»`)
    english.push({ source, rendered, main })
  }

  assert.equal(i18n.translateUiText('Experimentell'), 'Experimental')
  assert.equal(localizeText('GitHub hat zu viele Anfragen gemeldet. FaNotes versucht es später erneut.', 'en'), 'GitHub reported too many requests. FaNotes will try again later.')
  assert.equal(localizeText('Der Update-Download von fanotes.fasrv.ch wurde mit HTTP 403 abgewiesen.', 'en'), 'The update download from fanotes.fasrv.ch was rejected with HTTP 403.')
  assert.equal(localizeText('Die Updateprüfung von api.github.com wurde mit HTTP 403 abgewiesen („Gesperrt“). Ein Schul- oder Netzfilter blockiert api.github.com.', 'en'), 'The update check from api.github.com was rejected with HTTP 403 (“Gesperrt”). A school or network filter is blocking api.github.com.')
  assert.equal(localizeText('Experimentell', 'en'), 'Experimental')
  assert.equal(i18n.translateUiText('Buch schließen'), 'Close book')
  assert.equal(localizeText('Links', 'en'), 'Left')
  assert.equal(i18n.translateUiText('Anpassung · 5 Optionen'), 'Customization · 5 options')
  assert.equal(i18n.translateUiText('PDF-Seite 3'), 'PDF page 3')
  assert.equal(i18n.translateUiText('Blatt'), 'Sheet')
  assert.equal(i18n.translateUiText('Schreibmodus'), 'Writing mode')
  assert.equal(i18n.translateUiText('Stiftmodus'), 'Pen mode')
  assert.equal(i18n.translateUiText('Werkzeuge'), 'Tools')
  assert.equal(i18n.translateUiText('Auf der obersten Ebene'), 'At the top level')
  assert.equal(
    i18n.translateUiText('Welcome.md · Umschalt+Klick öffnet rechts · Ziehen zum Verschieben'),
    'Welcome.md · Shift+click opens on the right · Drag to move',
  )
  assert.equal(i18n.translateUiText('Befehl suchen'), 'Search commands')
  assert.equal(i18n.translateUiText('Ein Update ist verfügbar.'), 'An update is available.')
  assert.equal(i18n.translateUiText('2 Updates sind verfügbar.'), '2 updates are available.')
  assert.equal(i18n.translateUiText('FaNotes 2026.10.2 ist verfügbar.'), 'FaNotes 2026.10.2 is available.')
  assert.equal(i18n.translateUiText('FaNotes 2026.10.2 ist verfügbar'), 'FaNotes 2026.10.2 is available')
  assert.equal(i18n.translateUiText('FaNotes 2026.10.2 ist geprüft und wird beim Beenden installiert.'), 'FaNotes 2026.10.2 is checked and will be installed on exit.')
  assert.equal(i18n.translateUiText('FaNotes 2026.10.2 ist installationsbereit'), 'FaNotes 2026.10.2 is ready to install')
  assert.equal(i18n.translateUiText('Update wird geladen · 40 %'), 'Loading update · 40 %')
  assert.equal(i18n.translateUiText('FaNotes 2026.10.2 installieren und neu starten'), 'Install FaNotes 2026.10.2 and restart')
  assert.equal(i18n.translateUiText('11 von 11 ausgewählt'), '11 of 11 selected')
  assert.equal(i18n.translateUiText('2 von 5 ausgewählt'), '2 of 5 selected')
  assert.equal(i18n.translateUiText('von'), 'from')
  assert.equal(i18n.translateUiText('1 Wörter'), '1 word')
  assert.equal(i18n.translateUiText('2 Wörter'), '2 words')
  assert.equal(i18n.translateUiText('Möglicher Rechtschreibfehler · Deutsch'), 'Possible spelling mistake · German')
  assert.equal(i18n.translateUiText('Möglicher Rechtschreibfehler · Englisch'), 'Possible spelling mistake · English')
  assert.equal(
    i18n.translateUiText('Welcome.md, angeheftet, in der zweiten Spalte, nicht gespeicherte Änderungen'),
    'Welcome.md, pinned, in the second pane, unsaved changes',
  )
  assert.equal(i18n.translateUiText('Welcome.md, nicht gespeicherte Änderungen'), 'Welcome.md, unsaved changes')
  assert.equal(localizeText('Blatt', 'en'), 'Sheet')
  assert.equal(localizeText('Werkzeuge', 'en'), 'Tools')
  assert.equal(localizeText('Oberste Ebene', 'en'), 'Top level')
  assert.equal(i18n.translateUiText('Finde alles wieder'), 'Find everything again')
  assert.equal(i18n.translateUiText('1 im Verlauf'), '1 in history')
  // The background "gradient" and the history of versions are one word in German, not elsewhere.
  assert.match(readFileSync(new URL('../src/components/SettingsModal.tsx', import.meta.url), 'utf8'), /id: 'gradient', label: 'Farbverlauf'/u)
  assert.equal(i18n.translateUiText('Farbverlauf'), 'Gradient')
  assert.equal(i18n.translateUiText('Verlauf'), 'History')
  assert.equal(i18n.translateUiText('Öffne eine Notiz im Editor, um sie zu formatieren.'), 'Open a note in the editor to format it.')
  assert.equal(i18n.translateUiText('GlyphenWerk · Erkennung testen'), 'GlyphenWerk · Test recognition')
  assert.equal(i18n.translateUiText('Pinsel'), 'Brush')
  assert.equal(i18n.translateUiText('Zeilenabstand'), 'Line spacing')
  assert.equal(i18n.translateUiText('Schreibe „∫“'), 'Write “∫”')
  assert.equal(i18n.translateUiText('Datenerfassung'), 'Data capture')
  assert.equal(i18n.translateUiText('In FaNotes integriert'), 'Built into FaNotes')
  assert.equal(i18n.translateUiText('3 Zeichen · 1 Zeilen · 2 Verbindungen'), '3 characters · 1 line · 2 connections')
  assert.equal(i18n.translateUiText('0 Muster'), '0 patterns')
  assert.equal(i18n.translateUiText('Bleistift: weich texturiert'), 'Pencil: softly textured')
  assert.equal(i18n.translateUiText('Pinsel: dynamischer Druck'), 'Brush: dynamic pressure')
  assert.equal(i18n.translateUiText('Textmarker: transparent'), 'Highlighter: transparent')
  assert.equal(i18n.translateUiText('Aquarell: lasierende Kanten'), 'Watercolor: glazing edges')
  // Drafting tools: names translate, measurements keep their value with English decimals.
  assert.equal(i18n.translateUiText('Lineal'), 'Ruler')
  assert.equal(i18n.translateUiText('Geodreieck'), 'Set square')
  assert.equal(i18n.translateUiText('Zirkel'), 'Compass')
  assert.equal(i18n.translateUiText('Lineal · 16 cm · 30°'), 'Ruler · 16 cm · 30°')
  assert.equal(i18n.translateUiText('Lineal · 16 cm × 2,6 cm · 0°'), 'Ruler · 16 cm × 2.6 cm · 0°')
  assert.equal(i18n.translateUiText('Lineal · +3,2 cm · 0°'), 'Ruler · +3.2 cm · 0°')
  assert.equal(i18n.translateUiText('Geodreieck · −3 cm · 45°'), 'Set square · −3 cm · 45°')
  assert.equal(i18n.translateUiText('Zirkel · r 2,5 cm · gesperrt'), 'Compass · r 2.5 cm · locked')
  assert.equal(i18n.translateUiText('Zirkel · r 2,5 cm · 90°'), 'Compass · r 2.5 cm · 90°')
  assert.equal(i18n.translateUiText('25 cm · beide Kanten zeichnen'), '25 cm · draws along both edges')
  assert.equal(i18n.translateUiText('16 cm × 2,6 cm · beide Kanten zeichnen'), '16 cm × 2.6 cm · draws along both edges')
  assert.equal(i18n.translateUiText('Breite ändern (Alt: halbe Millimeter)'), 'Change the width (Alt: half a millimetre)')
  assert.equal(i18n.translateUiText('Abstand der beiden Zeichenkanten'), 'Distance between the two drawing edges')
  assert.equal(i18n.translateUiText('16 cm · Skala ab Mitte, Winkelmesser 0–180°'), '16 cm · scale from the centre, protractor 0–180°')
  assert.equal(i18n.translateUiText('r 2,5 cm · Ø 5 cm'), 'r 2.5 cm · Ø 5 cm')
  assert.equal(i18n.translateUiText('Drehen und Zirkelbögen rasten alle 15°'), 'Rotation and compass arcs snap every 15°')
  assert.equal(i18n.translateUiText('Bogen von 90° ab der Mine zeichnen'), 'Draw a 90° arc from the pencil')
  assert.equal(i18n.translateUiText('6,30″'), '6.30″')
  assert.equal(i18n.translateUiText('An Lineal anlegen'), 'Attach to ruler')
  assert.equal(localizeText('Zeichenhilfen', 'en'), 'Drafting tools')
  assert.equal(i18n.translateUiText('Die Einstellungen sind abgestürzt'), 'Settings have crashed')
  assert.equal(localizeText('Die Stiftebene ist abgestürzt', 'en'), 'The pen layer has crashed')
  assert.equal(i18n.translateUiText('Holt 3/10'), 'Fetching 3/10')
  assert.equal(localizeText('Lädt hoch 1/4', 'en'), 'Uploading 1/4')
  assert.equal(i18n.translateUiText('Prüft 2/2'), 'Checking 2/2')
  assert.equal(localizeText('Prüft 2/2', 'en'), 'Checking 2/2')
  // Sync status label: the pause the server asked for, and changes that wait for an open or unreadable note.
  assert.equal(i18n.translateUiText('Sync pausiert – geht um 14:32 weiter'), 'Sync paused – resumes at 14:32')
  assert.equal(i18n.translateUiText('62 Notizen im neuen Format warten'), '62 notes in the new format are waiting')
  assert.equal(i18n.translateUiText('2 Änderungen von anderen Geräten warten · 1 Notiz im neuen Format wartet'), '2 changes from other devices are waiting · 1 note in the new format is waiting')
  assert.equal(i18n.translateUiText('Synchron · 1 Änderung von einem anderen Gerät wartet'), 'In sync · 1 change from another device is waiting')
  assert.equal(i18n.translateUiText('Synchron · 3 Änderungen von anderen Geräten warten'), 'In sync · 3 changes from other devices are waiting')
  assert.equal(i18n.translateUiText('Sync pausiert – geht um 09:05 weiter · 2 Änderungen von anderen Geräten warten'), 'Sync paused – resumes at 09:05 · 2 changes from other devices are waiting')
  assert.equal(i18n.translateUiText('Sync · ada@example.com · Sync pausiert – geht um 14:32 weiter'), 'Sync · ada@example.com · Sync paused – resumes at 14:32')
  assert.equal(i18n.translateUiText('Ungültige Add-on-ID: demo'), 'Invalid add-on ID: demo')
  assert.equal(localizeText('Ungültige Add-on-ID: demo', 'en'), 'Invalid add-on ID: demo')
  assert.equal(i18n.translateUiText('Kalender konnte nicht gespeichert werden.'), 'The calendar could not be saved.')
  assert.equal(i18n.translateUiText('gemeinsame Tastatur- und Handschriftseite'), 'shared keyboard and handwriting page')
  assert.equal(
    i18n.translateUiText('"id" (Bad) darf nur Kleinbuchstaben, Ziffern und Bindestriche enthalten (2-64 Zeichen).'),
    '"id" (Bad) may only contain lowercase letters, digits, and hyphens (2-64 characters).',
  )
  assert.equal(
    localizeText('Unbekannte Berechtigung "shell".', 'en'),
    'Unknown permission "shell".',
  )
  assert.equal(
    i18n.translateUiText('Die Updateprüfung von fanotes.fasrv.ch endete mit HTTP 500.'),
    'The update check from fanotes.fasrv.ch ended with HTTP 500.',
  )
  assert.equal(
    localizeText('Die Updateprüfung von fanotes.fasrv.ch endete mit HTTP 500.', 'en'),
    'The update check from fanotes.fasrv.ch ended with HTTP 500.',
  )
  assert.equal(i18n.translateUiText('Vorlagen: Cornell öffnen'), 'Vorlagen: open Cornell')
  assert.equal(localizeText('Vorlagen: Cornell öffnen', 'en'), 'Vorlagen: open Cornell')
  assert.equal(i18n.translateUiText('Allgemein: Willkommen öffnen'), 'General: open Willkommen')
  assert.equal(localizeText('Allgemein: Willkommen öffnen', 'en'), 'General: open Willkommen')

  // French and Italian: renderer and main process read the same German -> target catalogs; the OS locale picks them.
  const { resolveLanguage } = require('../electron/i18n.cjs')
  assert.equal(resolveLanguage('system', 'fr_CH.UTF-8'), 'fr')
  assert.equal(resolveLanguage('system', 'it-CH'), 'it')
  assert.equal(resolveLanguage('system', 'es-ES'), 'en')
  assert.equal(resolveLanguage('fr', 'de-CH'), 'fr')
  for (const language of ['fr', 'it']) {
    const catalog = JSON.parse(readFileSync(new URL(`../resources/i18n/${language}.json`, import.meta.url), 'utf8'))
    await i18n.setUiLanguage(language)
    assert.equal(i18n.getUiLanguage(), language)
    for (const source of ['Neue Notiz', 'Einstellungen öffnen', 'Notiz herunterladen', 'Handschrift zu Text']) {
      assert.ok(catalog[source], `${language}.json lacks ${source}`)
      assert.equal(i18n.translateUiText(source), catalog[source])
      assert.equal(localizeText(source, language), catalog[source])
    }
    assert.equal(i18n.translateUiText('  Neue Notiz '), `  ${catalog['Neue Notiz']} `)
    assert.equal(i18n.uiText('Neue Notiz', 'New note'), catalog['Neue Notiz'])
    // Composed sentences go through the template rules and the count phrases.
    assert.notEqual(i18n.translateUiText('3 von 5 Seiten'), '3 von 5 Seiten')
    assert.match(i18n.translateUiText('3 von 5 Seiten'), /^3 \S+ 5 \S+$/u)
    assert.notEqual(i18n.translateUiText('2 Notizen'), '2 Notizen')
    assert.notEqual(i18n.translateUiText('12 von 12 ausgewählt'), '12 von 12 ausgewählt')
    // Sentences with values go through uiFormat: the German text with placeholders is the catalog key.
    assert.equal(i18n.uiFormat('„{p1}“ von {p2} ist jetzt da.', '“{p1}” from {p2} is now here.', { p1: 'Mathe', p2: 'Anna' }), catalog['„{p1}“ von {p2} ist jetzt da.'].replace('{p1}', 'Mathe').replace('{p2}', 'Anna'))
    assert.ok(!/\b(?:is now here|from)\b/u.test(i18n.uiFormat('„{p1}“ von {p2} ist jetzt da.', '“{p1}” from {p2} is now here.', { p1: 'Mathe', p2: 'Anna' })), `${language}: uiFormat fell back to English`)
    assert.equal(i18n.getUiDateLocale(), language === 'fr' ? 'fr-CH' : 'it-CH')
    // Calendar reminder summary ("Noch 3 Termine.") and the share age must not stay German or English in fr and it.
    assert.notEqual(i18n.translateUiText('Noch 3 Termine.'), 'Noch 3 Termine.', `${language}: the "more events" reminder line stays German`)
    const messages = await server.ssrLoadModule('/src/lib/schulnetz/messages.ts')
    const note = messages.notificationsFor([{ kind: 'lesson-cancelled', key: 'k', subject: 'Math', when: '2026-12-09T08:00', detail: '', mark: null }], { master: true, grades: true, timetable: true, exams: true, showGrade: false })[0]
    assert.ok(!/\b(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/u.test(note.body), `${language}: the Kanti+ notification names the weekday in English: ${note.body}`)
    const shareUx = await server.ssrLoadModule('/src/lib/sync/shareUx.ts')
    const now = Date.parse('2026-12-09T12:00:00Z')
    for (const created of ['2026-12-09T11:55:00Z', '2026-12-09T09:00:00Z', '2026-12-06T12:00:00Z', '2026-11-01T12:00:00Z']) {
      const age = shareUx.shareAgeLabel(created, now)
      assert.ok(age && !/\b(?:ago|vor)\b/u.test(age), `${language}: the share age is neither French nor Italian: ${age}`)
    }
  }
  await i18n.setUiLanguage('en')
  assert.equal(i18n.uiFormat('{p1} ausgewählt', '{p1} selected', { p1: 3 }), '3 selected')
  assert.equal(i18n.getUiDateLocale(), 'en-GB')
  await i18n.setUiLanguage('de')
  assert.equal(i18n.uiFormat('{p1} ausgewählt', '{p1} selected', { p1: 3 }), '3 ausgewählt')
  assert.equal(i18n.getUiDateLocale(), 'de-CH')
  await i18n.setUiLanguage('en')

  return { chrome: CHROME.length, samples: english.length }
}

try {
  const first = await runOnce()
  const second = await runOnce()
  assert.deepEqual(first, second)
  console.log(JSON.stringify({ ...first, renderer: 'translateUiText', main: 'localizeText' }))
  console.log('i18n-translate ok')
} finally {
  await server.close()
}

// QA F-1/F-5/F-6/F-8: user-chosen names must never be translated inside UI sentences, and the
// English search-count wording must be consistent. Run: node scripts/check-i18n-user-content.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const storage = new Map([['fanotes.uiLanguage', 'en']])
const windowStub = {
  localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, String(value)) } },
  dispatchEvent: () => true,
  addEventListener: () => undefined,
  setTimeout,
  clearTimeout,
  requestIdleCallback: (callback) => { callback(); return 0 },
  MutationObserver: class { observe() {} disconnect() {} },
  CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail } },
  navigator: { language: 'en-US', languages: ['en-US'] },
}
globalThis.window = windowStub
globalThis.document = { documentElement: { lang: '', dataset: {} }, querySelector: () => null, createTreeWalker: () => ({ nextNode: () => null }), body: {} }
globalThis.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 }
globalThis.NodeFilter = { SHOW_ELEMENT: 1, SHOW_TEXT: 4 }
globalThis.Element = class Element {}
globalThis.Text = class Text {}
globalThis.MutationObserver = windowStub.MutationObserver
try { Object.defineProperty(globalThis, 'navigator', { value: windowStub.navigator, configurable: true }) } catch { /* getter */ }

const server = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const i18n = await server.ssrLoadModule('/src/i18n.ts')
  await i18n.setUiLanguage('en')
  i18n.warmUiTranslator()
  const t = i18n.translateUiText

  // Names that are also catalog words: they must survive in every sentence shape that embeds a name.
  const names = ['Seiten', 'Datei', 'Hausaufgaben', 'Einstellungen', 'MeineDatei', 'Projekte', 'Ordner', 'Zeichen']
  const shapes = [
    (n) => `PDF „${n}“ ist jetzt eine Notiz.`,
    (n) => `Aktionen für ${n}`,
    (n) => `Neue Notiz in ${n}`,
    (n) => `Notiz „${n}“ gespeichert`,
    (n) => `Ordner „${n}“ gelöscht`,
    (n) => `„${n}“ in die oberste Ebene verschoben.`,
    (n) => `Konflikt bei „${n}“: die lokale Fassung liegt jetzt unter „${n} (Konflikt)“.`,
    (n) => `Sync abgeschlossen (3 hochgeladen, 1 gelöscht): ${n}`,
    (n) => `Die Datei „${n}“ kam beschädigt vom Server.`,
    (n) => `Löschen: „${n}“ · Seiten · Datei`,
    (n) => `„${n}“ (Ordner), Notiz`,
    // FN-47: a path and a name before a verb of the interface.
    (n) => `/home/${n}/Schule`,
    (n) => `C:\\${n}\\Schule`,
    (n) => `${n}: Cornell öffnen`,
    (n) => `${n} schließen`,
  ]
  const kept = (language) => {
    for (const name of [...names, 'Abbrechen', 'Löschen', 'Fach']) {
      for (const shape of shapes) {
        // "Datei schließen" and "Einstellungen schließen" are fixed texts of the app.
        if (catalogs[language][shape(name)] !== undefined) continue
        const out = t(shape(name))
        assert.ok(out.includes(name), `${language}: user name «${name}» was changed: «${shape(name)}» -> «${out}»`)
      }
    }
  }
  const catalogs = Object.fromEntries(['en', 'fr', 'it'].map((language) => [language, JSON.parse(fs.readFileSync(new URL(`../resources/i18n/${language}.json`, import.meta.url), 'utf8'))]))
  for (const language of ['fr', 'it', 'en']) {
    await i18n.setUiLanguage(language)
    i18n.warmUiTranslator()
    kept(language)
  }

  // Word-internal substrings and glued names never turn into catalog translations.
  assert.equal(t('PDF „MeineDatei“ ist jetzt eine Notiz.').includes('Meine'), true)
  assert.doesNotMatch(t('PDF „MeineDatei“ ist jetzt eine Notiz.'), /MoneFile|one note/u)
  assert.doesNotMatch(t('Zeichenfläche mit 5 Zeichen'), /Sign\b/u)

  // F-5: one wording for search counts.
  assert.equal(t('1 Treffer'), '1 match')
  assert.equal(t('5 Treffer'), '5 matches')
  assert.doesNotMatch(t('Treffer'), /^Hit$/u)

  // F-2: composed sync/crash lines are English, names stay as written.
  assert.equal(t('Sync abgeschlossen (3 hochgeladen, 1 gelöscht).'), 'Sync finished (3 uploaded, 1 deleted).')
  assert.equal(t('Konflikt bei „Seiten“: die lokale Fassung liegt jetzt unter „Datei (Konflikt)“.'), 'Conflict in “Seiten”: the local version is now saved as “Datei (Konflikt)”.')
  assert.equal(t('Bitte beschreibe den Fehler kurz. Die letzten fünf Minuten müssen am Bericht hängen.').startsWith('Please describe'), true)

  // F-8: touch devices must not be forced to a 940px canvas; desktop windows keep the minimum.
  const css = fs.readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')
  assert.match(css, /body \{ min-width: 940px;/u)
  assert.match(css, /@media \(max-width: 939px\) and \(pointer: coarse\) \{ body \{ min-width: 0;/u)
  console.log('i18n user-content check passed')
} finally {
  await server.close()
}

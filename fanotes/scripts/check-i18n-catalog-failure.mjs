// A language catalog that cannot be loaded (a failed chunk, a damaged install) must not stop the app from starting
// and must not stay broken until restart: main.tsx renders only after initializeUiLocalization() resolves, and the
// failed import used to be cached for good. Run: node scripts/check-i18n-catalog-failure.mjs
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const storage = new Map([['fanotes.uiLanguage', 'en']])
const originalConfirm = () => true
const windowStub = {
  localStorage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => { storage.set(key, String(value)) } },
  confirm: originalConfirm,
  alert: () => undefined,
  prompt: () => null,
  dispatchEvent: () => true,
  addEventListener: () => undefined,
  setTimeout,
  clearTimeout,
  requestIdleCallback: (callback) => { callback(); return 0 },
  MutationObserver: class { observe() {} disconnect() {} },
  CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail } },
  navigator: { language: 'en-US', languages: ['en-US'] },
}
const documentStub = {
  documentElement: { lang: '', dataset: {} },
  querySelector: () => null,
  createTreeWalker: () => ({ nextNode: () => null }),
  body: {},
}
windowStub.document = documentStub
globalThis.window = windowStub
globalThis.document = documentStub
globalThis.Node = { ELEMENT_NODE: 1, TEXT_NODE: 3 }
globalThis.NodeFilter = { SHOW_ELEMENT: 1, SHOW_TEXT: 4 }
globalThis.Element = class Element {}
globalThis.Text = class Text {}
globalThis.MutationObserver = windowStub.MutationObserver
try { Object.defineProperty(globalThis, 'navigator', { value: windowStub.navigator, configurable: true }) } catch { /* getter on this Node */ }

let failCatalog = true
const server = await createServer({
  root: appRoot,
  appType: 'custom',
  logLevel: 'silent',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
  plugins: [{
    name: 'fail-english-catalog',
    enforce: 'pre',
    load(id) {
      if (failCatalog && /resources\/i18n\/(?:en|fr)\.json/u.test(id)) throw new Error('chunk failed to load')
      return null
    },
  }],
})
try {
  const i18n = await server.ssrLoadModule('/src/i18n.ts')
  const warn = console.warn
  console.warn = () => undefined
  try {
    await assert.doesNotReject(i18n.initializeUiLocalization(), 'a catalog that fails to load must not stop the start')
    assert.notEqual(windowStub.confirm, originalConfirm, 'the dialog translation hooks are still installed')
    await assert.doesNotReject(i18n.setUiLanguage('en'), 'switching the language must not reject when the catalog is missing')
    assert.equal(i18n.translateUiText('Speichern'), 'Speichern', 'without a catalog the German source stays')
    // fr/it without a catalog: the page stays German, so uiText must not mix in English.
    await assert.doesNotReject(i18n.setUiLanguage('fr'))
    assert.equal(i18n.uiText('Speichern', 'Save'), 'Speichern', 'uiText stays German when the fr catalog failed')
    failCatalog = false
    // A later switch loads the catalog: the failed import was not cached.
    await i18n.setUiLanguage('de')
    await i18n.setUiLanguage('en')
    assert.equal(i18n.translateUiText('Speichern'), 'Save', 'the catalog loads on a later attempt')
  } finally {
    console.warn = warn
  }
  console.log('i18n-catalog-failure ok')
} finally {
  await server.close()
}

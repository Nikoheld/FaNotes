// Unit check for the generated Web-PWA service worker routing. Synthetic dist in a temp dir; no browser needed.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dist = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'pwa-sw-'))
try {
  fs.mkdirSync(path.join(dist, 'assets'))
  fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html>')
  fs.writeFileSync(path.join(dist, 'ort-wasm-simd-threaded.mjs'), '')
  fs.writeFileSync(path.join(dist, 'assets', 'app.js'), '')
  execFileSync(process.execPath, [path.join(root, 'scripts', 'build-web-pwa.mjs')], { env: { ...process.env, FANOTES_PWA_DIST: dist } })
  const listeners = {}
  const stored = new Map([['https://app.test/notes/assets/app.js', 'cached-app'], ['https://app.test/notes/addons-registry/x/registry.json', 'stale-registry'], ['./index.html', 'cached-shell']])
  let online = true
  const cache = { put: async () => {}, addAll: async () => {} }
  const sandbox = {
    self: { location: { origin: 'https://app.test' }, addEventListener: (type, fn) => { listeners[type] = fn }, skipWaiting() {}, clients: { claim() {} } },
    caches: { open: async () => cache, match: async (request) => stored.get(typeof request === 'string' ? request : request.url), keys: async () => [] },
    fetch: async () => {
      if (!online) throw new TypeError('Failed to fetch')
      return { ok: true, type: 'basic', clone() { return this }, body: 'network' }
    },
    URL,
  }
  vm.runInNewContext(fs.readFileSync(path.join(dist, 'sw.js'), 'utf8'), sandbox)
  const route = async (url, extra = {}) => {
    let responded = null
    listeners.fetch({ request: { method: 'GET', url, mode: 'cors', cache: 'default', ...extra }, respondWith: (value) => { responded = value } })
    return responded ? (await responded)?.body ?? responded : null
  }
  assert.equal(await route('https://app.test/notes/assets/app.js'), 'cached-app', 'static assets stay cache-first')
  assert.equal(await route('https://app.test/notes/addons-registry/x/registry.json'), null, 'add-on registry proxy is not served from the cache')
  assert.equal(await route('https://app.test/notes/addons-api/repos/x/releases'), null, 'add-on API proxy is not served from the cache')
  assert.equal(await route('https://app.test/notes/assets/app.js', { cache: 'no-cache' }), 'network', 'a no-cache request goes to the network')
  assert.equal(await route('https://app.test/notes/', { mode: 'navigate', cache: 'no-cache' }), 'network', 'a page reload goes to the network')
  online = false
  assert.equal(await route('https://app.test/notes/', { mode: 'navigate', cache: 'no-cache' }), 'cached-shell', 'a page reload without network opens the cached app')
  assert.equal(await route('https://app.test/notes/', { mode: 'navigate', cache: 'reload' }), 'cached-shell', 'a hard reload without network opens the cached app')
  assert.equal(await route('https://app.test/notes/assets/app.js', { cache: 'no-cache' }), 'cached-app', 'a no-cache asset without network comes from the cache')
  assert.equal(await route('https://app.test/notes/assets/app.js'), 'cached-app', 'static assets stay cache-first offline')
  assert.equal(await route('https://app.test/notes/addons-registry/x/registry.json', { cache: 'no-cache' }), null, 'add-on registry proxy is never served from the cache, even offline')
  console.log('PASS pwa service worker routing')
} finally {
  fs.rmSync(dist, { recursive: true, force: true })
}

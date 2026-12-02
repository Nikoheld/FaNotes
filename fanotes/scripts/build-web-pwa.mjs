import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const output = process.env.FANOTES_PWA_DIST ? path.resolve(process.env.FANOTES_PWA_DIST) : path.join(root, 'dist')
const runtimeModule = 'ort-wasm-simd-threaded.mjs'

// ONNX Runtime resolves its ESM glue relative to the generated runtime chunk
// (dist/assets) in the full app, but relative to the document root in the
// standalone recognition harness. Ship the same verified 20 KiB module at
// both locations; the Web PWA keeps both copies out of its startup precache.
await fs.copyFile(
  path.join(output, runtimeModule),
  path.join(output, 'assets', runtimeModule),
)

const walk = async (directory) => {
  const entries = await fs.readdir(directory, { withFileTypes: true })
  const nested = await Promise.all(entries.map(async (entry) => {
    const absolute = path.join(directory, entry.name)
    return entry.isDirectory() ? walk(absolute) : [path.relative(output, absolute).split(path.sep).join('/')]
  }))
  return nested.flat()
}

const files = (await walk(output)).filter((file) => file !== 'sw.js').sort()
// Names and contents: unhashed files (boot-theme.js, manifests, pdfjs/*) change without a rename, and sw.js must change with them.
const contentHash = createHash('sha256')
for (const file of files) {
  contentHash.update(`${file}\0`)
  contentHash.update(await fs.readFile(path.join(output, file)))
  contentHash.update('\0')
}
const fingerprint = contentHash.digest('hex').slice(0, 16)
// The neural OCR runtime is intentionally fetched only when handwriting is
// converted. Pre-caching it would add more than 30 MB to the first page load.
// The writing mode's fonts (about 2 MB) load when a story is opened.
const lazyRecognitionFiles = files.filter((file) => (
  file.startsWith('ocr/')
  || file.startsWith('writing/')
  || file.includes('trocrWorker-')
  || file.includes('neuralTextRecognition-')
  || /(?:^|\/)ort-wasm[^/]*\.(?:wasm|mjs)$/u.test(file)
  || file === runtimeModule
  || file === `assets/${runtimeModule}`
))
const precache = ['./', ...files.filter((file) => !lazyRecognitionFiles.includes(file)).map((file) => `./${file}`)]
const source = `const CACHE = 'fanotes-web-${fingerprint}'
const PRECACHE = ${JSON.stringify(precache)}

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(PRECACHE)).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith('fanotes-web-') && key !== CACHE).map((key) => caches.delete(key)))).then(() => self.clients.claim()))
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/download/')) return
  // Add-on registry and GitHub API proxies change between app releases: never answer these from the cache.
  if (/\\/addons-(?:registry|api)\\//u.test(url.pathname)) return
  // Pages are network-first already. A reload asks with cache mode no-cache or reload, so this branch
  // must come before the no-cache rule below, or every reload without network shows the browser's error page.
  if (request.mode === 'navigate') {
    let shellPath = null
    try { shellPath = new URL('./', self.registration.scope).pathname } catch (error) { shellPath = null }
    const isShell = shellPath === null || url.pathname === shellPath
    // A weak connection falls back to the cached shell after a few seconds instead of stalling.
    const network = fetch(request).then((response) => {
      // Only a good scope-root page becomes the offline shell; share and profile pages or error pages must never replace it.
      if (isShell && response.ok && response.type === 'basic') {
        const copy = response.clone()
        void caches.open(CACHE).then((cache) => cache.put('./index.html', copy))
      }
      return response
    })
    const timeout = typeof setTimeout === 'function' ? new Promise((resolve) => setTimeout(resolve, 3000, null)) : new Promise(() => {})
    event.respondWith(Promise.race([network, timeout]).then((response) => response || caches.match('./index.html').then((cached) => cached || network)).catch(() => caches.match('./index.html')))
    return
  }
  // An explicit no-cache request wants fresh data; without network the cached copy still beats an error.
  if (request.cache === 'no-cache' || request.cache === 'no-store' || request.cache === 'reload') {
    event.respondWith(fetch(request).catch((error) => caches.match(request).then((cached) => cached || Promise.reject(error))))
    return
  }
  event.respondWith(caches.match(request).then((cached) => cached || fetch(request).then((response) => {
    if (response.ok) {
      const copy = response.clone()
      void caches.open(CACHE).then((cache) => cache.put(request, copy))
    }
    return response
  })))
})
`

await fs.writeFile(path.join(output, 'sw.js'), source, 'utf8')

// Production builds can run below a deliberately restrictive umask. That is
// desirable for private app data, but a copied Web-PWA must remain readable by
// the unprivileged web-service account. Normalize only the inert build output;
// no user data or credentials live below dist.
const makePubliclyReadable = async (directory) => {
  await fs.chmod(directory, 0o755)
  const entries = await fs.readdir(directory, { withFileTypes: true })
  await Promise.all(entries.map(async (entry) => {
    const absolute = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      await makePubliclyReadable(absolute)
      return
    }
    if (entry.isFile()) await fs.chmod(absolute, 0o644)
  }))
}

await makePubliclyReadable(output)
console.log(`FaNotes Web-PWA: ${precache.length} Startressourcen · ${lazyRecognitionFiles.length} Erkennungsressourcen erst bei Bedarf · Cache ${fingerprint}`)

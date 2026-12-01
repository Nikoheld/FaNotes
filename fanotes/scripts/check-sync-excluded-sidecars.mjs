// Sync never uploads a PDF text sidecar (.fanotes/pdf-ocr|page-text) whose recorded PDF lies in a folder kept on this device.

import { createServer as createHttpServer } from 'node:http'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)

globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})
const nodeFetch = globalThis.fetch
globalThis.fetch = (input, init = {}) => {
  const headers = new Headers(init.headers)
  if (!headers.has('accept-language')) headers.set('Accept-Language', 'de-CH,de;q=0.9')
  return nodeFetch(input, { ...init, headers })
}

const scratch = mkdtempSync(join(tmpdir(), 'fanotes-sync-sidecar-'))
process.env.FANOTES_SYNC_DIR = join(scratch, 'server')
process.env.FANOTES_MCP_DIR = join(scratch, 'server', 'mcp')
const PORT = 18_900 + Math.floor(Math.random() * 300)
const ORIGIN = `http://127.0.0.1:${PORT}`
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
const httpServer = createHttpServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost')
  if (await handleSyncRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => httpServer.listen(PORT, '127.0.0.1', resolve))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine, mapLimited, SIDECAR_READ_CONCURRENCY } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const { createSyncHost } = require('../electron/sync.cjs')


const decoder = new TextDecoder()
const vaultDir = join(scratch, 'vault')
const userData = join(scratch, 'userData')
mkdirSync(vaultDir, { recursive: true })
const makeHost = () => createSyncHost({ vaultRoot: async () => vaultDir, userDataDirectory: userData, safeStorage: { isEncryptionAvailable: () => false }, folderLocations: () => ({}) })
const put = (relative, content) => {
  const target = join(vaultDir, ...relative.split('/'))
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, content)
}
const pdfBytes = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(512, 7), Buffer.from('\n%%EOF\n')])
const name = (path) => `${createHash('sha256').update(path).digest('hex').slice(0, 32)}.json`
const record = (path) => JSON.stringify({ format: 'fanotes-pdf-ocr-v1', path, pages: [{ page: 1, text: `secret text of ${path}` }] })
const big = (path) => JSON.stringify({ format: 'fanotes-page-text-v1', path, pages: [{ page: 1, text: 'x'.repeat(1_500_000) }] })
const SECRET = 'Privat/geheim.pdf'
const OPEN = 'Offen/frei.pdf'
const memoryHost = () => {
  const files = new Map()
  const store = { state: new Map(), secrets: null }
  return {
    files, store,
    async vaultId() { return 'memoryvault00000000000000000000' },
    async scan() { return [...files.entries()].map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
    async read(path) { if (!files.has(path)) throw new Error('missing'); return files.get(path).bytes },
    async write(path, bytes, mtimeMs) { files.set(path, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || Date.now() }); return { path, size: bytes.byteLength, mtimeMs: mtimeMs || 1 } },
    async remove(path) { files.delete(path) },
    async readState(id) { return store.state.get(id) ?? null },
    async writeState(id, json) { if (json === null) store.state.delete(id); else store.state.set(id, json) },
    async readSecrets() { return store.secrets },
    async writeSecrets(json) { store.secrets = json },
  }
}
const password = 'korrektes pferd batterie'
const serverFiles = async () => {
  const host = memoryHost()
  const engine = new SyncEngine(new SyncApi(ORIGIN))
  engine.attach(host, { platform: 'linux', deviceName: () => 'Leser', automatic: () => false })
  await engine.start()
  await engine.login('notes@example.com', password)
  await engine.syncNow('manual')
  engine.dispose()
  return new Set(host.files.keys())
}
const problems = []
const check = (label, ok) => { if (!ok) problems.push(label); else console.log(`ok   ${label}`) }
let excluded = 'Privat'
try {
  // mapLimited: the bound holds, the results keep the input order, every item runs once.
  let running = 0
  let peak = 0
  const seenItems = []
  const items = Array.from({ length: 40 }, (_, index) => index)
  const mapped = await mapLimited(items, SIDECAR_READ_CONCURRENCY, async (item) => {
    running += 1; peak = Math.max(peak, running); seenItems.push(item)
    await new Promise((resolve) => setTimeout(resolve, 1 + ((item * 7) % 5)))
    running -= 1
    return item * 2
  })
  check('sidecar reads are bounded at 8 at once', SIDECAR_READ_CONCURRENCY === 8 && peak <= 8 && peak > 1)
  check('mapLimited keeps the result order', mapped.every((value, index) => value === index * 2) && mapped.length === 40)
  check('mapLimited runs each item once', new Set(seenItems).size === 40 && seenItems.length === 40)
  check('mapLimited handles empty input', (await mapLimited([], 8, async () => 1)).length === 0)
} catch (error) {
  problems.push(`mapLimited crashed: ${error?.stack ?? error}`)
}
try {
  put(SECRET, pdfBytes); put(OPEN, pdfBytes)
  const files = [
    [`.fanotes/pdf-ocr/${name(SECRET)}`, record(SECRET)], [`.fanotes/page-text/${name(SECRET)}`, record(SECRET)],
    [`.fanotes/pdf-ocr/${name(OPEN)}`, record(OPEN)], [`.fanotes/page-text/${name(OPEN)}`, record(OPEN)],
    // Orphan: the PDF itself is gone, only the sidecar is left.
    [`.fanotes/pdf-ocr/${name('Privat/weg.pdf')}`, record('Privat/weg.pdf')],
    [`.fanotes/pdf-ocr/${name('kaputt')}`, '{not json'],
    // Over 1 MiB (the writer allows 4 MiB): classified by its recorded path like any other.
    [`.fanotes/page-text/${name('Offen/gross.pdf')}`, big('Offen/gross.pdf')], [`.fanotes/page-text/${name('Privat/gross.pdf')}`, big('Privat/gross.pdf')],
  ]
  for (const [path, content] of files) put(path, content)
  const host = makeHost()
  const engine = new SyncEngine(new SyncApi(ORIGIN))
  engine.attach(host, { platform: 'linux', deviceName: () => 'Laptop', automatic: () => false, excludedPrefixes: () => (excluded ? [excluded] : []) })
  await engine.start()
  await engine.register('notes@example.com', password)
  await engine.syncNow('manual')
  let present = await serverFiles()
  check('sidecars of PDFs outside excluded folders upload', present.has(`.fanotes/pdf-ocr/${name(OPEN)}`) && present.has(`.fanotes/page-text/${name(OPEN)}`))
  check('the excluded PDF itself stays local', !present.has(SECRET) && present.has(OPEN))
  check('pdf-ocr sidecar of an excluded PDF is not uploaded', !present.has(`.fanotes/pdf-ocr/${name(SECRET)}`))
  check('page-text sidecar of an excluded PDF is not uploaded', !present.has(`.fanotes/page-text/${name(SECRET)}`))
  check('orphan sidecar of an excluded PDF is not uploaded', !present.has(`.fanotes/pdf-ocr/${name('Privat/weg.pdf')}`))
  check('unreadable sidecar is held back while folders are excluded', !present.has(`.fanotes/pdf-ocr/${name('kaputt')}`))

  check('a >1 MiB sidecar of a PDF outside excluded folders uploads', present.has(`.fanotes/page-text/${name('Offen/gross.pdf')}`))
  check('a >1 MiB sidecar of an excluded PDF is not uploaded', !present.has(`.fanotes/page-text/${name('Privat/gross.pdf')}`))
  check('an unreadable sidecar is listed as failed with a reason', engine.getState().failed.some((entry) => entry.path === `.fanotes/pdf-ocr/${name('kaputt')}` && entry.reason.length > 10))
  check('a classified big sidecar is not listed as failed', !engine.getState().failed.some((entry) => entry.path.includes(name('Offen/gross.pdf')) || entry.path.includes(name('Privat/gross.pdf'))))

  // A sidecar written later (OCR finishes after the exclusion) is blocked too.
  put('Privat/spaet.pdf', pdfBytes); put(`.fanotes/page-text/${name('Privat/spaet.pdf')}`, record('Privat/spaet.pdf'))
  await engine.syncNow('manual')
  check('a sidecar written after the exclusion is not uploaded', !(await serverFiles()).has(`.fanotes/page-text/${name('Privat/spaet.pdf')}`))

  // After an exclusion change many new sidecars are classified: at most 8 reads run at once, the outcome is the same.
  const bulk = Array.from({ length: 30 }, (_, index) => `${index % 2 ? 'Privat' : 'Offen'}/bulk${index}.pdf`)
  for (const path of bulk) put(`.fanotes/page-text/${name(path)}`, record(path))
  let sidecarRunning = 0
  let sidecarPeak = 0
  const plainRead = host.read.bind(host)
  host.read = async (path) => {
    if (!bulk.some((entry) => path.endsWith(name(entry)))) return plainRead(path)
    sidecarRunning += 1; sidecarPeak = Math.max(sidecarPeak, sidecarRunning)
    try { await new Promise((resolve) => setTimeout(resolve, 5)); return await plainRead(path) } finally { sidecarRunning -= 1 }
  }
  await engine.syncNow('manual')
  host.read = plainRead
  present = await serverFiles()
  check('bulk sidecar classification never reads more than 8 at once', sidecarPeak <= 8 && sidecarPeak > 0)
  check('bulk sidecars outside excluded folders upload', bulk.filter((path) => path.startsWith('Offen')).every((path) => present.has(`.fanotes/page-text/${name(path)}`)))
  check('bulk sidecars of excluded folders stay local', bulk.filter((path) => path.startsWith('Privat')).every((path) => !present.has(`.fanotes/page-text/${name(path)}`)))

  // Removing the exclusion lets everything sync again; adding another stops further uploads.
  excluded = ''
  await engine.syncNow('manual')
  check('without exclusions the sidecars upload', (await serverFiles()).has(`.fanotes/pdf-ocr/${name(SECRET)}`))
  excluded = 'Offen'
  put(`.fanotes/pdf-ocr/${name(OPEN)}`, record(OPEN).replace('secret', 'geaendert'))
  await engine.syncNow('manual')
  present = await serverFiles()
  check('an update to a sidecar in a newly excluded folder stops uploading and nothing is deleted remotely', present.has(`.fanotes/pdf-ocr/${name(OPEN)}`))
  engine.dispose()
} catch (error) {
  problems.push(`crashed: ${error?.stack ?? error}`)
} finally {
  await vite.close()
  httpServer.close()
  rmSync(scratch, { recursive: true, force: true })
  if (problems.length) {
    console.error(`\ncheck-sync-excluded-sidecars FAILED (${problems.length})`)
    for (const problem of problems) console.error(` - ${problem}`)
    process.exit(1)
  }
  console.log('\ncheck-sync-excluded-sidecars ok')
  process.exit(0)
}

// Local full stack for the end-to-end tests: the built web app (dist/) plus the real sync API,
// Schulnetz runtime and Kanti+ web API on ONE origin, with temp data dirs and no network.
// Builds nothing: run `npm run build` first. Port: E2E_PORT (default 4783).
import { createServer } from 'node:http'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { extname, join, normalize, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createECDH, randomBytes } from 'node:crypto'
import { forwardedSyncPaths, liveCsp, syncBodyLimit } from './nginx.mjs'

const port = Number(process.env.E2E_PORT || 4783)
const dist = resolve(fileURLToPath(new URL('../dist', import.meta.url)))
const site = fileURLToPath(new URL('../../', import.meta.url))

const root = await mkdtemp(join(tmpdir(), 'kanti-web-e2e-'))
process.env.FANOTES_SYNC_DIR = join(root, 'sync')
// Lets a test account start its conversion to the new note format; nothing changes for the others.
process.env.FANOTES_FANOTE_MIGRATION = '1'

const { handleSyncRequest } = await import(`${site}sync-api.mjs`)
const forwarded = forwardedSyncPaths()
const { createSchulnetzRuntime } = await import(`${site}schulnetz-api.mjs`)
const { createKantiWebApi, createKantiWebAppRoutes, createKantiWebStore } = await import(`${site}kanti-web-api.mjs`)

// Web Push is on with a throwaway key and a sender that never leaves the process.
const { createWebPush } = await import(`${site}web-push.mjs`)
const vapid = createECDH('prime256v1')
vapid.generateKeys()
const webPush = createWebPush({
  keys: { publicKey: vapid.getPublicKey().toString('base64url'), privateKey: Buffer.from(vapid.getPrivateKey().toString('hex').padStart(64, '0'), 'hex').toString('base64url') },
  send: async () => ({ status: 201 }),
})

const store = createKantiWebStore({ root })
const schulnetz = createSchulnetzRuntime({
  root,
  key: randomBytes(32),
  autostart: false,
  log: () => {},
  fetch: async () => { throw new Error('no network in e2e') },
  fcmSend: async () => ({ status: 200 }),
  web: createKantiWebAppRoutes(store, {}),
  webPush,
})
// The browser reaches the server as http://127.0.0.1:<port>; the API checks Host and Origin.
const web = createKantiWebApi({ store, webPush, access: schulnetz.webAccess, hosts: ['127.0.0.1'], origins: [`http://127.0.0.1:${port}`], log: () => {} })

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.json': 'application/json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.png': 'image/png', '.webp': 'image/webp', '.xml': 'application/xml', '.txt': 'text/plain', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
}

// The live site's CSP and body limit, so that the e2e tests catch what they would block.
const CSP = liveCsp()
const bodyLimit = syncBodyLimit()

const serveStatic = async (url, response) => {
  const relative = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/u, '')
  let file = join(dist, relative)
  if (!file.startsWith(dist)) { response.writeHead(403).end(); return }
  let info = await stat(file).catch(() => null)
  // Like nginx: a directory serves its index.html (the static /about/ page).
  if (info?.isDirectory()) {
    file = join(file, 'index.html')
    info = await stat(file).catch(() => null)
  }
  // Single-page app: unknown paths without an extension fall back to index.html.
  if (!info?.isFile()) {
    if (extname(relative)) { response.writeHead(404).end('not found'); return }
    file = join(dist, 'index.html')
  }
  const body = await readFile(file)
  response.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'Content-Security-Policy': CSP })
  response.end(body)
}

let signIns = 0
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost')
    // The whole suite signs in more often than one address may in 15 minutes (20 times): after 10 sign-ins the browsers
    // come from the next address, named the way nginx names one.
    if (url.pathname === '/api/v1/kanti-web/login') signIns += 1
    request.headers['x-real-ip'] = `192.0.2.${1 + Math.floor(signIns / 10) % 250}`
    // Like nginx: a browser reaches only the forwarded paths of the sync API. The seeding calls of the tests play the
    // apps, which have a server name of their own with the whole API.
    if (url.pathname.startsWith('/api/v1/sync/') && /Mozilla/u.test(request.headers['user-agent'] || '') && !forwarded.test(url.pathname)) {
      response.writeHead(404, { 'Content-Type': 'text/html' }).end('<h1>404 Not Found</h1>')
      return
    }
    // Like nginx: a browser's body over the limit does not reach the sync API. The seeding calls of the tests play the
    // apps, which have a server name of their own with a higher limit.
    if (url.pathname.startsWith('/api/v1/sync/') && /Mozilla/u.test(request.headers['user-agent'] || '') && Number(request.headers['content-length'] || 0) > bodyLimit) {
      request.resume()
      response.writeHead(413, { 'Content-Type': 'text/html' }).end('<h1>413 Request Entity Too Large</h1>')
      return
    }
    if (url.pathname.startsWith('/api/')) {
      if (await handleSyncRequest(request, response, url)) return
      if (await schulnetz.handle(request, response, url)) return
      if (await web.handle(request, response, url)) return
      response.writeHead(404, { 'Content-Type': 'application/json' }).end('{"error":"fallthrough"}')
      return
    }
    await serveStatic(url, response)
  } catch (error) {
    response.writeHead(500).end(String(error?.message || error))
  }
})

const stop = async () => {
  server.close()
  await rm(root, { recursive: true, force: true }).catch(() => undefined)
  process.exit(0)
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
server.listen(port, '127.0.0.1', () => console.log(`kanti-web e2e server on http://127.0.0.1:${port}`))

// How the checks attach to the running app (scripts/lib/connect-app.mjs): never while its window is still loading, with a short
// limit first and a longer one after that, and every check goes that way. No app needed.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectApp } from './lib/connect-app.mjs'

const scripts = path.dirname(fileURLToPath(import.meta.url))
const own = fs.readdirSync(scripts, { recursive: true }).map((file) => file.replaceAll('\\', '/'))
  .filter((file) => /\.[cm]?js$/.test(file) && file !== 'lib/connect-app.mjs' && !file.includes('node_modules/') && /\.connectOverCDP\(/.test(fs.readFileSync(path.join(scripts, file), 'utf8')))
assert.deepEqual(own, [], 'these attach by themselves and can hang for 30 s: use connectApp() of lib/connect-app.mjs')

let pages = []
const server = http.createServer((_request, response) => response.end(JSON.stringify(pages)))
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const { port } = server.address()
const page = (title) => ({ type: 'page', title, url: 'file:///index.html' })
const attached = []
let refuse = false
const chromium = { connectOverCDP: async (url, { timeout }) => { attached.push({ url, timeout, titles: pages.map((entry) => entry.title) }); if (refuse) throw new Error('Timeout'); return 'browser' } }

// Not before there is a page, not while one is loading, also when another one is ready.
pages = []
setTimeout(() => { pages = [page('')] }, 60)
setTimeout(() => { pages = [page('FaNotes'), page('')] }, 120)
setTimeout(() => { pages = [page('FaNotes'), page('FaNotes OCR')] }, 180)
assert.equal(await connectApp(chromium, port), 'browser')
assert.deepEqual(attached, [{ url: `http://127.0.0.1:${port}`, timeout: 5_000, titles: ['FaNotes', 'FaNotes OCR'] }], 'attached while a page was still loading')

// A page that never gets a title is tried after the wait.
attached.length = 0
pages = [page('')]
assert.equal(await connectApp(chromium, port, { pagesWaitMs: 50 }), 'browser')
assert.equal(attached.length, 1)

// Failed attempts: each one is reported and thrown, the next one gets longer, a success starts again at the short limit.
attached.length = 0
pages = [page('FaNotes')]
const lines = []
const { error } = console
console.error = (line) => lines.push(line)
refuse = true
for (let attempt = 0; attempt < 5; attempt += 1) await assert.rejects(connectApp(chromium, port), /Timeout/)
refuse = false
await connectApp(chromium, port)
await connectApp(chromium, port)
console.error = error
assert.deepEqual(attached.map(({ timeout }) => timeout), [5_000, 10_000, 20_000, 30_000, 30_000, 30_000, 5_000])
assert.equal(lines.length, 5)
assert.match(lines[1], /^connect: attempt 2 on port \d+ failed after \d+ ms \(limit 10000 ms\): Timeout$/)

// Nobody listens (yet): thrown at once and silently, the caller tries again.
server.closeAllConnections()
await new Promise((resolve) => server.close(resolve))
const startedAt = Date.now()
await assert.rejects(connectApp(chromium, port))
assert.ok(Date.now() - startedAt < 1_000)
console.log('Attaching to the app: ok')

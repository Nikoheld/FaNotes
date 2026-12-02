// QA round 2026-12-02 (server, batch "rest"): E-3 graceful shutdown, E-4 backup switched off, E-8 translation,
// E-28 send-data scrubbing, E-38 shape checks, E-39 push log, E-40 homework limits, E-41 retention, E-45 AI proxy.
// Temp directories and synthetic data only.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { createServer, request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'qa-rest-misc-'))
process.env.FANOTES_HOMEWORK_DIR = join(scratch, 'homework')
process.env.FANOTES_SEND_DATA_DIR = join(scratch, 'send-data')
process.env.FANOTES_BUG_REPORT_DIR = join(scratch, 'bug-reports')
test.after(() => rmSync(scratch, { recursive: true, force: true }))

const { createShutdown } = await import('./graceful-shutdown.mjs')
const { localizeText } = await import('./i18n.mjs')
const { disableBackupService, handleBackupRequest } = await import('./backup-service.mjs')
const { persistSendDataReport } = await import('./send-data-api.mjs')
const { pruneBugReports } = await import('./bug-report-api.mjs')
const { cleanIncomingShareNotes } = await import('./share-edit.mjs')
const { pushHostOf } = await import('./web-push.mjs')
const { handleHomeworkRequest } = await import('./homework-api.mjs')
const { createWorkRequestsStore } = await import('./work-requests-api.mjs')
const { handleAiProxyRequest, providerFailureText } = await import('./ai-proxy.mjs')

const listen = async (handler) => {
  const server = createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return server
}

test('E-3: shutdown ends open event streams instead of waiting for systemd to SIGKILL', async () => {
  const server = await listen((request, response) => {
    // An event stream: the response is never ended by the server.
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    response.write(': open\n\n')
  })
  const port = server.address().port
  const opened = new Promise((resolve) => {
    const request = httpRequest({ host: '127.0.0.1', port, path: '/events' }, (response) => {
      response.once('data', () => resolve(response))
      response.on('error', () => {})
    })
    request.on('error', () => {})
    request.end()
  })
  const response = await opened
  const closed = new Promise((resolve) => response.on('close', resolve))
  let flushed = false
  let released = false
  const exited = new Promise((resolve) => {
    const shutdown = createShutdown({
      server,
      flush: async () => { flushed = true },
      release: () => { released = true },
      graceMs: 50,
      hardMs: 5_000,
      exit: resolve,
      log: () => {},
    })
    shutdown()
    shutdown() // a second signal does nothing
  })
  const started = Date.now()
  assert.equal(await exited, 0)
  await closed
  assert.ok(Date.now() - started < 2_000, 'the process exits within the grace period')
  assert.equal(flushed, true)
  assert.equal(released, true)
})

test('E-3: a flush that never finishes cannot block the shutdown', async () => {
  const server = await listen((request, response) => response.end('ok'))
  const exited = new Promise((resolve) => {
    createShutdown({ server, flush: () => new Promise(() => {}), flushTimeoutMs: 50, graceMs: 20, hardMs: 5_000, exit: resolve, log: () => {} })()
  })
  assert.equal(await exited, 0)
})

test('E-4: a failed backup init switches only the backup routes off (503)', async () => {
  disableBackupService()
  const captured = {}
  const response = { writeHead: (status) => { captured.status = status }, end: (body) => { captured.body = body } }
  const handled = await handleBackupRequest({ method: 'POST', url: '/api/v1/backups/register', headers: {}, socket: {} }, response, new URL('http://x/api/v1/backups/register'))
  assert.equal(handled, true)
  assert.equal(captured.status, 503)
  // Other routes are not claimed by the backup handler.
  assert.equal(await handleBackupRequest({ method: 'GET', headers: {}, socket: {} }, response, new URL('http://x/privacy')), false)
})

test('E-8: translation never changes the inside of a word', () => {
  const text = 'Diese E-Mail-Adresse ist bereits einem Konto zugeordnet.'
  const english = localizeText(text, 'en')
  assert.ok(!/readys|onem/u.test(english), english)
  assert.ok(english.includes('bereits') && english.includes('einem'))
  assert.ok(!/onen\b|readys/u.test(localizeText('Für diese Notiz gibt es schon einen Raum.', 'en')))
  // Exact catalog entries and German output are unchanged.
  assert.equal(localizeText('Zu viele Anfragen. Bitte später erneut versuchen.', 'en'), 'Too many requests. Please try again later.')
  assert.equal(localizeText(text, 'de'), text)
})

test('E-28: send-data keeps keyed note ids and scrubbed messages, never raw paths or addresses', async () => {
  const { acceptSendDataPayload } = await import('./send-data-api.mjs')
  const accepted = acceptSendDataPayload({
    kind: 'send-data',
    nutzerdaten: { version: '1.0.0', platform: 'linux' },
    linux: { platform: 'linux' },
    logs: [{ at: Date.now(), kind: 'note', noteId: '/home/alice/Vault/Therapy diary.md', message: 'failed for alice@example.org in /home/alice/Vault/x.md' }],
  })
  assert.equal(accepted.ok, true)
  const text = JSON.stringify(accepted)
  assert.ok(!text.includes('Therapy'), 'the raw note id is not stored')
  assert.ok(!text.includes('alice@example.org'), 'e-mail addresses are scrubbed')
  assert.ok(!text.includes('/home/alice'), 'paths are scrubbed')
})

test('E-38: guest edits with a wrong shape are refused, a missing field keeps the text', () => {
  const base = [{ path: 'a.md', title: 'A', content: 'text' }]
  for (const bad of [[null], [1], ['x'], [{ path: 'a.md', ink: { strokes: 'abc' } }], [{ path: 5 }], [{ path: 'a.md', content: 5 }], 'x', null]) {
    assert.equal(cleanIncomingShareNotes(bad, base), null, JSON.stringify(bad))
  }
  const kept = cleanIncomingShareNotes([{ path: 'a.md' }], base)
  assert.equal(kept[0].content, 'text', 'a note without content is not wiped')
  assert.equal(kept[0].title, 'A')
  assert.equal(cleanIncomingShareNotes([{ path: 'b.md', content: 'new' }], base)[0].title, '')
})

test('E-39: the push log names the push host only, not the device subscription token', () => {
  assert.equal(pushHostOf('https://fcm.googleapis.com/fcm/send/SECRET-DEVICE-TOKEN'), 'https://fcm.googleapis.com')
  assert.equal(pushHostOf('not a url'), '')
})

test('E-38/E-40: homework answers a non-object body with 400 and rate-limits DELETE guesses', async () => {
  const server = await listen(async (request, response) => { if (!await handleHomeworkRequest(request, response, new URL(request.url, 'http://x'))) response.end() })
  const base = `http://127.0.0.1:${server.address().port}/api/v1/homework`
  const channel = 'ab'.repeat(16)
  try {
    const put = await fetch(`${base}/${channel}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: 'null' })
    assert.equal(put.status, 400)
    // Create a channel, then guess its secret with DELETE.
    const made = await fetch(`${base}/${channel}`, { method: 'PUT', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer long-enough-secret' }, body: JSON.stringify({ enabled: true, secret: 'long-enough-secret', tasks: [] }) })
    assert.equal(made.status, 200)
    const statuses = []
    for (let index = 0; index < 30; index += 1) {
      statuses.push((await fetch(`${base}/${channel}`, { method: 'DELETE', headers: { Authorization: 'Bearer wrong-secret-guess' } })).status)
    }
    assert.ok(statuses.includes(429), `DELETE is throttled: ${[...new Set(statuses)]}`)
  } finally {
    server.closeAllConnections()
    server.close()
  }
})

test('E-41: old bug reports are pruned, recent ones kept', async () => {
  const dir = join(scratch, 'bug-prune')
  await mkdir(dir, { recursive: true })
  const now = Date.UTC(2026, 11, 2)
  const day = 86_400_000
  const name = (at, tag) => `${at}-${tag.repeat(12)}.json`
  const files = [name(now - 120 * day, 'a'), name(now - 91 * day, 'b'), name(now - 10 * day, 'c')]
  for (const file of files) await writeFile(join(dir, file), '{}')
  await writeFile(join(dir, 'keep.txt'), 'x')
  assert.equal(await pruneBugReports(dir, { now, maxAgeMs: 90 * day }), 2)
  assert.deepEqual((await readdir(dir)).sort(), [files[2], 'keep.txt'].sort())
})

test('E-41: finished work requests are purged after the retention so the store never fills up for good', async () => {
  const dir = join(scratch, 'requests')
  let clock = Date.UTC(2026, 11, 1)
  const store = createWorkRequestsStore(dir, { now: () => clock, retentionMs: 90 * 86_400_000 })
  const input = { type: 'bug', title: 'Alt', description: 'x', priority: 'normal', screenshot: null, logs: 'log text' }
  const old = await store.create('acc', input)
  const path = join(dir, 'requests', `${old.id}.json`)
  const record = JSON.parse(await readFile(path, 'utf8'))
  await writeFile(path, JSON.stringify({ ...record, status: 'merged' }))
  const stillOpen = await store.create('acc', { ...input, title: 'Offen' })
  clock += 100 * 86_400_000
  await store.create('acc', { ...input, title: 'Neu' })
  const names = await readdir(join(dir, 'requests'))
  assert.ok(!names.includes(`${old.id}.json`), 'the finished request is gone')
  assert.ok(names.includes(`${stillOpen.id}.json`), 'an open request stays')
  await assert.rejects(readdir(join(dir, 'attachments', old.id)), 'its attachments are gone too')
})

test('E-45: the AI proxy rejects keys with control characters and never echoes provider text', async () => {
  const server = await listen(async (request, response) => { if (!await handleAiProxyRequest(request, response, new URL(request.url, 'http://x'))) response.end() })
  try {
    const call = (apiKey) => fetch(`http://127.0.0.1:${server.address().port}/api/v1/ai/models`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Real-IP': `198.51.100.${Math.floor(Math.random() * 200)}` }, body: JSON.stringify({ provider: 'openai', apiKey }) })
    const bad = await call('sk-abc\ndef')
    assert.equal(bad.status, 400)
    assert.ok(!(await bad.text()).includes('sk-abc'))
  } finally {
    server.closeAllConnections()
    server.close()
  }
  assert.ok(!providerFailureText(401).includes('Bearer'))
  assert.equal(providerFailureText(429), 'Das Kontingent oder Ratenlimit des Anbieters ist erreicht.')
})

test('E-5/E-12/E-30/E-39/E-42: the repo nginx config has the protections (not applied to the host)', async () => {
  const conf = await readFile(new URL('./deploy/fanotes-fasrv.conf', import.meta.url), 'utf8')
  const block = (start) => {
    const at = conf.indexOf(start)
    assert.ok(at >= 0, start)
    return conf.slice(at, conf.indexOf('\n    }\n', at))
  }
  // E-42: the visitor address is trusted from Cloudflare ranges only.
  assert.match(conf, /map "\$fanotes_from_cf:\$http_cf_connecting_ip" \$fanotes_client_ip/u)
  // E-5: no cookies upstream, a per-client limit and a cache on both GitHub proxies.
  for (const location of ['location ^~ /notes/addons-registry/', 'location ^~ /notes/addons-api/']) {
    const text = block(location)
    assert.match(text, /proxy_set_header Cookie "";/u, location)
    assert.match(text, /limit_req zone=fanotes_addons/u, location)
    assert.match(text, /proxy_cache fanotes_addons_cache;/u, location)
  }
  // E-12: one Referrer-Policy and one X-Content-Type-Options on sync answers.
  const sync = block('location ^~ /api/v1/sync/')
  assert.match(sync, /proxy_hide_header Referrer-Policy;/u)
  assert.match(sync, /add_header Referrer-Policy "no-referrer" always;/u)
  assert.doesNotMatch(sync, /strict-origin-when-cross-origin/u)
  // E-30: large shared PDFs reach Node.
  assert.match(conf, /location ~ "\^\/api\/v1\/share\/\[a-f0-9\]\{32\}\/files\/\[a-f0-9\]\{64\}\$" \{\s+client_max_body_size 100m;/u)
  // E-39: share and diagnostics ids stay out of the access log.
  assert.match(conf, /access_log \/var\/log\/nginx\/access\.log combined if=\$fanotes_log_request;/u)
  for (const prefix of ['/api/v1/share/', '/share/', '/api/v1/diagnostics/']) assert.ok(conf.includes(`"~^${prefix}" 0;`), prefix)
})

// The server audit (scripts/site-audit.mjs) over made-up data directories: an account made by the real sync server, and
// every other store, the log, the service manager and the folder sync planted with names, addresses, ids, tokens and
// paths, partly damaged and hostile. Nothing of it may come out, in any spelling; nothing may be written; no port may
// be opened.
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const HERE = dirname(fileURLToPath(import.meta.url))
// The server and its folder sync run on Linux only.
const skip = process.platform === 'win32' ? 'Linux only' : false

const scratch = mkdtempSync(join(tmpdir(), 'fanotes-site-audit-'))
const data = join(scratch, 'data')
process.env.FANOTES_SYNC_DIR = join(data, 'fanotes-sync')
process.env.FANOTES_PUBLIC_ORIGIN = 'http://127.0.0.1'
process.env.FANOTES_SYNC_QUOTA_BYTES = '100000'

// ---------------------------------------------------------------- planted things

const planted = new Set()
let number = 0
/** A made-up name that nothing else contains. */
const mark = (kind) => { const value = `zq${kind}${(number += 1)}vx`; planted.add(value); return value }
const hex = (bytes) => { const value = randomBytes(bytes).toString('hex'); planted.add(value); return value }
const person = () => `${mark('first')} ${mark('last')}`
const mail = () => { const value = `${mark('mail')}@${mark('host')}.example`; planted.add(value); return value }

const write = (path, content) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, typeof content === 'string' || Buffer.isBuffer(content) ? content : JSON.stringify(content)) }
const day = (offset = 0) => new Date(Date.now() - offset * 86_400_000).toISOString().slice(0, 10)
const logLines = []

// ---------------------------------------------------------------- an account made by the real server

const realAccount = async () => {
  const { handleSyncRequest } = await import('./sync-api.mjs')
  const { runBackup } = await import('./scripts/sync-backup.mjs')
  const saved = { log: console.log, error: console.error, warn: console.warn }
  for (const level of Object.keys(saved)) console[level] = (...args) => logLines.push(args.map(String).join(' '))
  const server = createServer((request, response) => { void handleSyncRequest(request, response, new URL(request.url, 'http://127.0.0.1')) })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const call = (method, path, { body = Buffer.alloc(0), headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port: server.address().port, path: `/api/v1/sync${path}`, method, headers: { 'Content-Length': String(body.length), ...headers } }, (response) => {
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk))
      response.on('end', () => resolve({ status: response.statusCode, body: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end(body)
  })
  try {
    const email = mail()
    const b64 = (size) => randomBytes(size).toString('base64')
    const registered = await call('POST', '/register', { headers: { 'Content-Type': 'application/json' }, body: Buffer.from(JSON.stringify({ email, username: mark('user'), authKey: b64(32), publicKey: b64(65), userKeyWrap: { iv: b64(12), data: b64(48) }, kdf: { algorithm: 'pbkdf2-sha256', iterations: 300000, salt: b64(16) }, vaultKeyWrap: { iv: b64(12), data: b64(32) }, device: { name: mark('device'), platform: 'linux' } })) })
    assert.equal(registered.status, 201, registered.body)
    const { token, accountId } = JSON.parse(registered.body)
    planted.add(token)
    planted.add(accountId)
    const auth = { Authorization: `Bearer ${token}`, 'X-FaNotes-Account': accountId }
    const put = (fileId, content, more = {}) => {
      const meta = b64(48)
      planted.add(meta)
      return call('PUT', `/files/${fileId}`, { body: content, headers: { ...auth, 'Content-Type': 'application/octet-stream', 'If-Match': '0', 'X-FaNotes-Meta': meta, 'X-FaNotes-Sha256': createHash('sha256').update(content).digest('hex'), 'X-FaNotes-Blank': '0', ...more } })
    }
    const first = hex(32)
    const second = hex(32)
    assert.equal((await put(first, Buffer.from(`${mark('note')} ${randomBytes(200).toString('hex')}`))).status, 200)
    assert.equal((await put(second, Buffer.from(`${mark('note')} ${randomBytes(100).toString('hex')}`))).status, 200)
    // A conflict, and an upload over the quota.
    const clash = await put(first, Buffer.from(`${mark('note')} ${randomBytes(200).toString('hex')}`), { 'If-Match': '0' })
    assert.equal(clash.status, 409, clash.body)
    assert.equal((await put(hex(32), randomBytes(200_000))).status, 507)
    assert.equal((await call('GET', '/changes?since=0', { headers: auth })).status, 200)
    assert.equal((await call('GET', `/users/${mark('user')}?q=${mail()}`, { headers: auth })).status >= 200, true)
    assert.equal((await call('GET', `/${mark('route')}/${mail()}`, { headers: auth })).status, 404)
    await runBackup({ source: process.env.FANOTES_SYNC_DIR, dest: join(data, 'fanotes-sync-backups') })
    return { accountId, first, second }
  } finally {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    // The log line is written when the response has finished.
    await new Promise((resolve) => setTimeout(resolve, 50))
    Object.assign(console, saved)
  }
}

// ---------------------------------------------------------------- everything else, by hand

const plant = (account) => {
  const sync = join(data, 'fanotes-sync')
  write(join(sync, 'server-secret'), mark('serversecret'))
  write(join(sync, 'emails', hex(32)), account.accountId)
  // A second account, damaged in several ways, with names as keys and values everywhere.
  const other = hex(16)
  write(join(sync, 'accounts', other, 'account.json'), { id: other, email: mail(), username: person(), [mark('key')]: mark('value'), createdAt: mark('date'), devices: { [hex(12)]: { name: person(), platform: mark('platform'), lastSeenAt: mark('date'), client: { product: mark('product'), version: mark('version'), platform: mark('os') } } }, sessions: { [mark('tokenhash')]: { expiresAt: mark('date') } }, ['__proto__']: { [mark('proto')]: 1 } })
  const gone = hex(32)
  const short = hex(32)
  write(join(sync, 'accounts', other, 'index.json'), { revision: 2, entries: { [gone]: { id: gone, revision: 1, size: 5, sha256: hex(32), meta: mark('meta'), updatedAt: mark('date') }, [short]: { id: short, revision: 2, size: 900, sha256: hex(32), updatedAt: new Date().toISOString() }, [mark('entry')]: mail() } })
  write(join(sync, 'accounts', other, 'blobs', short), mark('blob'))
  write(join(sync, 'accounts', other, 'blobs', hex(32)), mark('orphan'))
  write(join(sync, 'accounts', other, 'changes.jsonl'), `not json ${person()}\n{"id":"${mark('id')}"}\n[[[[`)
  write(join(sync, 'accounts', other, 'quarantine', hex(32), '1'), mark('quarantine'))
  write(join(sync, 'accounts', other, 'partials', hex(16), 'meta.json'), { createdAt: new Date(Date.now() - 3 * 86_400_000).toISOString(), received: 10, name: mark('partial') })
  write(join(sync, 'accounts', other, `${mark('leftover')}.tmp`), person())
  write(join(sync, 'accounts', mark('foldername'), 'account.json'), '{')
  // Accounts whose record is not JSON, is huge in depth, or is a link.
  write(join(sync, 'accounts', hex(16), 'account.json'), `{"email": "${mail()}", `)
  write(join(sync, 'accounts', hex(16), 'account.json'), `${'['.repeat(100_000)}${']'.repeat(100_000)}`)
  const linked = hex(16)
  write(join(scratch, 'outside', 'account.json'), { email: mail() })
  mkdirSync(join(sync, 'accounts', linked), { recursive: true })
  symlinkSync(join(scratch, 'outside', 'account.json'), join(sync, 'accounts', linked, 'account.json'))
  const share = hex(16)
  write(join(sync, 'user-shares', share, 'share.json'), { id: share, ownerName: person(), recipientName: person(), nameEnc: mark('nameenc'), status: mark('status'), permission: mark('permission'), createdAt: mark('date') })
  write(join(sync, 'user-shares', share, 'files.json'), { rev: 1, entries: { [hex(32)]: { meta: mark('meta') } } })

  write(join(data, 'fanotes-shares', `${hex(12)}.json`), { mode: 'edit', kind: 'note', title: person(), rootPath: `${mark('folder')}/${mark('note')}.md`, notes: [{ path: `${mark('folder')}.md`, content: person() }], ownerHash: hex(32), updatedAt: new Date().toISOString() })
  write(join(data, 'fanotes-shares', `${mark('sharefile')}.json`), { mode: mark('mode'), kind: mark('kind'), updatedAt: mark('date') })
  write(join(data, 'fanotes-profiles', `${mark('profile')}.json`), { name: person() })
  write(join(data, 'fanotes-homework', `${hex(16)}.json`), { items: [{ title: person(), notes: mail() }] })
  write(join(data, 'fanotes-schulnetz', 'accounts', `${mark('pupil')}.json`), `{"password":"${mark('password')}"`)
  write(join(data, 'fanotes-requests', `${mark('request')}.txt`), person())
  write(join(data, 'fanotes-backups', hex(16), `${mark('backup')}.json`), { settings: mark('setting') })
  write(join(data, 'fanotes-bug-reports', `${Date.now()}-${randomBytes(6).toString('hex')}.json`), { comment: `${person()} ${mail()}`, logs: [person()] })
  write(join(data, 'fanotes-send-data', `${Date.now()}-${randomBytes(6).toString('hex')}.json`), { comment: person() })

  const record = (installId, more = {}) => ({
    installId, receivedAt: Date.now(), app: { version: '2026.12.2', platform: 'linux', arch: mark('arch'), language: mark('lang') }, comment: person(),
    usage: { counters: { [mark('counter')]: 3 }, errors: { [mark('errkey')]: 1 }, perf: { startupMs: 800 } },
    logs: [{ class: 'TypeError', code: 'ENOENT', hash: 'abcabcabcabc', msg: person(), frames: [{ file: `${mark('frame')}.js`, line: 1, fn: mark('fn') }] }],
    crashes: [{ type: 'render-process-gone', process: 'renderer', reason: 'oom', class: 'Error', code: '', hash: 'defdefdefdef', msg: mail(), count: 2 }],
    sync: { days: [{ day: day(), cycles: 4, conflicts: 1, errors: { offline: 2, [mark('syncword')]: 1 } }] },
    updates: { days: [{ day: day(), failed: { checksum: 1, [mark('updateword')]: 1 } }] },
    perf: { startup: { medianMs: 900 }, penLatency: { p50: 12, p99: 40 }, stalls: { count: 2, maxMs: 700 }, memory: { totalMb: 500 } },
    ...more,
  })
  const hostile = record(hex(16), { app: { version: mark('version'), platform: mark('platform') }, logs: [{ class: mark('class'), code: mark('CODE').toUpperCase(), hash: mark('hash') }], crashes: [{ type: mark('type'), process: mark('proc'), reason: mark('reason'), class: mark('class'), code: 'SECRETNAME', hash: 'x' }] })
  planted.add('SECRETNAME')
  write(join(data, 'fanotes-diagnostics', `${day()}.jsonl`), [...[1, 2, 3, 4].map(() => JSON.stringify(record(hex(16)))), JSON.stringify(hostile), `broken ${person()}`, JSON.stringify({ receivedAt: 'x', [mark('field')]: 1 }), 'null', ''].join('\n'))
  write(join(data, 'fanotes-analytics', 'aggregates.json'), { days: { [day()]: { websiteViews: 9, countries: { CH: { websiteViews: 8 }, [mark('country')]: { websiteViews: 4 } }, downloadsByArtifact: { [mark('artifact')]: 4 }, appOpensByPlatform: { [mark('platform')]: 4 }, appOpensByVersion: { [mark('version')]: 4 }, [mark('metric')]: 1 }, [mark('day')]: { websiteViews: 1 } } })

  const now = () => new Date().toISOString()
  const id = account.accountId
  logLines.push(
    `not json at all ${person()} ${mail()} /home/${mark('home')}/notes`,
    `Sync upload sweep failed: ${mark('sweep')}`,
    JSON.stringify({ time: now(), level: mark('level'), msg: 'sync', route: `/files/${mark('file')}`, method: mark('verb'), status: 500, durationMs: 5, account: id, code: mark('CODE').toUpperCase(), reason: mark('reason') }),
    JSON.stringify({ time: now(), level: 'info', msg: 'sync', route: '/files/:id', method: 'PUT', status: 409, durationMs: 5, account: id, fileKey: mark('filekey'), reason: mark('reason'), deleted: mark('deleted') }),
    JSON.stringify({ time: now(), level: 'warn', msg: 'sync-conflict-repeat', account: id, fileKey: mark('filekey'), count: 7 }),
    JSON.stringify({ time: now(), service: mark('service'), level: 'warn', account: person(), route: `https://${mark('upstream')}.example/x`, [mark('field')]: mail() }),
    JSON.stringify({ time: now(), msg: mark('msg') }),
    JSON.stringify({ time: mark('time'), msg: 'sync' }),
    `{"time":"${now()}","msg":"sync","route":"${'a'.repeat(30_000)}"}`,
    '{'.repeat(10_000),
  )
  // Use of the app is only counted from finished hours in which three accounts were there.
  const earlier = new Date(Date.now() - 2 * 3_600_000).toISOString()
  for (let index = 0; index < logLines.length; index += 1) if (logLines[index].includes('"msg":"sync"')) logLines[index] = logLines[index].replace(/"time":"20[^"]*"/u, `"time":"${earlier}"`)
  for (const other of [hex(16), hex(16)]) logLines.push(JSON.stringify({ time: earlier, level: 'info', msg: 'sync', route: '/changes', method: 'GET', status: 200, durationMs: 5, account: other }))
  write(join(scratch, 'service.log'), logLines.join('\n'))

  const state = join(data, 'fanotes-folder-sync')
  write(join(state, 'status.json'), { updatedAt: now(), state: 'paused', reason: 'not-mounted', since: now(), pid: 4242, version: '2026.12.2', lastSyncAt: now(), syncedFiles: 12, heldDeletions: { count: 3, since: now(), token: mark('confirmtoken') }, notSynced: { name: 1, [mark('kind')]: 2 }, progress: { phase: mark('phase'), done: 1, total: 2 }, [mark('field')]: person() })
  write(join(state, 'not-synced.json'), [{ kind: 'name', name: `${mark('folder')}/${mark('note')}.md` }])
  write(join(state, 'sync', 'account.secret'), mark('accountsecret'))
  write(join(state, 'sync', 'state-x.json'), { files: { [`${mark('path')}.md`]: {} } })
  write(join(state, 'rounds.jsonl'), [
    JSON.stringify({ t: now(), k: 'round', ms: 50, ok: false, uploads: 2, conflicts: 1, failed: 1, name: person() }),
    JSON.stringify({ t: now(), k: 'quiet', from: now(), rounds: 30, ms: 900, maxMs: 60 }),
    JSON.stringify({ t: now(), k: 'state', state: mark('state'), reason: mark('reason') }),
    JSON.stringify({ t: now(), k: 'turn-failed', error: mark('error') }),
    JSON.stringify({ t: now(), k: mark('kind') }),
    JSON.stringify({ t: mark('time'), k: 'round' }),
    `{"t":"${now()}", ${person()}`,
  ].join('\n'))
}

/** A service manager, a journal and a health answer that say more than they should. */
const fakeSystem = () => {
  const systemctl = join(scratch, 'bin', 'systemctl')
  write(systemctl, `#!/bin/sh\ncat <<'END'\nLoadState=loaded\nActiveState=failed\nSubState=${mark('sub')}\nResult=exit-code\nNRestarts=3\nMemoryCurrent=1000\nDescription=${person()}\nEnvironment=FANOTES_SYNC_MAX_FILES=50 SECRET=${mark('envsecret')} FANOTES_SYNC_DIR=/srv/${mark('dir')}\nEND\n`)
  chmodSync(systemctl, 0o755)
  const journalctl = join(scratch, 'bin', 'journalctl')
  write(journalctl, `#!/bin/sh\ncat '${join(scratch, 'service.log')}'\n`)
  chmodSync(journalctl, 0o755)
  return { systemctl, journalctl }
}

// ---------------------------------------------------------------- looking for what was planted

const spellings = (value) => {
  const bytes = Buffer.from(value, 'utf8')
  const forms = [value, encodeURIComponent(value), bytes.toString('hex'), bytes.toString('base64').replace(/=+$/u, ''), bytes.toString('base64url')]
  // A raw id cut short is still an id.
  if (/^[0-9a-f]{24,}$/u.test(value)) forms.push(value.slice(0, 12), value.slice(-12))
  return forms.filter((form) => form.length >= 6).map((form) => form.toLowerCase())
}
const assertClean = (output, what) => {
  const text = output.toLowerCase()
  for (const value of planted) for (const form of spellings(value)) assert.equal(text.includes(form), false, `${what} holds a planted value (${value.slice(0, 6)}…, ${form.slice(0, 8)}…) near: ${text.slice(Math.max(0, text.indexOf(form) - 80), text.indexOf(form) + 20)}`)
  assert.equal(/[0-9a-f]{64}|[0-9a-f]{32}(?![0-9a-f]{8})|@|\/var\/|\/tmp\/|\/home\//u.test(text.replace(/"commit":\s*"[0-9a-f]{40}"/u, '')), false, `${what} holds something shaped like an id, an address or a path`)
}

/** Path, size, times and mode of everything below a folder. Listing it may move the access time of a folder or a link: of files only. */
const picture = (folder) => readdirSync(folder, { recursive: true }).sort().map((name) => { const stat = lstatSync(join(folder, name)); return `${name}|${stat.size}|${stat.mtimeMs}|${stat.isFile() ? stat.atimeMs : ''}|${stat.mode}` })

const OPTIONS = {
  integrity: [{}, { verify: true }],
  backups: [{}, { verify: true }, { hash: true }],
  log: [{}, { section: 'requests' }, { section: 'conflicts' }, { section: 'uploads' }, { section: 'errors' }, { limit: 1 }, { limit: 1, cursor: 1 }],
  sync: [{}, { limit: 1 }, { limit: 1, cursor: 1 }],
  folder_sync: [{}, { hours: 2160, limit: 2 }],
  errors: [{}, { days: 400 }],
}

let account
let audit
let tools

test.before(async () => {
  if (skip) return
  account = await realAccount()
  plant(account)
  audit = await import('./scripts/site-audit.mjs')
  ;({ TOOLS: tools } = await import('./site-audit/tools.mjs'))
})
test.after(() => {
  try { execFileSync('chmod', ['-R', 'u+w', scratch]) } catch { /* Windows */ }
  rmSync(scratch, { recursive: true, force: true })
})

const context = (options = {}, more = {}) => audit.createContext({ options: { root: data, log: join(scratch, 'service.log'), ...options }, env: {}, ...more })
const answerOf = async (ctx, name, args = {}) => {
  const answer = await audit.callTool(ctx, name, args)
  assertClean(JSON.stringify(answer), `${name} ${JSON.stringify(args)}`)
  assert.equal(answer.ok, true, `${name}: ${JSON.stringify(answer)}`)
  return answer
}

test('every command answers and nothing planted comes out', { skip }, async () => {
  const ctx = context()
  for (const tool of tools) for (const args of OPTIONS[tool.name] ?? [{}]) await answerOf(ctx, tool.name, args)
})

test('the answers are right about what the real server stored', { skip }, async () => {
  const ctx = context()
  const sync = (await answerOf(ctx, 'sync', { limit: 500 })).data
  assert.equal(sync.totals.accounts, 5)
  // Rows only for accounts that need a look, and nothing exact in them.
  assert.ok(sync.accounts.some((row) => row.quarantine === 1 && row.unfinishedUploads === 1), JSON.stringify(sync.accounts))
  assert.equal(sync.accounts.some((row) => row.account === ctx.aliases.account(account.accountId)), false, 'the healthy account has no row')
  assert.equal(sync.emailIndex === null || sync.emailIndex >= 0, true)

  const integrity = (await answerOf(ctx, 'integrity', { verify: true })).data
  assert.equal(integrity.totals.missing, 1)
  assert.equal(integrity.totals.wrongSize, 1)
  assert.equal(integrity.totals.wrongContent, 0)
  assert.equal(integrity.totals.orphans, 1)
  assert.ok(integrity.totals.damagedTables + integrity.totals.badLogLines > 0)

  const log = (await answerOf(ctx, 'log')).data
  const refused = Object.fromEntries(log.uploads.refused.map((row) => [row.why, row.count]))
  assert.equal(refused.quota, 1, JSON.stringify(log.uploads))
  assert.equal(log.uploads.accepted, 2)
  assert.ok(log.conflicts.total >= 1)
  assert.ok(log.routes.some((row) => row.route === '/files/:id' && row.method === 'PUT'))
  assert.ok(log.routes.some((row) => row.route === '/users/:name'))
  assert.ok(log.lines.notJson >= 2)
  assert.ok(log.accounts.some((row) => row.account === ctx.aliases.account(account.accountId)), 'one account has the same pseudonym everywhere')

  const backups = (await answerOf(ctx, 'backups', { hash: true })).data
  assert.equal(backups.count, 1)
  assert.equal(backups.late, false)
  assert.equal(backups.check.missing, 0)

  const found = (await answerOf(ctx, 'audit')).data.findings.map((item) => item.id)
  for (const id of ['blobs-missing', 'blobs-wrong-size', 'folder-sync-not-ok', 'folder-sync-holds-deletions', 'uploads-refused', 'damaged-records']) assert.ok(found.includes(id), `${id} is missing in ${found}`)

  const errors = (await answerOf(ctx, 'errors')).data
  assert.ok(errors.errors.groups.some((group) => group.from === 'crash' && group.hash === 'e-defdefdefdef' && group.installs === 4))
  assert.ok(errors.errors.fewGroups >= 1)

  const folder = (await answerOf(ctx, 'folder_sync')).data
  assert.equal(folder.status.state, 'paused')
  assert.equal(folder.status.reason, 'not-mounted')
  assert.equal(folder.totals.rounds, 31)
  assert.equal(folder.totals.uploads, 2)
})

test('the live system is read through systemd, the journal and the loopback port, and says nothing more', { skip }, async () => {
  const fake = fakeSystem()
  const health = createServer((request, response) => response.end(JSON.stringify({ status: mark('status'), version: mark('version'), windowsVersion: '2026.12.2', backup: { stamp: mark('stamp'), ageSeconds: 5 }, schulnetz: { status: mark('status'), reason: mark('reason'), overdue: 2 } })))
  await new Promise((resolve) => health.listen(0, '127.0.0.1', resolve))
  try {
    const env = { FANOTES_PORT: String(health.address().port), ...Object.fromEntries((await import('./site-audit/stores.mjs')).STORES.map(([, variable, standard]) => [variable, join(data, standard.split('/').at(-1))])) }
    const ctx = audit.createContext({ options: { stateDir: join(data, 'fanotes-folder-sync') }, env, ...fake })
    const answer = (await answerOf(ctx, 'health')).data
    assert.equal(answer.units[0].active, 'failed')
    assert.equal(answer.units[0].restarts, 3)
    assert.deepEqual(answer.units[0].configuredLimits, { maxFiles: 50 })
    assert.equal(answer.server.offeredWindowsVersion, '2026.12.2')
    assert.equal(answer.server.gradePoller.overdue, 2)
    assert.equal((await answerOf(ctx, 'log')).data.source.state, 'ok')
    const found = (await answerOf(ctx, 'audit')).data.findings.map((item) => item.id)
    assert.ok(found.includes('unit-failed') && found.includes('unit-restarted'), String(found))
  } finally { await new Promise((resolve) => health.close(resolve)) }
})

test('wrong requests are refused without repeating what was asked or naming a path', { skip }, async () => {
  const ctx = context({ root: join(scratch, mark('nowhere')), log: join(scratch, mark('nolog')) })
  for (const tool of tools) await answerOf(ctx, tool.name)
  for (const answer of [
    await audit.callTool(context(), mark('tool'), {}),
    await audit.callTool(context(), 'sync', { [mark('option')]: 1 }),
    await audit.callTool(context(), 'sync', { limit: mark('limit') }),
    await audit.callTool(context(), 'log', { section: mail() }),
  ]) {
    assert.equal(answer.ok, false)
    assertClean(JSON.stringify(answer), 'a refusal')
  }
  const outputs = []
  const sink = { on() {}, write: (text, done) => { outputs.push(text); done?.() } }
  for (const argv of [[mark('command')], ['sync', `--${mark('flag')}`], ['sync', mark('word')], ['mcp', '--log', '-'], ['sync', '--key-file', join(scratch, mark('key'))], ['manifest', '--checkout', join(scratch, mark('checkout'))]]) {
    const code = await audit.run(argv, { output: sink })
    assert.notEqual(code, 0, argv[0])
  }
  assertClean(outputs.join(''), 'the command line')
})

test('the same over MCP', { skip }, async () => {
  const input = new PassThrough()
  const output = new PassThrough()
  let text = ''
  output.on('data', (chunk) => { text += chunk })
  const done = audit.run(['mcp', '--root', data, '--log', join(scratch, 'service.log')], { input, output, env: {} })
  const send = (message) => input.write(`${typeof message === 'string' ? message : JSON.stringify(message)}\n`)
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
  send({ jsonrpc: '2.0', method: 'notifications/initialized' })
  send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
  tools.forEach((tool, index) => send({ jsonrpc: '2.0', id: 10 + index, method: 'tools/call', params: { name: tool.name, arguments: {} } }))
  send(`{ broken ${mail()}`)
  send({ jsonrpc: '2.0', id: 100, method: mark('method') })
  send({ jsonrpc: '2.0', id: 101, method: 'tools/call', params: { name: mark('tool') } })
  input.end()
  assert.equal(await done, 0)
  const replies = text.trim().split('\n').map((line) => JSON.parse(line))
  assert.equal(replies.find((item) => item.id === 2).result.tools.length, tools.length)
  for (const tool of tools) assert.equal(JSON.parse(replies.find((item) => item.id === 10 + tools.indexOf(tool)).result.content[0].text).ok, true, tool.name)
  assertClean(text, 'MCP')
})

/** Every way to write and to listen throws: preloaded into the command's own process. */
const TRIPWIRE = `
const fs = require('node:fs'); const net = require('node:net'); const { syncBuiltinESMExports } = require('node:module')
const no = (what) => () => { process.stderr.write('TRIPWIRE ' + what + '\\n'); process.exit(99) }
const writes = ['writeFile', 'appendFile', 'mkdir', 'mkdtemp', 'rename', 'rm', 'rmdir', 'unlink', 'truncate', 'ftruncate', 'chmod', 'chown', 'utimes', 'futimes', 'link', 'symlink', 'copyFile', 'cp', 'createWriteStream']
for (const name of writes) for (const [target, key] of [[fs, name], [fs, name + 'Sync'], [fs.promises, name]]) if (typeof target[key] === 'function') target[key] = no(key)
for (const [target, key] of [[fs, 'openSync'], [fs, 'open'], [fs.promises, 'open']]) {
  const real = target[key]
  target[key] = function (path, flags, ...rest) {
    const writing = typeof flags === 'string' ? /[wa+]/.test(flags) : typeof flags === 'number' && (flags & (fs.constants.O_WRONLY | fs.constants.O_RDWR | fs.constants.O_CREAT | fs.constants.O_TRUNC)) !== 0
    if (writing) no(key + ' for writing')()
    return real.call(this, path, flags, ...rest)
  }
}
net.Server.prototype.listen = no('listen')
syncBuiltinESMExports()
`

test('an installed copy works on a read-only copy of the data, writes nothing and opens no port', { skip }, async () => {
  const { buildSiteAudit } = await import('../fanotes/scripts/build-site-audit.mjs')
  const { programFiles } = await import('./site-audit/manifest.mjs')
  // As on the server: only what a manifest lists, and no checkout around it.
  const installed = join(scratch, 'opt')
  const files = programFiles(join(HERE, '..'))
  for (const [name] of files) {
    const from = name.startsWith('audit-lib/') ? join(HERE, '..', 'fanotes', 'electron', name.slice(10)) : join(HERE, name)
    mkdirSync(dirname(join(installed, name)), { recursive: true })
    cpSync(from, join(installed, name))
  }
  buildSiteAudit(installed)
  write(join(installed, `${mark('extra')}.mjs`), '// left by somebody')
  writeFileSync(join(installed, 'disk-guard.mjs'), '// changed')
  rmSync(join(installed, 'service-log.mjs'))
  const manifest = join(scratch, 'manifest.json')
  write(manifest, { commit: 'a'.repeat(40), files: [...files, [`../${mark('escape')}.mjs`, 'x'], [mail(), 'x'], 5] })
  const tripwire = join(scratch, 'tripwire.cjs')
  write(tripwire, TRIPWIRE)

  const copy = join(scratch, 'copy')
  cpSync(data, copy, { recursive: true, verbatimSymlinks: true })
  execFileSync('chmod', ['-R', 'a-w', copy, installed])
  const before = picture(copy)
  const run = (...argv) => {
    const found = spawnSync(process.execPath, ['--require', tripwire, join(installed, 'scripts', 'site-audit.mjs'), ...argv, '--root', copy, '--json'], { encoding: 'utf8', timeout: 60_000 })
    assert.equal(found.stderr, '', argv[0])
    assert.equal(found.status, 0, `${argv[0]}: ${found.stdout}`)
    assertClean(found.stdout, argv[0])
    return JSON.parse(found.stdout)
  }
  for (const tool of tools) run(tool.name.replace(/_/gu, '-'), '--log', join(scratch, 'service.log'), '--manifest', manifest)
  run('integrity', '--verify')
  run('backups', '--hash')
  const drift = run('drift', '--manifest', manifest).data
  assert.deepEqual([drift.changed, drift.missing, drift.extraProgramFiles, drift.commit], [['disk-guard.mjs'], ['service-log.mjs'], 1, 'a'.repeat(40)])
  // Without a log file a copy does not ask the journal of this computer.
  assert.equal(run('log').data.source.state, 'not-asked')
  assert.deepEqual(picture(copy), before)
  assert.equal(existsSync(join(copy, 'fanotes-sync', 'probe.tmp')), false)
})

// ---------------------------------------------------------------- exact numbers must not point at a person

/** A small made-up server: accounts with chosen devices and damage, nothing planted. */
const world = (name) => {
  const base = join(scratch, name)
  const iso = (seconds) => new Date(Date.now() - seconds * 1000).toISOString()
  const add = ({ files = 3, devices = 1, client = {}, seen = 60, ownerName } = {}) => {
    const id = randomBytes(16).toString('hex')
    const directory = join(base, 'fanotes-sync', 'accounts', id)
    const entries = {}
    for (let index = 0; index < files; index += 1) {
      const file = randomBytes(32).toString('hex')
      const body = Buffer.from(`${index} `.repeat(30))
      entries[file] = { id: file, revision: index + 1, size: body.length, sha256: createHash('sha256').update(body).digest('hex'), updatedAt: iso(seen) }
      write(join(directory, 'blobs', file), body)
    }
    write(join(directory, 'index.json'), { revision: files, entries })
    write(join(directory, 'account.json'), { id, username: ownerName, createdAt: iso(86_400 * 13), devices: Object.fromEntries(Array.from({ length: devices }, () => [randomBytes(12).toString('hex'), { lastSeenAt: iso(seen), client }])), sessions: {} })
    return { id, directory }
  }
  return { base, add, iso, ctx: (options = {}) => audit.createContext({ options: { root: base, ...options }, env: {} }) }
}
const dataOf = async (ctx, name, args = {}) => {
  const answer = await audit.callTool(ctx, name, args)
  assert.equal(answer.ok, true, `${name}: ${JSON.stringify(answer)}`)
  return answer.data
}
const dayBack = (back) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10)

test('one person with several devices is not a group, and a healthy account is not a row', { skip }, async () => {
  const { add, ctx } = world('person')
  add({ devices: 3, client: { product: 'kantiplus', platform: 'android', version: '2026.11.7' }, seen: 40, ownerName: 'a' })
  add({ devices: 1, client: { product: 'desktop', platform: 'linux', version: '2026.12.2' } })
  const sync = await dataOf(ctx(), 'sync')
  for (const list of [sync.clientProducts, sync.clientPlatforms, sync.clientVersions]) assert.deepEqual(list, [{ what: 'few', count: null }])
  assert.deepEqual(sync.accounts, [])
  assert.deepEqual([sync.totals.withUsername, sync.usernameIndex, sync.bytesPerFile.aboutP50, sync.bytesPerAccount.aboutP95], [null, null, null, null])
})

test('the hours of the log do not add up to the diary of one account', { skip }, async () => {
  const { base, ctx } = world('timeline')
  const [one, other] = [randomBytes(16).toString('hex'), randomBytes(16).toString('hex')]
  const lines = []
  const line = (account, hoursAgo, more = {}) => lines.push(JSON.stringify({ time: new Date(Date.now() - hoursAgo * 3_600_000 - 1000).toISOString(), level: 'info', msg: 'sync', route: '/changes', method: 'GET', status: 200, durationMs: 5, account, ...more }))
  for (const hoursAgo of [7, 7, 8, 21, 22, 22, 22]) line(one, hoursAgo)
  for (let hoursAgo = 0; hoursAgo < 24; hoursAgo += 1) line(other, hoursAgo)
  line(one, 3, { route: '/files/:id', method: 'PUT', status: 507, reason: 'quota' })
  write(join(base, 'log'), lines.join('\n'))
  const context = ctx({ log: join(base, 'log') })
  const seen = new Set()
  for (let hours = 1; hours <= 48; hours += 1) {
    const found = await dataOf(context, 'log', { hours })
    // The rows never follow the window, and use of the app by one or two people is nowhere.
    seen.add(JSON.stringify(found.accounts))
    assert.deepEqual([found.lines.syncRequests, found.rounds.count, found.uploads.accepted, found.byStatus.filter((row) => row.what === '2xx')], [0, 0, 0, []], `${hours} hours`)
    assert.ok(found.series.every((hour) => hour.few && Object.keys(hour).join() === 'hour,errors,noRoom,few'), JSON.stringify(found.series))
    assert.equal(found.accountsSeen, null)
  }
  // The refused upload stays visible, its account only as a size of trouble.
  assert.deepEqual([...seen].map((rows) => JSON.parse(rows)), [[{ account: context.aliases.account(one), aboutConflicts: 0, aboutRefused: 1, aboutErrors: 1 }]])
  assert.deepEqual((await dataOf(context, 'log')).uploads.refused, [{ status: 507, why: 'quota', count: 1 }])
})

test('asking for other windows shows no single visit, and one share stays one share', { skip }, async () => {
  const { base, ctx } = world('usage')
  const days = {}
  for (let back = 0; back < 20; back += 1) days[dayBack(back)] = { websiteViews: 5, countries: { CH: { websiteViews: 5 }, ...(back === 3 ? { LI: { websiteViews: 1, desktopAppOpens: 1, downloads: 1 } } : {}), ...(back === 9 ? { LI: { websiteViews: 1 } } : {}) } }
  write(join(base, 'fanotes-analytics', 'aggregates.json'), { days })
  const answers = new Set()
  for (let back = 1; back <= 15; back += 1) answers.add(JSON.stringify((await dataOf(ctx(), 'usage', { days: back })).countries))
  assert.deepEqual([...answers].map((text) => JSON.parse(text)), [[{ what: 'CH', count: 99 }, { what: 'few', count: null }]])

  write(join(base, 'fanotes-shares', 'a.json'), { mode: 'live', kind: 'folder', notes: [{}], updatedAt: new Date(Date.now() - 90_000).toISOString() })
  const { links } = await dataOf(ctx(), 'shares')
  assert.deepEqual([links.total, links.notes, links.bytes, links.byMode, links.byKind, links.lastChange.newestWithinSeconds], [1, null, null, [{ what: 'few', count: null }], [{ what: 'few', count: null }], null])
})

test('a number out of somebody else\'s record carries nothing, and fewer than three installations have no value', { skip }, async () => {
  const { base, ctx } = world('numbers')
  const record = (installId) => JSON.stringify({ installId, receivedAt: Date.now(), app: {}, perf: { startup: { medianMs: 41_791_234_567 }, penLatency: { p50: 41.791234567 }, stalls: { count: 1, maxMs: 41_791_234_567 } }, sync: { days: [{ cycles: 41_791_234_567, errors: { offline: 1 } }] }, updates: { days: [{ failed: { checksum: 1 } }] } })
  const file = join(base, 'fanotes-diagnostics', `${dayBack(0)}.jsonl`)
  write(file, [record('a'), record('a'), record('b')].join('\n'))
  const few = await dataOf(ctx(), 'performance')
  assert.deepEqual([few.startupMs.p50, few.penP50Ms.p95, few.stalls.worstMs, few.builds.fewCount], [null, null, null, null])
  const errors = await dataOf(ctx(), 'errors')
  assert.deepEqual([errors.syncOnDevices.cycles, errors.syncOnDevices.failed, errors.updateFailures, errors.diagnostics.installsSeenOnce], [null, [{ what: 'few', count: null }], [{ what: 'few', count: null }], null])
  write(file, [record('a'), record('b'), record('c')].join('\n'))
  const enough = JSON.stringify([await dataOf(ctx(), 'performance'), await dataOf(ctx(), 'errors')])
  assert.equal(/41791234567|41\.791234567/u.test(enough), false)
  assert.ok(enough.includes('"startupMs":{"installs":3,"p50":600000,"p95":600000}'), enough)
  assert.equal((await dataOf(ctx(), 'errors', { days: 1 })).days, 7)
})

test('one damaged account does not stop the others', { skip }, async () => {
  const { add, ctx } = world('hostile')
  add({ files: 2 })
  const big = add({ files: 1 })
  write(join(big.directory, 'account.json'), `{"sessions":{${Array.from({ length: 150_000 }, (_, index) => `"${index.toString(36)}":{"lastSeenAt":1}`).join(',')}}}`)
  const sync = await dataOf(ctx(), 'sync')
  assert.deepEqual([sync.totals.accounts, sync.totals.accountsRead, sync.totals.files], [2, 2, 3])
  assert.deepEqual((await dataOf(ctx(), 'audit')).notChecked.filter((item) => item.area === 'accounts'), [])
})

test('windows of the log an hour apart do not differ: faults have no floor', { skip }, async () => {
  const { base, ctx } = world('hours')
  const account = randomBytes(16).toString('hex')
  const conflict = (hoursAgo) => JSON.stringify({ time: new Date(Date.now() - hoursAgo * 3_600_000).toISOString(), level: 'info', msg: 'sync', route: '/files/:id', method: 'PUT', status: 409, reason: 'stale', durationMs: 5, account })
  write(join(base, 'log'), [3, 8, 30].map(conflict).join('\n'))
  const context = ctx({ log: join(base, 'log') })
  const windows = new Map()
  for (const hours of [1, 2, 5, 10, 24, 25, 60, 168, 169, 720, 721, 2160]) {
    const found = await dataOf(context, 'log', { hours })
    windows.set(hours, [found.hours, found.conflicts.total])
  }
  assert.deepEqual([...windows.values()], [...Array(5).fill([24, 2]), ...Array(3).fill([168, 3]), ...Array(2).fill([720, 3]), ...Array(2).fill([2160, 3])])
})

test('a check of a backup cut short by the time limit gives rounded counts', { skip }, async (t) => {
  const { base, add } = world('cut')
  for (const files of [3, 3, 3]) add({ files })
  cpSync(join(base, 'fanotes-sync'), join(base, 'fanotes-sync-backups', '20261222T010000Z'), { recursive: true })
  const { backups, storeFolders } = await import('./site-audit/stores.mjs')
  // A clock that moves one step per look at it: every place where the limit can fall.
  let clock = 0
  t.mock.method(Date, 'now', () => (clock += 1))
  const seen = new Set()
  for (let deadline = 1; deadline <= 60; deadline += 1) {
    clock = 0
    const { data } = await backups({ folders: storeFolders({ copy: base }), now: 0, args: { hash: true }, deadline, hashed: 0 })
    if (data.check) seen.add(`${data.check.accountsChecked}:${data.check.filesChecked}`)
  }
  // Whole: 9 files of 3 accounts. Cut: a power of two or nothing, never 3 or 6.
  assert.ok(seen.has('3:9') && [...seen].some((item) => /^[12]:/u.test(item)), String([...seen]))
  for (const item of seen) { const [accounts, files] = item.split(':').map(Number); assert.ok(accounts === 3 || Number.isInteger(Math.log2(files || 1)), item) }
})

test('whois gives the folder of a pseudonym to a terminal with the key file, and to nobody else', { skip }, async () => {
  const { base, add } = world('whois')
  const { id } = add({ ownerName: 'a' })
  const key = join(base, 'key')
  const otherKey = join(base, 'other-key')
  write(key, randomBytes(32).toString('hex'))
  write(otherKey, randomBytes(32).toString('hex'))
  const pseudonym = audit.createContext({ options: { root: base, keyFile: key }, env: {} }).aliases.account(id)
  const ask = async (argv, isTTY = true) => {
    let text = ''
    const code = await audit.run(['whois', ...argv, '--root', base], { env: {}, output: { isTTY, on() {}, write: (chunk, done) => { text += chunk; done?.() } } })
    return { code, text, ...JSON.parse(text) }
  }
  const found = await ask([pseudonym, '--key-file', key])
  assert.deepEqual([found.code, found.data], [0, { accountFolder: id }])
  for (const [argv, isTTY, message] of [
    [[pseudonym, '--key-file', key], false, /only on a terminal/u],
    [[pseudonym], true, /cannot be found again/u],
    [[pseudonym, '--key-file', otherKey], true, /No account/u],
    [['acc-000000000000', '--key-file', key], true, /No account/u],
    [[id, '--key-file', key], true, /needs one pseudonym/u],
  ]) {
    const refused = await ask(argv, isTTY)
    assert.notEqual(refused.code, 0)
    assert.match(refused.error.message, message)
    assert.equal(refused.text.includes(id), false)
  }
  // A real process writing into a pipe.
  const piped = spawnSync(process.execPath, [join(HERE, 'scripts', 'site-audit.mjs'), 'whois', pseudonym, '--key-file', key, '--root', base], { encoding: 'utf8', timeout: 60_000 })
  assert.deepEqual([piped.status, piped.stdout.includes(id), piped.stderr], [2, false, ''])
  const context = audit.createContext({ options: { root: base, keyFile: key }, env: {} })
  const listed = await audit.handleMessage(context, { jsonrpc: '2.0', id: 1, method: 'tools/list' })
  assert.equal(listed.result.tools.some((tool) => /whois/u.test(tool.name)), false)
  const called = await audit.handleMessage(context, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'whois', arguments: {} } })
  assert.equal(called.error.message, 'Unknown tool.')
})

test('a server fault of the website is a finding, by kind of route and without its path', { skip }, async () => {
  const { base, ctx } = world('faults')
  const secret = 'zqfaultpathvx'
  const fault = (label, stamp = '') => [`${stamp}[${label}] server fault: Error: ENOENT: no such file or directory, lstat '/mnt/${secret}/INSTALL_ARCH.md'`, '    at async lstat (node:internal/fs/promises:1:1) {', '  errno: -2,', `  path: '/mnt/${secret}'`, '}']
  const now = `${Math.floor(Date.now() / 1000)}.000001 host node[1]: `
  write(join(base, 'log'), [...fault('GET /download/windows-guide'), ...fault('HEAD /download/beta/install-guide', now), ...fault('GET /download/install-guide', '1000000000.000001 host node[1]: '), ...fault(`GET /${secret}`), ...fault(secret), ...fault('bug-report')].join('\n'))
  const context = ctx({ log: join(base, 'log') })
  const log = await dataOf(context, 'log', { section: 'errors' })
  assert.deepEqual(log.errors.serverFaults, [{ what: 'install-guide', count: 2 }, { what: 'bug-report', count: 1 }, { what: 'other', count: 1 }, { what: 'page', count: 1 }])
  const findings = (await dataOf(context, 'audit')).findings.filter((item) => item.id === 'server-faults')
  assert.deepEqual(findings.find((item) => item.route === 'install-guide')?.count, 2)
  assert.equal(JSON.stringify([log, findings]).includes(secret), false)
})

test('programs come from fixed paths, and words of the round log from a fixed list', { skip }, async () => {
  const context = audit.createContext({ env: { PATH: join(scratch, 'bin') } })
  assert.deepEqual([context.systemctl, context.journalctl], ['/usr/bin/systemctl', '/usr/bin/journalctl'])
  const { createRounds, WORDS } = await import('../fanotes/folder-sync/src/rounds.mjs')
  const stateDir = join(scratch, 'words')
  mkdirSync(stateDir)
  const rounds = createRounds({ stateDir })
  for (const error of ['max-muster', 'zeugnis', 'geheimplan-lena-2026', 'EMAXMUSTER', 'MusterError', 'Max Muster']) rounds.event('turn-failed', { error })
  assert.deepEqual(readFileSync(join(stateDir, 'rounds.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line).error), Array(6).fill('other'))
  const { ROUND_WORDS } = await import('./site-audit/folder.mjs')
  assert.deepEqual([...WORDS].sort(), [...ROUND_WORDS].sort())
})

test('a missing module of an installation gives the usual answer and no path', { skip }, async () => {
  const { buildSiteAudit } = await import('../fanotes/scripts/build-site-audit.mjs')
  const installed = join(scratch, 'broken')
  buildSiteAudit(installed)
  rmSync(join(installed, 'audit-lib', 'main-lag.cjs'))
  const found = spawnSync(process.execPath, [join(installed, 'scripts', 'site-audit.mjs'), 'overview', '--json'], { encoding: 'utf8', timeout: 60_000 })
  assert.deepEqual([found.status, found.stderr, JSON.parse(found.stdout).error.code], [1, '', 'failed'])
  assert.equal(found.stdout.includes(scratch), false)
})

test('names from the operator\'s list are said once and not remembered', { skip }, async () => {
  const { gate } = await import('./site-audit/frame.mjs')
  assert.deepEqual(gate(['zzz.mjs'], new Set(['zzz.mjs'])), ['zzz.mjs'])
  assert.deepEqual(gate(['zzz.mjs']), ['other'])
})

test('the source has no way to listen, to write or to delete', () => {
  const sources = ['scripts/site-audit.mjs', ...readdirSync(join(HERE, 'site-audit')).map((name) => `site-audit/${name}`)]
  for (const name of sources) assert.equal(/\.listen\(|createServer|writeFile|appendFile|\bunlink|\brm(?:Sync)?\(|\brename|mkdir|createWriteStream/u.test(readFileSync(join(HERE, name), 'utf8')), false, name)
})

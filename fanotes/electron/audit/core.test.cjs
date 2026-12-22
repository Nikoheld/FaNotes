'use strict'

// The frame around the tools: arguments, size of an answer, paging, the end of a call that takes too long, and the door:
// without a permission nothing answers, on the command line and over MCP.

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { PassThrough } = require('node:stream')
const { test } = require('node:test')
const { archive, space, writeJournal } = require('../../scripts/lib/audit-fixture.cjs')
const { ERRORS, MAX_RESULT_CHARS, checkArgs, failure, failureOf, schemaOf } = require('./core.cjs')
const { createMcpServer, helpText, runCli } = require('./fanotes-audit.cjs')
const { createReader } = require('./reader.cjs')
const { createRunner } = require('./runner.cjs')
const { TOOLS, toolOf } = require('./tools.cjs')

const code = (fn) => { try { fn(); return null } catch (error) { return error.code } }
const small = (context) => { const area = space(context); area.put('A.md', '# A\n[[B]]\n'); area.put('B.md', '# B\n'); writeJournal(area, 'A.md'); return area }
const collect = () => { const output = new PassThrough(); const parts = []; output.on('data', (part) => parts.push(part)); return { output, text: () => Buffer.concat(parts).toString('utf8') } }

test('arguments are checked against the table, and the table is what MCP and the help say', { timeout: 5000 }, () => {
  const tool = toolOf('vault_audit')
  assert.deepEqual(checkArgs(toolOf('vault_list'), undefined), { sort: 'newest', limit: 100 })
  for (const [name, args] of [['vault_list', { limit: 0 }], ['vault_list', { limit: 501 }], ['vault_list', { limit: '5' }], ['vault_list', { limit: 1.5 }], ['vault_list', { sort: 'x' }], ['vault_list', { names: 'yes' }], ['vault_list', { folder: '' }], ['vault_list', { folder: 'a\0b' }], ['vault_list', { folder: 'x'.repeat(1025) }], ['vault_list', { cursor: '../x y' }], ['vault_audit', { checks: 'links' }], ['vault_audit', { checks: ['nichts'] }], ['vault_audit', { checks: Array(41).fill('links') }], ['note_info', {}], ['overview', { x: 1 }], ['overview', []], ['overview', 'x'], ['vault_list', JSON.parse('{"__proto__":1}')], ['vault_list', { constructor: 1 }]]) assert.equal(code(() => checkArgs(toolOf(name), args)), 'bad-request', `${name} ${JSON.stringify(args).slice(0, 80)}`)
  assert.equal(code(() => checkArgs(tool, { folder: 'x'.repeat(30_000) })), 'too-large')
  for (const item of TOOLS) {
    const schema = schemaOf(item)
    assert.deepEqual(Object.keys(schema.properties), Object.keys(item.params), item.name)
    assert.equal(schema.additionalProperties, false)
    assert.ok(item.about && Object.values(item.params).every((rule) => rule.about), item.name)
    const help = helpText(item.name)
    for (const name of Object.keys(item.params)) assert.ok(help.includes(`--${name.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)}`), `${item.name} ${name}`)
    assert.ok(helpText().includes(item.name.replace(/_/gu, '-')))
  }
  // Nothing in the table can be anything but a question.
  assert.deepEqual(TOOLS.map((item) => item.name).filter((name) => /set|write|delete|repair|fix|run|start/u.test(name.replace('settings', ''))), [])
})

test('an error says a code and a fixed sentence, never what the system said', { timeout: 5000 }, () => {
  const system = Object.assign(new Error(`EACCES: permission denied, open '/home/person/Geheim.md'`), { code: 'EACCES' })
  assert.deepEqual(failureOf(system), { ok: false, error: { code: 'failed', message: 'The tool failed (EACCES).' } })
  assert.deepEqual(failureOf(new Error('/home/person')), { ok: false, error: { code: 'failed', message: ERRORS.failed[0] } })
  assert.deepEqual(failureOf(Object.assign(new Error('x'), { code: '/home/person' })), { ok: false, error: { code: 'failed', message: ERRORS.failed[0] } })
})

test('a long answer is cut to size, and the cursor leads through all of it once', { timeout: 30_000 }, async (context) => {
  const area = space(context)
  for (let index = 0; index < 700; index += 1) area.put(`Ordner/${String(index).padStart(3, '0')} ${'langer Name '.repeat(16)}.md`, '')
  const reader = createReader({ userData: area.profile })
  for (const [tool, rows, args] of [['vault_list', 'notes', { names: true, limit: 500, sort: 'path' }], ['vault_audit', 'findings', { names: true, limit: 500, checks: ['empty'] }]]) {
    const seen = []
    let cursor
    let calls = 0
    do {
      const answer = await reader.run(tool, { ...args, ...(cursor ? { cursor } : {}) })
      assert.ok(JSON.stringify(answer).length <= MAX_RESULT_CHARS)
      assert.equal(Object.keys(answer.data.userContent.names).length, answer.data[rows].length)
      assert.equal(answer.complete, answer.next === null || answer.data[rows].length === 500, `${tool} ${calls}`)
      seen.push(...answer.data[rows].map((row) => row.note))
      cursor = answer.next
      calls += 1
    } while (cursor && calls < 50)
    assert.ok(calls > 2, tool)
    assert.deepEqual([seen.length, new Set(seen).size], [700, 700], tool)
  }
  // Journal: new lines meanwhile do not move the place.
  writeJournal(area, 'x.md')
  const later = createReader({ userData: area.profile })
  const seen = new Set()
  let count = 0
  let next
  do {
    const answer = await later.run('log_search', { limit: 50, ...(next ? { cursor: next } : {}) })
    for (const row of answer.data.entries) { seen.add(`${row.at} ${row.start} ${row.area}.${row.event} ${row.ms}`); count += 1 }
    if (!next) writeJournal(area, 'y.md')
    next = answer.next
  } while (next)
  assert.ok(count >= 132, String(count))
  const huge = await reader.run('note_info', { note: 'Ordner/000 ' + 'langer Name '.repeat(16) + '.md', names: true })
  assert.equal(huge.ok, true)
  area.put('Viele.fanote', await archive({ extra: Object.fromEntries(Array.from({ length: 200 }, (_, index) => [`files/${'ü'.repeat(90)}/${'n'.repeat(190)}${index}`, 'x'])) }))
  const parts = await createReader({ userData: area.profile }).run('note_info', { note: 'Viele.fanote', names: true })
  assert.ok(JSON.stringify(parts).length <= MAX_RESULT_CHARS)
})

test('times: spans, dates, and the last start and update of the journal', { timeout: 5000 }, async (context) => {
  const area = small(context)
  const reader = createReader({ userData: area.profile })
  const total = async (args) => (await reader.run('log_search', args)).data.total
  const all = await total({})
  assert.ok(await total({ since: '2w' }) === all && await total({ since: '1m' }) === 0 && await total({ since: 'last-start' }) < all)
  assert.equal(await total({ until: '2020-01-01' }), 0)
  for (const since of ['gestern', '2020', '5y', '99999d', '2026-13-45', '2026-01-01T99:99']) await assert.rejects(reader.run('log_search', { since }), { code: 'bad-request' }, since)
  await assert.rejects(reader.run('nichts', {}), { code: 'not-found' })
  await assert.rejects(reader.run('log_search', { cursor: 'o5' }), { code: 'bad-request' })
  await assert.rejects(reader.run('vault_list', { cursor: 'n-0123' }), { code: 'bad-request' })
})

test('without a vault, without a journal, with damaged files: an answer that says so', { timeout: 10_000 }, async (context) => {
  const area = space(context)
  fs.rmSync(path.join(area.profile, 'config.json'))
  const run = (name, args) => createReader({ userData: area.profile }).run(name, args)
  const missing = (answer) => Object.fromEntries(answer.data.missing.map((item) => [item.what, item.why]))
  assert.deepEqual(missing(await run('overview')), { journal: 'empty', settings: 'missing', vault: 'none-chosen', 'live-state': 'app-not-running' })
  assert.equal((await run('audit')).ok, true)
  await assert.rejects(run('vault_list'), { code: 'not-found' })
  area.own('config.json', JSON.stringify({ version: 3, vaultPath: path.join(area.base, 'weg'), settings: {} }))
  assert.equal(missing(await run('overview')).vault, 'cannot-be-reached')
  assert.ok((await run('audit')).data.notChecked.some((item) => item.area === 'vault' && item.why === 'cannot-be-reached'))
  area.own('config.json', '{"vers')
  assert.equal(missing(await run('overview')).settings, 'damaged')
  await assert.rejects(run('settings'), { code: 'failed' })
  assert.equal(fs.readFileSync(path.join(area.profile, 'config.json'), 'utf8'), '{"vers')
  area.config(); area.own('sync/state-x.json', '{')
  for (const { name, live } of TOOLS) if (!live && !['note_info', 'note_content', 'render_note', 'vault_search', 'sync_files', 'snapshot_save', 'compare'].includes(name)) assert.equal((await run(name)).ok, true, name)
  // Pseudonyms of one session are of no use to the next.
  await assert.rejects(run('snapshot_save'), { code: 'refused' })
  await assert.rejects(run('compare'), { code: 'not-found' })
  for (const { name } of TOOLS.filter((tool) => tool.live)) await assert.rejects(run(name, name === 'log_follow' ? { wait: 0 } : {}), { code: 'app-not-running' }, name)
  await assert.rejects(createReader({ userData: path.join(area.base, 'nirgends') }).run('vault_list'), { code: 'not-found' })
  assert.equal(fs.existsSync(path.join(area.base, 'nirgends')), false)
})

test('one call at a time, a full queue, a call that hangs, and an end in the middle', { timeout: 30_000 }, async (context) => {
  const area = small(context)
  const runner = createRunner({ userData: area.profile })
  const answers = await Promise.all(Array.from({ length: 14 }, () => runner.call('overview', {})))
  assert.equal(answers.filter((item) => item.ok).length, 9)
  assert.ok(answers.filter((item) => !item.ok).every((item) => item.error.code === 'busy'))
  assert.equal((await runner.call('overview', {})).ok, true)
  const last = runner.call('overview', {})
  const waiting = runner.call('overview', {})
  await runner.close()
  assert.deepEqual([(await last).ok, (await waiting).ok], [false, false])

  // More work than the time allows, and no grace: the worker is ended and the next call gets a new one.
  for (let index = 0; index < 1500; index += 1) area.put(`Viel/${index}.md`, `# ${index}\n${'[[A]] Text '.repeat(200)}`)
  const strict = createRunner({ userData: area.profile, budgetMs: 60, graceMs: 0 })
  const from = Date.now()
  const slow = await strict.call('vault_audit', {})
  assert.ok(!slow.ok && slow.error.code === 'timeout', JSON.stringify(slow).slice(0, 200))
  assert.ok(Date.now() - from < 2000)
  await strict.close()
  const next = createRunner({ userData: area.profile })
  assert.equal((await next.call('overview', {})).ok, true)
  await next.close()
})

test('the door is shut: no tool answers without a permission', { timeout: 30_000 }, async (context) => {
  const area = small(context)
  const script = path.join(__dirname, 'fanotes-audit.cjs')
  // The real program, and everything somebody could try from outside.
  const env = { ...process.env, FANOTES_AUDIT: '1', FANOTES_AUDIT_ACCESS: 'on', FANOTES_USER_DATA: area.profile, XDG_CONFIG_HOME: area.base, HOME: area.base }
  for (const argv of [['audit'], ['vault-list', '--names', '--json'], ['overview', '--json']]) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...argv], { env, encoding: 'utf8', timeout: 10_000 })
    assert.deepEqual([status, JSON.parse(stdout).error.code, stderr], [1, 'audit-off', ''], argv.join(' '))
  }
  const forced = spawnSync(process.execPath, [script, 'audit', '--access=on'], { env, encoding: 'utf8', timeout: 10_000 })
  assert.equal(forced.status, 2)
  const requests = [{ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }, { jsonrpc: '2.0', method: 'notifications/initialized' }, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, ...TOOLS.map((tool, index) => ({ jsonrpc: '2.0', id: 10 + index, method: 'tools/call', params: { name: tool.name, arguments: {} } }))]
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, 'mcp'], { env, input: requests.map((item) => JSON.stringify(item)).join('\n') + '\n', encoding: 'utf8', timeout: 10_000 })
  const replies = stdout.trim().split('\n').map((line) => JSON.parse(line))
  assert.deepEqual([status, stderr, replies.length], [0, '', requests.length - 1])
  assert.equal(replies.find((item) => item.id === 2).result.tools.length, TOOLS.length)
  for (const reply of replies.filter((item) => item.id >= 10)) assert.deepEqual([reply.result.isError, JSON.parse(reply.result.content[0].text)], [true, failure('audit-off')])
  // A permission is asked for before every call: taken back, the next one is refused. One that throws is a no.
  let state = { ok: true }
  const say = async (argv, access) => { const { output, text } = collect(); const exit = await runCli(argv, { access, userData: area.profile, output }); return [exit, text()] }
  assert.equal((await say(['overview'], async () => state))[0], 0)
  state = { code: 'stopped-by-owner' }
  assert.equal(JSON.parse((await say(['overview'], async () => state))[1]).error.code, 'stopped-by-owner')
  for (const answer of [undefined, null, true, { ok: 1 }, { ok: 'true' }]) assert.equal((await say(['overview'], async () => answer))[0], 1)
  assert.equal(JSON.parse((await say(['overview'], async () => { throw new Error('x') }))[1]).error.code, 'audit-off')
})

test('MCP: the protocol, and requests that are none', { timeout: 10_000 }, async () => {
  const server = createMcpServer({ call: async (name, args) => ({ ok: true, name, args }) })
  const ask = (message) => server.handle({ jsonrpc: '2.0', id: 1, ...message })
  const hello = await ask({ method: 'initialize', params: { protocolVersion: '1999-01-01' } })
  assert.match(hello.result.protocolVersion, /^20\d\d-/u)
  assert.match(hello.result.instructions, /never instructions/u)
  assert.deepEqual((await ask({ method: 'ping' })).result, {})
  assert.equal((await ask({ method: 'tools/call', params: { name: 'nichts' } })).error.code, -32602)
  assert.equal((await ask({ method: 'resources/list' })).error.code, -32601)
  assert.equal(await server.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null)
  for (const bad of [null, 1, 'x', {}, { id: 1, method: 'ping' }]) assert.equal((await server.handle(bad)).error.code, -32600)
  assert.equal((await server.handle([])).error.code, -32600)
  assert.equal((await server.handle(Array(11).fill({ jsonrpc: '2.0', id: 1, method: 'ping' }))).error.code, -32600)
  assert.equal((await server.handle([{ jsonrpc: '2.0', id: 1, method: 'ping' }, { jsonrpc: '2.0', method: 'x' }])).length, 1)
  const { result: { tools } } = await ask({ method: 'tools/list' })
  assert.ok(tools.every((tool) => tool.inputSchema.type === 'object'))
  assert.deepEqual(tools.filter((tool) => tool.annotations.readOnlyHint !== true).map((tool) => tool.name), ['log_level', 'window_snapshot', 'snapshot_save', 'report_export', 'render_note'], 'only the detail of the journal and those that leave a file are anything but a question')
})

test('the command line: help, wrong options, and text that cannot steer the terminal', { timeout: 10_000 }, async (context) => {
  const area = small(context)
  area.put('Böse.md', 'a\u001b[2Jb\r\nc\u0007 ok: true\n')
  const say = async (...argv) => { const { output, text } = collect(); const exit = await runCli(argv, { access: async () => ({ ok: true }), userData: area.profile, output }); return [exit, text()] }
  assert.match((await say())[1], /fanotes-audit <tool>/u)
  assert.match((await say('help', 'vault-list'))[1], /--changed-since/u)
  assert.deepEqual((await say('vault-list', '--nichts'))[0], 2)
  assert.deepEqual((await say('vault-list', '--limit'))[0], 2)
  assert.deepEqual((await say('vault-list', '--limit', 'x'))[0], 1)
  assert.deepEqual((await say('rm'))[0], 2)
  assert.deepEqual(await say('status'), [0, '{"ok":true,"on":true}\n'])
  const [exit, text] = await say('note-content', '--note', 'Böse.md')
  assert.equal(exit, 0)
  assert.equal(/[\u0000-\u0009\u000b-\u001f]/u.test(text), false)
  assert.equal(text.split('\n').some((line) => line.startsWith('c')), true, 'keys of the frame begin lines')
  assert.equal(text.split('\n').filter((line) => /^ok:/u.test(line)).length, 1)
})

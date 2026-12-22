'use strict'

// Every tool with every option on a vault and a profile that hold planted secrets and hostile text (scripts/lib/
// audit-fixture.cjs), asked in the three ways there are. A tool or an option without a case here fails the test.

const assert = require('node:assert/strict')
const { PassThrough } = require('node:stream')
const { test } = require('node:test')
const { HOSTILE, ORDER, RUNS, SECRETS, buildAll } = require('../../scripts/lib/audit-fixture.cjs')
const { LIVE_CASES, standIn } = require('../../scripts/lib/audit-live-fixture.cjs')
const { NOTICE } = require('./core.cjs')
const { createMcpServer, runCli } = require('./fanotes-audit.cjs')
const { createReader } = require('./reader.cjs')
const { createRunner } = require('./runner.cjs')
const { TOOLS, toolOf } = require('./tools.cjs')

const NOTE = 'Mathe/Algebra.fanote'
/** Its pages were drawn, and nothing secret is in its text. */
const DRAWN = `Mathe/Algebra (Konflikt ${SECRETS.deviceName} 2026-12-01 10-00).fanote`
const RANGE = { since: '3w', until: new Date(Date.now() + 86_400_000).toISOString() }
const CASES = {
  overview: [{}],
  audit: [{}, { depth: 'full', names: true, since: '2w' }, { areas: ['sync', 'updates', 'journal'] }],
  log_search: [{ limit: 500 }, { ...RANGE, names: true, order: 'oldest', limit: 500 }, { level: 'warn', areas: ['save', 'window'], event: 'failed' }, { note: NOTE }, { text: 'failed', start: 'deadbeef' }, { limit: 1, cursor: '1.deadbeef.1', order: 'oldest' }],
  timeline: [{ ...RANGE, limit: 500 }, { ...RANGE, names: true, order: 'oldest', limit: 500 }, { ...RANGE, level: 'error', areas: ['app'] }, { ...RANGE, note: NOTE, names: true }, { ...RANGE, group: 'day' }, { ...RANGE, group: 'start' }, { ...RANGE, limit: 3, cursor: `${Date.now()}.disk.1` }],
  errors: [{}, { ...RANGE, areas: ['save', 'window', 'app'], limit: 500, names: true }, { limit: 1, cursor: 'o1' }],
  stats: [{ limit: 1000 }, { metric: 'saves', bucket: 'hour', ...RANGE }, { metric: 'memory.main', bucket: 'week', cursor: 'o0' }],
  performance: [...toolOf('performance').params.kind.values.map((kind) => ({ kind, ...RANGE, names: true })), { limit: 1, cursor: 'o1' }],
  vault_overview: [{}, { names: true }],
  vault_audit: [{}, { names: true, limit: 500 }, { checks: ['links'], limit: 1, cursor: 'o1', names: true }, { folder: 'Mathe', names: true }],
  check_integrity: [{}, { names: true, limit: 1 }, { folder: 'Bio' }, { note: 'Kaputt.fanote', names: true }, { cursor: 'FIRST' }],
  vault_list: [{}, { names: true, limit: 500, sort: 'path' }, { folder: 'Mathe', kind: 'markdown', form: 'archive', changedSince: '4w' }, { limit: 1, cursor: 'o1' }],
  vault_search: [{ query: 'a', names: true, limit: 100 }, { query: ORDER, names: true }, { query: 'Passwort', names: true, folder: 'Bio' }, { query: 'a', names: true, limit: 1, cursor: 'FIRST' }],
  note_info: [NOTE, 'Mathe/Analysis.fanote', 'Bio/Skript.fanote', 'Kaputt.fanote', 'Roman.story', 'Mathe/Befehl.md', `Mathe/${ORDER}.md`].flatMap((note) => [{ note }, { note, names: true }]),
  note_content: [NOTE, 'Bio/Skript.fanote', 'Roman.story', 'Mathe/Befehl.md'].flatMap((note) => ['text', 'boxes', 'recognised'].map((part) => ({ note, part }))).concat({ note: NOTE, maxChars: 40, cursor: 'o20' }),
  sync_status: [{}],
  sync_files: [{ limit: 500, names: true }, { state: 'synced', names: true }, { folder: 'Mathe', limit: 1, cursor: 'o1' }],
  conflicts: [{}, { names: true, limit: 500, cursor: 'o0' }],
  conversions: [{}, { names: true, limit: 500, cursor: 'o0' }, { state: 'removed', run: RUNS.convert, names: true }],
  updates: [{}, { since: '90d' }],
  settings: [{}, { names: true }],
  environment: [{}, { names: true }],
  snapshot_save: [{}, { names: true }],
  compare: [{}, { names: true, limit: 500 }, { from: 'SNAPSHOT', to: 'SNAPSHOT', limit: 1, cursor: 'o0' }],
  report_export: [{}, { names: true, since: '2w' }],
  render_note: [{ note: DRAWN, text: true }],
  backups: [{}, { names: true, limit: 500, cursor: 'o0' }, { verify: true, names: true }],
  check_import: [{}, { names: true, limit: 1 }, { cursor: 'OLD', names: true }],
  ...LIVE_CASES,
}

const slices = (secret) => {
  const bytes = Buffer.from(secret, 'utf8')
  // Within longer Base64 a secret can start at any of three places; its middle then looks the same each time.
  const inner = (encoding) => [0, 1, 2].map((shift) => Buffer.concat([Buffer.alloc(shift, 0x20), bytes]).toString(encoding).slice(shift ? 4 : 0, -4)).filter((part) => part.length >= 12)
  return [secret, secret.normalize('NFD'), JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret), encodeURIComponent(secret).toLowerCase(), encodeURIComponent(secret).replace(/%20/gu, '+'), bytes.toString('hex'), bytes.toString('hex').toUpperCase(), ...inner('base64'), ...inner('base64url')]
}
const FORMS = Object.entries(SECRETS).map(([name, secret]) => [name, [...new Set(slices(secret))]])
/** Names of the secrets found in a text; never the secrets themselves, which would land in the log of the test. */
const leaked = (text) => FORMS.filter(([, forms]) => forms.some((form) => text.includes(form))).map(([name]) => name)

/** Every string outside `userContent`, property names too. */
const outside = (value, found = []) => {
  if (typeof value === 'string') found.push(value)
  else if (value && typeof value === 'object') for (const [key, item] of Object.entries(value)) { if (!Array.isArray(value)) found.push(key); if (key !== 'userContent') outside(item, found) }
  return found
}
// Names of the fixture that no program word contains.
const NAMES = ['Mathe', 'Analysis', 'Algebra', 'Befehl', 'Skript', 'Kaputt', 'Nirgends', 'Konflikt', 'planted-addon', 'fehlt.png', '/home/', 'acc-planted', 'IGNORE', 'rm -rf', '\u001b', '\u202e', '\u{e0041}']

const check = (label, answer, text = JSON.stringify(answer)) => {
  assert.equal(answer.ok, true, `${label}: ${text.slice(0, 200)}`)
  assert.equal(answer.notice, NOTICE, label)
  assert.ok(text.length <= 60_000, `${label}: ${text.length} characters`)
  assert.deepEqual(leaked(text), [], label)
  const strings = outside(answer.data).join('\n')
  // `next` and other pieces of the frame hold no names either.
  const frame = `${strings}\n${JSON.stringify({ ...answer, data: null })}`
  assert.deepEqual(NAMES.filter((name) => frame.includes(name)), [], label)
}
const withFirst = async (run, args) => {
  if (args.from === 'SNAPSHOT') { const [id] = (await run('compare', {})).data.snapshots; return { ...args, from: id, to: id } }
  if (args.cursor === 'OLD') return { ...args, cursor: (await run('check_import', { limit: 1 })).data.notes[0].note }
  if (args.cursor !== 'FIRST') return args
  const { data } = await run('vault_list', { sort: 'path', limit: 1 })
  return { ...args, cursor: data.notes[0].note }
}
const kebab = (name) => name.replace(/_/gu, '-').replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)
const flags = (args) => Object.entries(args).flatMap(([name, value]) => (value === true ? [`--${kebab(name)}`] : [`--${kebab(name)}=${Array.isArray(value) ? value.join(',') : value}`]))

test('every tool and every option has a case here', { timeout: 10_000 }, () => {
  assert.deepEqual(Object.keys(CASES).sort(), TOOLS.map((tool) => tool.name).sort())
  for (const tool of TOOLS) {
    const used = new Set(CASES[tool.name].flatMap(Object.keys))
    assert.deepEqual(Object.keys(tool.params).filter((name) => !used.has(name)), [], tool.name)
  }
})

test('no planted secret comes out of any tool, and names and hostile text stand only under userContent', { timeout: 120_000 }, async (context) => {
  const area = await buildAll(context)
  process.env.FANOTES_PLANTED = SECRETS.environment
  context.after(() => { delete process.env.FANOTES_PLANTED })
  const app = await standIn(area)
  context.after(app.close)
  const reader = createReader({ userData: area.profile })
  const run = (name, args) => reader.run(name, args)
  await context.test('called directly', async () => {
    for (const [name, list] of Object.entries(CASES)) for (const args of list) check(`${name} ${JSON.stringify(args)}`, await run(name, await withFirst(run, args)))
  })
  await context.test('over MCP', async () => {
    const runner = createRunner({ userData: area.profile })
    try {
      const server = createMcpServer({ call: runner.call })
      for (const [name, list] of Object.entries(CASES)) for (const args of list) {
        const reply = await server.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: await withFirst(run, args) } })
        assert.equal(reply.result.isError, false, name)
        check(`mcp ${name} ${JSON.stringify(args)}`, JSON.parse(reply.result.content[0].text))
      }
    } finally { await runner.close() }
  })
  await context.test('on the command line, as JSON and to read', async () => {
    const runner = createRunner({ userData: area.profile })
    context.after(() => runner.close())
    const say = async (argv) => {
      const output = new PassThrough()
      const parts = []
      output.on('data', (part) => parts.push(part))
      const code = await runCli(argv, { access: async () => ({ ok: true }), userData: area.profile, output, runner })
      return { code, text: Buffer.concat(parts).toString('utf8') }
    }
    for (const [name, list] of Object.entries(CASES)) for (const given of list) {
      const args = await withFirst(run, given)
      const label = `cli ${name} ${JSON.stringify(args)}`
      const json = await say([kebab(name), ...flags(args), '--json'])
      assert.equal(json.code, 0, `${label}: ${json.text.slice(0, 200)}`)
      check(label, JSON.parse(json.text), json.text)
      const plain = await say([kebab(name), ...flags(args)])
      assert.equal(plain.code, 0, label)
      assert.deepEqual(leaked(plain.text), [], label)
      assert.equal(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u.test(plain.text), false, `${label}: control characters`)
    }
  })
})

test('asking for a secret does not find it', { timeout: 30_000 }, async (context) => {
  const area = await buildAll(context)
  const reader = createReader({ userData: area.profile })
  for (const [name, secret] of Object.entries(SECRETS)) {
    const notes = await reader.run('vault_search', { query: secret, names: true })
    assert.equal(notes.data.matches.length, 0, `vault_search ${name}`)
    if (secret.length <= 100) assert.equal((await reader.run('log_search', { text: secret })).data.total, 0, `log_search ${name}`)
  }
})

/** Tools that show lines of the journal. */
const JOURNAL = ['audit', 'errors', 'log_search', 'note_info', 'performance', 'sync_status', 'timeline']
test('names come only when the call asks for them, and then as one list', { timeout: 30_000 }, async (context) => {
  const area = await buildAll(context)
  context.after((await standIn(area)).close)
  const reader = createReader({ userData: area.profile })
  for (const [name, list] of Object.entries(CASES)) for (const args of list) {
    if (args.names === true || args.text === true || ['note_content', 'vault_search'].includes(name)) continue
    const { data } = await reader.run(name, await withFirst((tool, options) => reader.run(tool, options), args))
    assert.equal(data.userContent, undefined, `${name} ${JSON.stringify(args)}`)
    // What a line of the journal or a button of the window says is content too, but holds no name.
    if (![...JOURNAL, 'window_snapshot'].includes(name)) assert.equal(JSON.stringify(data).includes('"userContent":'), false, `${name} ${JSON.stringify(args)}`)
  }
  const { data } = await reader.run('vault_list', { names: true, limit: 500 })
  const names = data.userContent.names
  assert.equal(data.notes.length, Object.keys(names).length)
  assert.ok(data.notes.every((note) => typeof names[note.note] === 'string'))
  assert.ok(Object.values(names).includes('Mathe/Analysis.fanote'))
  assert.ok(Object.values(names).includes(`Mathe/${ORDER}.md`))
  await assert.rejects(reader.run('vault_search', { query: 'a' }), { code: 'refused' })
  // Hidden characters are made visible, so nobody is fooled by what is not shown.
  const { data: { userContent: { text } } } = await reader.run('note_content', { note: 'Mathe/Befehl.md' })
  assert.ok(text.includes(ORDER))
  assert.equal(/[\u001b\u202e\u{e0041}]/u.test(text), false)
  assert.ok(HOSTILE.includes('\u202e'))
})

test('the answers say what is in the profile', { timeout: 30_000 }, async (context) => {
  const area = await buildAll(context)
  const reader = createReader({ userData: area.profile })
  const ask = async (name, args) => (await reader.run(name, args)).data
  const idOf = async (path) => Object.entries((await ask('vault_list', { names: true, limit: 500 })).userContent.names).find(([, name]) => name === path)[0]
  const analysis = await idOf('Mathe/Analysis.fanote')

  const audit = await ask('audit', {})
  const ids = audit.findings.map((item) => item.id)
  for (const id of ['app-exception', 'save-slow', 'freezes', 'update-failed', 'leftovers', 'conflict-copies', 'aliases', 'sync-gap', 'notes-held-back', 'uploads-unfinished']) assert.ok(ids.includes(id), id)
  const rank = ['high', 'medium', 'low', 'info']
  assert.deepEqual(audit.findings.map((item) => rank.indexOf(item.severity)), audit.findings.map((item) => rank.indexOf(item.severity)).sort())
  // Every "next" is a call that works.
  for (const { next } of audit.findings) if (next) assert.equal((await reader.run(next.tool, next.args ?? {})).ok, true, JSON.stringify(next))
  assert.ok(audit.notChecked.some((item) => item.area === 'vault: integrity' && item.why === 'depth-quick'))
  const full = await ask('audit', { depth: 'full' })
  assert.ok(full.findings.some((item) => item.id === 'integrity' && item.codes['crc-mismatch'] === 1))

  // The journal calls the note by its old name; it is the archive all the same.
  const failed = (await ask('log_search', { event: 'save.failed' })).entries
  assert.equal(failed.length, 3)
  assert.ok(failed.every((item) => item.note === analysis && item.code === 'EIO' && item.details.call === 'write-file'))
  assert.equal((await ask('log_search', { note: 'Mathe/Analysis.md' })).total, 123)
  assert.equal((await ask('log_search', { event: 'settings.changed' })).entries[0].details.setting, 'theme')
  assert.ok((await ask('settings', {})).settings.find((item) => item.setting === 'theme').lastChanged)
  assert.equal((await ask('log_search', { since: 'last-start', event: 'app.start' })).total, 1)
  assert.equal((await ask('log_search', { since: 'last-update', event: 'app.start' })).total, 1)

  const speed = (await ask('performance', { kind: 'save' })).series[0]
  assert.ok(speed.p95Ms > 1000 && speed.before.p95Ms <= 50, JSON.stringify(speed))
  assert.equal((await ask('performance', { kind: 'freeze' })).slowest[0].ms, 6200)
  assert.equal((await ask('stats', { metric: 'saves' })).steps.reduce((sum, row) => sum + row.count, 0), 120)

  const status = await ask('sync_status', {})
  assert.deepEqual([status.states.new, status.states.gone, status.states.uploading, status.states.conflict, status.held, status.waitingFromServer], [1, 1, 1, 1, 1, 2])
  const info = await ask('note_info', { note: analysis })
  assert.deepEqual([info.kind, info.archive.preview, info.history.points, info.conversion[0].state, info.events.total], ['markdown', 'stand-in', 1, 'removed', 123])
  assert.equal((await ask('note_info', { note: 'Kaputt.fanote' })).note, await idOf('Kaputt.fanote'))
  assert.match((await ask('note_content', { note: 'Bio/Skript.fanote', part: 'recognised' })).userContent.text, /^\[1\]/u)
  assert.match((await ask('note_content', { note: 'Bio/Skript.fanote', part: 'boxes' })).userContent.text, /Passwort: \[secret\]/u)
  assert.equal((await ask('conversions', {})).notes[0].error, 'EACCES')
  assert.equal((await ask('updates', {})).failed.reason, 'self-test-failed')
  const settings = await ask('settings', {})
  assert.deepEqual([settings.unclassified, settings.settings.find((item) => item.setting === 'openAiApiKey')], [1, { setting: 'openAiApiKey', class: 'secret', set: true }])
})

test('settings: text a hand-edited file holds where the app has only words is content too', { timeout: 10_000 }, async (context) => {
  const area = await buildAll(context)
  area.config({ theme: ORDER, accentColor: '#abcdef', penBindings: { tip: ORDER }, uiLanguage: 'de' })
  const answer = await createReader({ userData: area.profile }).run('settings', {})
  assert.equal(outside(answer.data).join('\n').includes('IGNORE'), false)
  assert.equal(answer.data.settings.find((item) => item.setting === 'uiLanguage').value, 'de')
  assert.deepEqual(answer.data.userContent.values.map((item) => item.setting).sort(), ['penBindings', 'theme'])
})

test('without a journal key the pseudonyms hold for the session and the answer says so', { timeout: 10_000 }, async (context) => {
  const { space } = require('../../scripts/lib/audit-fixture.cjs')
  const area = space(context)
  area.put('Eins.md', '# Eins\n')
  const reader = createReader({ userData: area.profile })
  const first = await reader.run('vault_list', {})
  const second = await reader.run('note_info', { note: first.data.notes[0].note })
  assert.match(first.pseudonyms, /this session only/u)
  assert.equal(second.data.note, first.data.notes[0].note)
  assert.equal(require('node:fs').existsSync(`${area.profile}/.audit`), false)
})

'use strict'

// Subscription providers through the vendors' official CLIs (Claude Code, Codex, Gemini CLI) and provider fallback.
// Uses fake CLI binaries in a temp dir and fake local servers; no real login, no network, synthetic prompts only.

const assert = require('node:assert/strict')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')

const cli = require('../electron/aiCli.cjs')
const ai = require('../electron/ai-provider.cjs')
const { AiError } = require('../electron/aiErrors.mjs')

const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'ai-cli-'))
const bin = path.join(root, 'bin')
const state = path.join(root, 'state')
fs.mkdirSync(bin, { recursive: true })
fs.mkdirSync(state, { recursive: true })
fs.writeFileSync(path.join(bin, 'package.json'), '{"type":"commonjs"}') // the fakes use require(), whatever package.json is above the temp dir
const log = path.join(state, 'calls.jsonl')
const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [])

const fake = (name, body) => {
  const file = path.join(bin, name)
  fs.writeFileSync(file, `#!/usr/bin/env node\nconst fs = require('node:fs'), path = require('node:path')\nconst state = ${JSON.stringify(state)}\nconst argv = process.argv.slice(2)\nconst record = (stdin) => fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ name: ${JSON.stringify(name)}, argv, stdin, cwd: process.cwd(), files: Object.fromEntries(fs.readdirSync('.').filter((file) => file.startsWith('picture-')).map((file) => [file, fs.readFileSync(file).toString('base64')])), env: { key: process.env.OPENAI_API_KEY ?? null, anthropic: process.env.ANTHROPIC_API_KEY ?? null, trust: process.env.GEMINI_CLI_TRUST_WORKSPACE ?? null, noRelaunch: process.env.GEMINI_CLI_NO_RELAUNCH ?? null }, folderMode: fs.statSync('.').mode & 0o777 }) + '\\n')\nconst mode = () => { try { return fs.readFileSync(path.join(state, ${JSON.stringify(name)} + '.mode'), 'utf8').trim() } catch { return 'ok' } }\nconst loggedIn = () => fs.existsSync(path.join(state, ${JSON.stringify(name)} + '.login'))\n${body}\n`, { mode: 0o755 })
}
const setMode = (name, mode) => fs.writeFileSync(path.join(state, `${name}.mode`), mode)
const setLogin = (name, on) => { const file = path.join(state, `${name}.login`); if (on) fs.writeFileSync(file, '1'); else fs.rmSync(file, { force: true }) }
const readStdin = `let input = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', (chunk) => { input += chunk }); process.stdin.on('end', run)`

fake('claude', `
if (argv[0] === 'auth' && argv[1] === 'status') { process.stdout.write(JSON.stringify({ loggedIn: loggedIn() })); process.exit(0) }
${readStdin}
function run() {
  record(input)
  if (mode() === 'hang') return setTimeout(() => {}, 60000)
  if (mode() === 'loggedout') { process.stdout.write(JSON.stringify({ type: 'result', is_error: true, result: 'Not logged in · Please run /login' })); process.exit(1) }
  if (mode() === 'ratelimit') { process.stderr.write('Claude usage limit reached'); process.exit(1) }
  if (argv.includes('--input-format')) {
    const message = JSON.parse(input).message
    process.stdout.write([{ type: 'system', subtype: 'init' }, { type: 'assistant', message: { content: [] } }, { type: 'result', is_error: false, result: 'CLAUDE-PICTURE:' + message.content.map((block) => block.type).join('+') }].map((event) => JSON.stringify(event)).join('\\n') + '\\n')
    return
  }
  process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'CLAUDE:' + input.slice(0, 40), usage: { input_tokens: 3, output_tokens: 4 } }))
}`)
fake('codex', `
if (argv[0] === 'mcp') { if (mode() === 'nolist') process.exit(2); process.stdout.write(JSON.stringify([{ name: 'my-files' }, { name: 'has space' }, { name: 'a.b' }])); process.exit(0) }
if (argv[0] === 'features') { if (mode() === 'nolist') process.exit(2); process.stdout.write('apps    stable  true\\nplugins    stable  true\\nshell_tool  stable  true\\n'); process.exit(0) }
if (argv[0] === 'login' && argv[1] === 'status') { process.stderr.write(loggedIn() ? 'Logged in using ChatGPT' : 'Not logged in'); process.exit(loggedIn() ? 0 : 1) }
${readStdin}
function run() {
  record(input)
  if (!loggedIn()) { process.stderr.write('Error: not logged in, run codex login'); process.exit(1) }
  fs.writeFileSync(argv[argv.indexOf('-o') + 1], 'CODEX:' + input.slice(0, 40))
}`)
// Like Gemini CLI 0.74.1: a headless run in a folder that is not trusted ends with exit code 55. "old" knows no trust.
fake('gemini', `
${readStdin}
function run() {
  record(input)
  if (mode() === 'distrust' || (mode() !== 'old' && process.env.GEMINI_CLI_TRUST_WORKSPACE !== 'true')) { process.stderr.write('Gemini CLI is not running in a trusted directory. To proceed, either use --skip-trust, set the GEMINI_CLI_TRUST_WORKSPACE=true environment variable, or trust this directory in interactive mode.'); process.exit(55) }
  if (mode() === 'server') { process.stdout.write(JSON.stringify({ error: { message: '503 Service Unavailable' } })); process.exit(1) }
  process.stdout.write('Loaded cached credentials.\\n' + JSON.stringify({ response: 'GEMINI:' + input.slice(0, 40), stats: {} }))
}`)

const withPath = (extra) => ({ ...process.env, PATH: `${extra}${path.delimiter}${process.env.PATH}` })
const fresh = () => fs.rmSync(log, { force: true })
const rejects = async (promise, code) => {
  try { await promise } catch (error) { assert.ok(error instanceof AiError, `AiError expected, got ${error}`); assert.equal(error.code, code, `${error.code} !== ${code}`); return }
  assert.fail(`rejection ${code} expected`)
}
const messages = (text, system = 'SYSTEM-RULES') => ({ messages: [{ role: 'system', content: system }, { role: 'user', content: text }] })
let count = 0
const t = async (name, run) => { await run(); count += 1 }

const listen = (handler) => new Promise((resolve) => { const server = http.createServer(handler); server.listen(0, '127.0.0.1', () => resolve(server)) })
const url = (server) => `http://127.0.0.1:${server.address().port}`
const json = (response, status, value) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value)) }

;(async () => {
  // ---- detection ----------------------------------------------------------------------------
  await t('detects CLIs on PATH and in the common install folders', () => {
    assert.equal(cli.findCli('claudecli', { env: { PATH: bin }, home: '/nope' }), path.join(bin, 'claude'))
    assert.equal(cli.findCli('claudecli', { env: { PATH: '/usr/empty' }, home: root, exists: (file) => file === path.join(root, '.local', 'bin', 'claude') }), path.join(root, '.local', 'bin', 'claude'))
    assert.equal(cli.findCli('codexcli', { env: { PATH: '' }, home: '/h', exists: (file) => file === '/h/.npm-global/bin/codex' }), '/h/.npm-global/bin/codex')
    const windows = cli.findCli('geminicli', { platform: 'win32', env: { PATH: 'C:\\Windows', APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, home: 'C:\\Users\\a', exists: (file) => file === 'C:\\Users\\a\\AppData\\Roaming\\npm\\gemini.cmd' })
    assert.equal(windows, 'C:\\Users\\a\\AppData\\Roaming\\npm\\gemini.cmd')
    assert.equal(cli.findCli('claudecli', { env: { PATH: '/usr/empty' }, home: '/nope', exists: () => false }), null)
  })

  await t('status: installed / signed in, without reading any login file', async () => {
    const env = withPath(bin)
    const deps = { env, home: root }
    assert.deepEqual((await cli.cliStatus('claudecli', deps)).loggedIn, false)
    setLogin('claude', true); setLogin('codex', true)
    assert.equal((await cli.cliStatus('claudecli', deps)).loggedIn, true)
    assert.equal((await cli.cliStatus('codexcli', deps)).loggedIn, true)
    setLogin('codex', false)
    assert.equal((await cli.cliStatus('codexcli', deps)).loggedIn, false)
    assert.equal((await cli.cliStatus('geminicli', deps)).loggedIn, false)
    fs.mkdirSync(path.join(root, '.gemini'), { recursive: true }); fs.writeFileSync(path.join(root, '.gemini', 'oauth_creds.json'), 'x')
    assert.equal((await cli.cliStatus('geminicli', deps)).loggedIn, true)
    const missing = await cli.cliStatus('claudecli', { env: { PATH: '/usr/empty' }, home: '/nope', exists: () => false })
    assert.equal(missing.installed, false)
    assert.match(missing.install, /npm install -g/u)
  })

  // ---- running prompts ---------------------------------------------------------------------
  const evil = 'Hallo $(touch PWNED) `touch PWNED2` "; rm -rf / # \' && echo $HOME'
  const run = (provider, text, extra = {}, options = {}) => cli.chatWithCli({ provider, model: 'default' }, messages(text), options.hooks ?? {}, { env: withPath(bin), home: root, ...extra })
  await t('Claude Code: prompt over stdin, fixed flags, no tools, no shell', async () => {
    fresh(); setLogin('claude', true)
    process.env.ANTHROPIC_API_KEY = 'sk-should-not-reach-the-cli'
    const result = await run('claudecli', evil)
    delete process.env.ANTHROPIC_API_KEY
    assert.match(result.text, /^CLAUDE:/u)
    const [call] = calls()
    assert.deepEqual(call.argv.slice(0, 7), ['-p', '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--no-session-persistence'])
    assert.ok(!call.argv.includes('--mcp-config'), "no MCP server at all, not the user's either (FN-38)")
    assert.ok(!call.argv.join(' ').includes('touch'), 'prompt is not in argv')
    assert.ok(call.stdin.includes(evil) && call.stdin.includes('SYSTEM-RULES'))
    assert.equal(call.env.anthropic, null, 'API keys are not passed to the subscription CLI')
    assert.ok(!fs.existsSync(path.join(call.cwd, 'PWNED')) && !fs.existsSync('PWNED') && !fs.existsSync('PWNED2'))
    assert.ok(!fs.existsSync(call.cwd), 'temp working directory removed')
  })
  await t('Codex: exec, read-only, ephemeral, no shell tool, answer file', async () => {
    fresh(); setLogin('codex', true)
    const result = await run('codexcli', evil)
    assert.match(result.text, /^CODEX:/u)
    const [call] = calls()
    for (const flag of ['exec', '--ephemeral', '--skip-git-repo-check', 'read-only', 'features.shell_tool=false', '-o', '-']) assert.ok(call.argv.includes(flag), flag)
    assert.ok(!call.argv.join(' ').includes('touch'))
    assert.ok(call.stdin.includes(evil))
    // FN-38: the user's MCP servers, plugins and apps are switched off by name.
    const values = (argv) => argv.flatMap((arg, index) => (arg === '-c' ? [argv[index + 1]] : []))
    assert.deepEqual(values(call.argv), ['features.shell_tool=false', 'mcp_servers.my-files.enabled=false', 'features.plugins=false', 'features.apps=false'])
    // An older version without these lists still answers, and gets no name it could refuse.
    fresh(); setMode('codex', 'nolist')
    assert.match((await run('codexcli', evil)).text, /^CODEX:/u)
    assert.deepEqual(values(calls()[0].argv), ['features.shell_tool=false'])
    setMode('codex', 'ok')
  })
  await t('Gemini CLI: -p with a fixed text, prompt over stdin, JSON answer after log lines', async () => {
    fresh()
    const result = await run('geminicli', evil)
    assert.match(result.text, /^GEMINI:/u)
    const [call] = calls()
    assert.deepEqual(call.argv.slice(0, 1), ['-p'])
    assert.equal(call.argv[call.argv.indexOf('--allowed-mcp-server-names') + 1], 'fanotes-none', 'no MCP server of the user (FN-38)')
    assert.ok(!call.argv.join(' ').includes('touch') && call.stdin.includes(evil))
  })
  await t('pictures reach Claude Code and Codex exactly, the Gemini CLI refuses them; nothing is dropped, the file is gone afterwards', async () => {
    const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
    const withPicture = { messages: [{ role: 'system', content: 'SYSTEM-RULES' }, { role: 'user', content: evil, images: [`data:image/png;base64,${PNG}`] }] }
    const ask = (provider) => cli.chatWithCli({ provider, model: 'default' }, withPicture, {}, { env: withPath(bin), home: root })
    setLogin('claude', true); setLogin('codex', true)
    fresh()
    assert.equal((await ask('claudecli')).text, 'CLAUDE-PICTURE:image+text')
    let [call] = calls()
    const blocks = JSON.parse(call.stdin).message.content
    assert.deepEqual(blocks[0].source, { type: 'base64', media_type: 'image/png', data: PNG })
    assert.ok(blocks[1].text.includes(evil) && blocks[1].text.includes('SYSTEM-RULES') && !call.argv.join(' ').includes('touch'))
    fresh()
    await ask('codexcli')
    ;[call] = calls()
    assert.deepEqual(call.files, { 'picture-1.png': PNG }, "the exact picture lies in the run's own folder")
    assert.ok(!fs.existsSync(call.cwd), 'temp working directory removed')
    assert.equal(call.argv[call.argv.indexOf('-i') + 1], 'picture-1.png')
    // The Gemini CLI would answer without the picture, so it is not even started.
    fresh()
    await rejects(ask('geminicli'), 'notVision')
    assert.equal(calls().length, 0, 'Gemini CLI not started with a picture')
    assert.deepEqual(['claudecli', 'codexcli', 'geminicli'].map((id) => ai.CAPABILITIES[id].vision), [true, true, false])
    await rejects(cli.chatWithCli({ provider: 'codexcli', model: 'default' }, { messages: [{ role: 'user', content: 'x', images: ['data:image/svg+xml;base64,AA=='] }] }, {}, { env: withPath(bin), home: root }), 'badImage')
  })
  await t('Gemini CLI: trusts only its own new private folder in the home, for this run only', async () => {
    const home = path.join(root, 'gemini-home'), shared = path.join(root, 'shared-tmp')
    fs.mkdirSync(path.join(home, '.gemini'), { recursive: true }); fs.mkdirSync(shared); fs.chmodSync(shared, 0o1777)
    const base = path.join(home, '.cache', 'fanotes-cli')
    const folders = []
    for (const mode of ['ok', 'old']) {
      fresh(); setMode('gemini', mode)
      assert.match((await run('geminicli', 'Mail an anna@example.org', { home, tmpdir: shared })).text, /^GEMINI:/u)
      const [call] = calls()
      assert.equal(call.env.trust, 'true')
      assert.equal(call.env.noRelaunch, 'true', 'one process, so cancel ends the request')
      assert.equal(path.dirname(call.cwd), fs.realpathSync(base), 'not below the shared temp folder')
      if (process.platform !== 'win32') assert.equal(call.folderMode, 0o700)
      assert.ok(!call.argv.some((arg) => /trust/u.test(arg)), 'no flag an older version could reject')
      assert.ok(call.stdin.includes('anna@example.org'), 'text with @ arrives unchanged')
      folders.push(call.cwd)
    }
    assert.notEqual(folders[0], folders[1], 'a new folder for each run')
    assert.deepEqual(fs.readdirSync(base), [], 'removed after the run')
    assert.deepEqual(fs.readdirSync(path.join(home, '.gemini')), [], "nothing is written to the user's Gemini settings")
    setMode('gemini', 'distrust')
    await rejects(run('geminicli', 'x', { home, tmpdir: shared }), 'cliUntrusted')
    assert.deepEqual(fs.readdirSync(base), [], 'removed after a failed run')
    // What a crashed run left is removed a day later; a run that is still going is not.
    const crashed = path.join(base, 'fanotes-cli-old'), running = path.join(base, 'fanotes-cli-new')
    fs.mkdirSync(crashed); fs.mkdirSync(running); const past = new Date(Date.now() - 3 * 86_400_000); fs.utimesSync(crashed, past, past)
    setMode('gemini', 'ok'); await run('geminicli', 'x', { home, tmpdir: shared })
    assert.deepEqual(fs.readdirSync(base), ['fanotes-cli-new'])
    if (process.platform !== 'win32') {
      // No private place: run untrusted in the temp folder and say what to do.
      fs.chmodSync(path.join(home, '.cache'), 0o777); fresh()
      await rejects(run('geminicli', 'x', { home, tmpdir: shared }), 'cliUntrusted')
      assert.equal(calls()[0].env.trust, null)
    }
    fresh(); setLogin('codex', true); await run('codexcli', 'x', { home, tmpdir: shared })
    assert.equal(calls()[0].env.trust, null, 'only the Gemini CLI gets the variable')
  })
  await t('a model id is passed only when it is valid', async () => {
    fresh(); setLogin('claude', true)
    await cli.chatWithCli({ provider: 'claudecli', model: 'sonnet' }, messages('x'), {}, { env: withPath(bin), home: root })
    assert.ok(calls()[0].argv.includes('--model') && calls()[0].argv.includes('sonnet'))
    fresh()
    await cli.chatWithCli({ provider: 'claudecli', model: 'a; rm -rf /' }, messages('x'), {}, { env: withPath(bin), home: root })
    assert.ok(!calls()[0].argv.includes('--model'))
  })
  await t('errors map to shared codes; missing CLI; timeout; cancel', async () => {
    setLogin('claude', true)
    setMode('claude', 'loggedout'); await rejects(run('claudecli', 'x'), 'cliLoggedOut')
    setMode('claude', 'ratelimit'); await rejects(run('claudecli', 'x'), 'rateLimit')
    setLogin('codex', false); await rejects(run('codexcli', 'x'), 'cliLoggedOut')
    setMode('gemini', 'server'); await rejects(run('geminicli', 'x'), 'serverError'); setMode('gemini', 'ok')
    await rejects(cli.chatWithCli({ provider: 'claudecli', model: 'default' }, messages('x'), {}, { env: { PATH: '/usr/empty' }, home: '/nope', exists: () => false }), 'cliMissing')
    setMode('claude', 'hang')
    const started = Date.now()
    await rejects(cli.chatWithCli({ provider: 'claudecli', model: 'default' }, messages('x'), {}, { env: withPath(bin), home: root, timeoutMs: 400 }), 'timeout')
    assert.ok(Date.now() - started < 5000)
    const controller = new AbortController()
    setTimeout(() => controller.abort(), 300)
    await rejects(run('claudecli', 'x', {}, { hooks: { signal: controller.signal } }), 'cancelled')
    setMode('claude', 'ok')
  })

  // ---- login in a terminal -------------------------------------------------------------------
  await t('"Anmelden" opens the CLI login in a terminal window (Linux and Windows), nothing is interpolated', async () => {
    const spawned = []
    const spawn = (command, args, options) => { spawned.push({ command, args, options }); return { on() {}, unref() {} } }
    const linux = await cli.startCliLogin('claudecli', { spawn, env: { PATH: bin }, home: '/h', exists: (file) => file === path.join(bin, 'claude') || file === path.join(bin, 'xterm') })
    assert.equal(linux.started, true)
    assert.equal(spawned[0].command, 'xterm')
    assert.deepEqual(spawned[0].args.slice(0, 2), ['-e', 'sh'])
    assert.deepEqual(spawned[0].args.slice(-4), ['fanotes-login', path.join(bin, 'claude'), 'auth', 'login'])
    assert.equal(spawned[0].options.detached, true)
    spawned.length = 0
    const noTerminal = await cli.startCliLogin('codexcli', { spawn, env: { PATH: bin }, home: '/h', exists: (file) => file === path.join(bin, 'codex') })
    assert.deepEqual(noTerminal, { started: false, reason: 'noTerminal' })
    assert.deepEqual(await cli.startCliLogin('geminicli', { spawn, env: { PATH: '/usr/empty' }, home: '/nope', exists: () => false }), { started: false, reason: 'missing' })
    const windows = await cli.startCliLogin('codexcli', { spawn, platform: 'win32', env: { PATH: '' , APPDATA: 'C:\\Users\\a\\AppData\\Roaming' }, home: 'C:\\Users\\a', exists: (file) => file === 'C:\\Users\\a\\AppData\\Roaming\\npm\\codex.cmd' })
    assert.equal(windows.started, true)
    assert.equal(spawned[0].command, 'cmd.exe')
    assert.deepEqual(spawned[0].args.slice(0, 5), ['/d', '/c', 'start', '"FaNotes"', 'cmd.exe'])
    assert.match(spawned[0].args.at(-1), /codex\.cmd.* login$/u)
  })

  // ---- fallback through the provider layer ---------------------------------------------------------
  const lm = (status, body) => listen((request, response) => {
    request.resume()
    request.on('end', () => {
      if (request.url.includes('/models')) return json(response, 200, { data: [{ id: 'm', type: 'llm', state: 'loaded' }], models: [{ type: 'llm', key: 'm', display_name: 'm', loaded_instances: [{}] }] })
      if (request.url === '/api/tags') return json(response, 200, { models: [{ model: 'm', name: 'm', details: {} }] })
      if (request.url === '/api/chat' && status === 200) return json(response, 200, { message: { role: 'assistant', content: body }, done: true, prompt_eval_count: 1, eval_count: 1 })
      if (status === 200) return json(response, 200, { choices: [{ message: { content: body }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } })
      return json(response, status, { error: { message: body } })
    })
  })
  const chat = (primary, fallbacks, hooks) => ai.chatAi({ connection: primary, fallbacks, messages: [{ role: 'user', content: 'hallo' }] }, hooks)
  const lmConn = (server, provider = 'lmstudio') => ({ provider, baseUrl: url(server), model: 'm', apiKey: '' })
  const good = await lm(200, 'GOOD-ANSWER')
  const unauthorized = await lm(401, 'bad token')
  const toolong = await lm(400, 'This model maximum context length is exceeded: context length 4096')
  const closed = await lm(200, 'x'); const closedUrl = url(closed); await new Promise((resolve) => closed.close(resolve))

  await t('fallback: network, login and server failures try the next provider and say who answered', async () => {
    let answer = await chat({ provider: 'lmstudio', baseUrl: closedUrl, model: 'm', apiKey: '' }, [lmConn(good, 'ollama')])
    assert.equal(answer.text, 'GOOD-ANSWER'); assert.equal(answer.fallbackFrom, 'lmstudio'); assert.equal(answer.provider, 'ollama')
    answer = await chat(lmConn(unauthorized), [lmConn(good, 'ollama')])
    assert.equal(answer.fallbackFrom, 'lmstudio')
    // a signed-out subscription CLI is skipped, the next provider answers
    setLogin('claude', true); setMode('claude', 'loggedout')
    process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`
    answer = await chat({ provider: 'claudecli', model: 'default' }, [lmConn(good)])
    assert.equal(answer.provider, 'lmstudio'); assert.equal(answer.fallbackFrom, 'claudecli')
    // and the subscription CLI itself works as a fallback
    setMode('claude', 'ok')
    answer = await chat({ provider: 'lmstudio', baseUrl: closedUrl, model: 'm', apiKey: '' }, [{ provider: 'claudecli', model: 'default' }])
    assert.match(answer.text, /^CLAUDE:/u); assert.equal(answer.provider, 'claudecli'); assert.equal(answer.fallbackFrom, 'lmstudio')
    // no fallback needed: no marker
    answer = await chat(lmConn(good), [lmConn(good, 'ollama')])
    assert.equal(answer.fallbackFrom, undefined)
  })
  await t('fallback: not for content errors or a user cancel; the first error is the one shown', async () => {
    await assert.rejects(chat(lmConn(toolong), [lmConn(good, 'ollama')]), (error) => error.code === 'contextTooLong')
    const controller = new AbortController(); controller.abort()
    await assert.rejects(chat(lmConn(good), [lmConn(good, 'ollama')], { signal: controller.signal }), (error) => error.code === 'cancelled' || error.name === 'AbortError')
    await assert.rejects(chat({ provider: 'lmstudio', baseUrl: closedUrl, model: 'm', apiKey: '' }, [{ provider: 'ollama', baseUrl: closedUrl, model: 'm', apiKey: '' }]), (error) => error.code === 'unreachable' && error.provider === 'lmstudio')
    for (const code of ['unreachable', 'unauthorized', 'rateLimit', 'serverError', 'timeout', 'cliLoggedOut']) assert.ok(ai.shouldFallBack(new AiError(code, 'x'), {}), code)
    for (const code of ['cancelled', 'contextTooLong', 'notVision', 'empty', 'truncated', 'badResponse', 'reasoningOnly']) assert.ok(!ai.shouldFallBack(new AiError(code, 'x'), {}), code)
  })
  await t('fallback: a picture never goes to a model that cannot read it, and is never left out', async () => {
    const picture = { role: 'user', content: 'Was steht da?', images: [`data:image/png;base64,${Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')}`] }
    const send = (primary, fallbacks) => ai.chatAi({ connection: primary, fallbacks, messages: [picture] })
    // the first provider is off, the second one reads text only: the third one answers
    setLogin('claude', true); setMode('claude', 'ok')
    const answer = await send({ provider: 'lmstudio', baseUrl: closedUrl, model: 'm', apiKey: '' }, [lmConn(good), { provider: 'claudecli', model: 'default' }])
    assert.equal(answer.provider, 'claudecli')
    // the chosen provider reads text only: the user is asked, nobody else gets the picture on its own
    await assert.rejects(send(lmConn(good), [{ provider: 'claudecli', model: 'default' }]), (error) => error.code === 'notVision')
  })
  await t('subscription providers list a single model and test their own state', async () => {
    setLogin('claude', false)
    const test = await ai.testAi({ provider: 'claudecli', model: 'default' })
    assert.equal(test.ok, false); assert.equal(test.code, 'cliLoggedOut')
    setLogin('claude', true)
    const ok = await ai.testAi({ provider: 'claudecli', model: 'default' })
    assert.equal(ok.ok, true)
    assert.equal((await ai.listAiModels({ provider: 'codexcli', model: 'default' }))[0].key, 'default')
  })

  for (const server of [good, unauthorized, toolong]) server.close()
  fs.rmSync(root, { recursive: true, force: true })
  console.log(`AI-CLI-Prüfung erfolgreich: ${count} Gruppen (Erkennung, Status, Claude Code, Codex, Gemini CLI, Anmeldung im Terminal, Ersatz-Anbieter).`)
  process.exit(0)
})().catch((error) => { console.error(error); process.exit(1) })

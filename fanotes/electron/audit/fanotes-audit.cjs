'use strict'

// The door for an agent: a command line and an MCP server over stdin and stdout. It opens no port and listens nowhere; a
// few tools ask the running app (live-client.cjs).
//
//   fanotes-audit <tool> [--option value]… [--json]     fanotes-audit mcp     fanotes-audit status | off | help [tool]
//   fanotes-audit tablet status | bundle --out <file> | off [--serial <device>]     (tablet.cjs)
//
// Whether it may answer is not decided here: the owner switches the access on in the app (access-host.cjs), and
// permission.cjs says before every call whether that still holds. This program can end the access, never begin it. Every
// call is written into the access log before its answer goes out (access-log.cjs).

const os = require('node:os')
const { SUPPORTED_VERSIONS, rpcError } = require('../local-mcp.cjs')
const { defaultUserDataDir, runStdio } = require('../local-mcp-transport.cjs')
const { createAccessLog, nameOf } = require('./access-log.cjs')
const { NOTICE, failure, reasonOf, schemaOf } = require('./core.cjs')
const { endKept, writeKept } = require('./kept.cjs')
const { createPermission, ownVersion } = require('./permission.cjs')
const { createLanes, fileOf, loggedByApp } = require('./runner.cjs')
const { endSession, readSession } = require('./session.cjs')
const { TOOLS, toolOf } = require('./tools.cjs')

const CLI_BUDGET_MS = 10 * 60_000
const MCP_BUDGET_MS = 25_000
/** For calls that wait for the app: for its server, or for a recording of a minute. */
const LIVE_BUDGET_MS = 90_000
const MAX_BATCH = 10
/** How often the permission is asked for while a call waits or runs. */
const WATCH_MS = 500
/** Time for calls that still run when the agent is gone. */
const LAST_MS = 2000

const INSTRUCTIONS = [
  'Read-only audit of the FaNotes app on this computer: its journal, figures, settings, sync record, conversions, updates and vault.',
  'Start with "audit", then follow the "next" of a finding. Notes appear as pseudonyms (n-…); names: true adds the names.',
  NOTICE,
].join(' ')

/**
 * No answer without a permission: asked for before the call, while it waits or runs, and once more before the answer goes
 * out. Taken away, the call ends and what it found is dropped. And no answer without a line in the log: `log` throws when
 * it cannot write one.
 *
 * `files(file)` writes the file a tool wants to leave (kept.cjs). Only here: the permission was asked for a moment before,
 * and the file counts only once the call is written down.
 */
const gated = (access, runner, { watchMs = WATCH_MS, log, via, files }) => async (name, args, signal, client) => {
  let session
  const no = async () => { try { const state = await access(); if (state?.ok === true) { session = state.session; return null } return reasonOf(state?.code) } catch { return 'audit-off' } }
  const before = await no()
  if (before) return failure(before)
  const began = performance.now()
  // The one the call began with: another one switched on meanwhile did not allow it.
  const allowed = session
  /** `told`: what the app or the runner gave, when this says something else about it. */
  const noted = (answer, told = answer) => {
    // The app writes its own answers down before it gives them: one call is one line. It can say more than was handed on.
    if (loggedByApp(told)) return answer
    try { log?.({ session: allowed, tool: toolOf(name), args, answer, ms: performance.now() - began, via, client }); return answer } catch { return failure('no-log') }
  }
  const revoked = new AbortController()
  const watch = setInterval(async () => { const code = await no(); if (code) revoked.abort(code) }, watchMs)
  try {
    const answer = await runner.call(name, args, { signal: signal ? AbortSignal.any([revoked.signal, signal]) : revoked.signal, via, who: nameOf(client) })
    const after = await no() ?? (session?.id === allowed?.id ? null : 'audit-off')
    const file = after ? undefined : fileOf(answer)
    if (!file) return noted(after ? failure(after) : answer, answer)
    let left
    try { left = files(file) } catch (error) { return noted(error?.code === 'too-large' ? failure('too-large') : failure('failed', 'The file could not be written.', 'Tell the owner: the disk may be full.'), answer) }
    // Ended while it was written: whoever ended it cleared the folder, maybe before this file had its name.
    const ended = async () => await no() ?? (session?.id === allowed?.id ? null : 'audit-off')
    const late = await ended()
    const full = { ...answer, data: { file: left.id, ...answer.data } }
    const said = noted(late ? failure(late) : full, answer)
    if (!said.ok) { left.drop(); return said }
    // The line is there already, and it says more than happened: one call is one line.
    try { left.keep() } catch { return failure('failed', 'The file could not be written.') }
    const over = await ended()
    if (!over) return said
    left.drop()
    return failure(over)
  } finally { clearInterval(watch) }
}

// ---------------------------------------------------------------- MCP

/** `end()` ends every call that waits or runs. */
function createMcpServer({ call, version = '1.0.0' }) {
  const calls = new Map()
  /** What the agent calls itself. */
  let client
  const result = (id, value) => ({ jsonrpc: '2.0', id, result: value })
  const one = async (message) => {
    if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0') return rpcError(null, -32600, 'Invalid request.')
    const { id, method } = message
    if (method === 'notifications/cancelled') { calls.get(message.params?.requestId)?.abort('cancelled'); return null }
    if (typeof method !== 'string' || id === undefined || id === null) return null
    if (typeof id !== 'string' && typeof id !== 'number') return rpcError(null, -32600, 'Invalid request id.')
    const params = message.params && typeof message.params === 'object' && !Array.isArray(message.params) ? message.params : {}
    if (method === 'initialize') client = params.clientInfo
    if (method === 'initialize') return result(id, { protocolVersion: SUPPORTED_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : SUPPORTED_VERSIONS[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'fanotes-audit', title: 'FaNotes audit', version }, instructions: INSTRUCTIONS })
    if (method === 'ping') return result(id, {})
    if (method === 'tools/list') return result(id, { tools: TOOLS.map((tool) => ({ name: tool.name, description: tool.about, inputSchema: schemaOf(tool), annotations: { readOnlyHint: tool.changes !== true, destructiveHint: false, idempotentHint: true, openWorldHint: false } })) })
    if (method === 'tools/call') {
      if (!toolOf(params.name)) return rpcError(id, -32602, 'Unknown tool.')
      if (calls.has(id)) return rpcError(id, -32600, 'This request id is in use.')
      const control = new AbortController()
      calls.set(id, control)
      let answer
      try { answer = await call(params.name, params.arguments, control.signal, client) } catch { return rpcError(id, -32603, 'Internal error.') } finally { calls.delete(id) }
      // Who cancelled a request expects no answer to it.
      if (control.signal.reason === 'cancelled') return null
      return result(id, { content: [{ type: 'text', text: JSON.stringify(answer) }], isError: !answer.ok })
    }
    return rpcError(id, -32601, 'Method not found.')
  }
  return {
    end: () => { for (const control of [...calls.values()]) control.abort('stopped') },
    handle: async (payload) => {
      if (!Array.isArray(payload)) return one(payload)
      if (!payload.length || payload.length > MAX_BATCH) return rpcError(null, -32600, `Invalid batch (1 to ${MAX_BATCH} messages).`)
      const replies = (await Promise.all(payload.map(one))).filter(Boolean)
      return replies.length ? replies : null
    },
  }
}

// ---------------------------------------------------------------- command line

const kebab = (name) => name.replace(/_/gu, '-').replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`)
/** `--since 2h --names --checks links,names` -> the arguments of a tool; `{ error }` for what it does not know. */
function parseOptions(tool, argv) {
  const args = {}
  const rules = new Map(Object.entries(tool.params).map(([name, rule]) => [`--${kebab(name)}`, [name, rule]]))
  let json = false
  for (let index = 0; index < argv.length; index += 1) {
    const [flag, inline] = argv[index].startsWith('--') && argv[index].includes('=') ? [argv[index].slice(0, argv[index].indexOf('=')), argv[index].slice(argv[index].indexOf('=') + 1)] : [argv[index], undefined]
    if (flag === '--json') { json = true; continue }
    const [name, rule] = rules.get(flag) ?? []
    if (!name) return { error: `${kebab(tool.name)} has no such option. See: help ${kebab(tool.name)}` }
    if (rule.type === 'boolean') { args[name] = inline === undefined ? true : inline === 'true'; continue }
    const value = inline ?? argv[(index += 1)]
    if (value === undefined) return { error: `${flag} needs a value.` }
    args[name] = rule.type === 'integer' ? Number(value) : rule.type === 'list' ? value.split(',').filter(Boolean) : value
  }
  return { args, json }
}

const helpText = (name) => {
  const tool = name && toolOf(name.replace(/-/gu, '_'))
  if (!tool) return ['fanotes-audit <tool> [options] [--json]', '', ...TOOLS.map((item) => `  ${kebab(item.name).padEnd(18)}${item.about.length > 100 ? `${item.about.slice(0, 99)}…` : item.about}`), '', '  mcp               The same tools for an agent, over stdin and stdout.', '  status            Whether the access is on, and until when.', '  off               Ends the access. Only the owner can switch it on, in the app.', '  tablet status     The same for a tablet connected by adb. Also: tablet off, tablet bundle --out <file>. [--serial <device>]', '  help <tool>       Its options.'].join('\n')
  return [`fanotes-audit ${kebab(tool.name)}`, tool.about, '', ...Object.entries(tool.params).map(([option, rule]) => `  --${kebab(option)}${rule.type === 'boolean' ? '' : ` <${rule.type === 'enum' ? rule.values.join('|') : rule.type === 'list' ? 'a,b,…' : rule.type === 'integer' ? `${rule.min}-${rule.max}` : 'text'}>`}  ${rule.about}${rule.default !== undefined ? ` Default: ${rule.default}.` : ''}`), '  --json  The answer as JSON.'].join('\n')
}

/** An answer to read. Text is quoted, so nothing in it can look like a line of its own or steer the terminal. */
const readable = (value, depth = 0) => {
  const pad = '  '.repeat(depth)
  if (value === null || typeof value !== 'object') return typeof value === 'string' && !/^[\w.:+/ -]{1,200}$/u.test(value) ? JSON.stringify(value) : String(value)
  const entries = Array.isArray(value) ? value.map((item) => ['-', item]) : Object.entries(value).map(([name, item]) => [`${/^[\w.-]+$/u.test(name) ? name : JSON.stringify(name)}:`, item])
  if (!entries.length) return Array.isArray(value) ? 'none' : '{}'
  return entries.map(([name, item]) => {
    if (item === null || typeof item !== 'object') return `${pad}${name} ${readable(item)}`
    const flat = JSON.stringify(item)
    return flat.length <= 140 ? `${pad}${name} ${flat}` : `${pad}${name}\n${readable(item, depth + 1)}`
  }).join('\n')
}

/** The MCP server until the agent closes its side; then calls that still run get a moment, and the process can end. */
async function serve({ call, input, output, lastMs }) {
  const server = createMcpServer({ call, version: ownVersion() || undefined })
  let timer = null
  let leave
  const gone = new Promise((resolve) => { leave = resolve })
  const end = () => { server.end(); setTimeout(leave, 200) }
  const last = () => { timer ??= setTimeout(end, lastMs) }
  input.once('end', last)
  input.once('close', last)
  input.once('error', last)
  // Nobody reads the answers any more.
  output.once('error', end)
  await Promise.race([runStdio({ server, input, output }), gone])
  clearTimeout(timer)
  input.destroy?.()
}

/** One entry per line, as they come. */
async function follow({ call, args, json, output, print }) {
  let after = args.after
  let gone = false
  output.on?.('error', () => { gone = true })
  output.on?.('close', () => { gone = true })
  for (;;) {
    const answer = await call('log_follow', { ...args, ...(after ? { after } : {}) })
    if (!answer.ok) { await print(JSON.stringify(answer)); return 1 }
    const { entries, userContent } = answer.data
    if (json) { if (entries.length) await print(JSON.stringify(answer)) } else for (const entry of entries) await print(JSON.stringify(entry))
    if (!json && userContent?.names) await print(JSON.stringify({ userContent }))
    if (gone) return 0
    if (answer.data.journal === false) { await print(JSON.stringify(failure('failed', 'The journal is switched off, so nothing new comes.'))); return 1 }
    after = answer.next ?? after
  }
}

/** The end can always be asked for. */
const switchOff = (userData) => {
  const found = readSession(userData)
  if (!found?.session.on) return
  endSession(userData, found.session, 'off', Date.now())
  try { createAccessLog({ userData }).ended(found.session, 'off') } catch { /* the access is off all the same */ }
  endKept(userData)
}

/**
 * Resolves to the exit code: 0 an answer, 1 an error, 2 a wrong command line. `access` and `log` are for tests, and
 * nothing outside this process can set them. `runner`: one to use again, which stays open.
 */
async function runCli(argv, { userData = defaultUserDataDir(), files = (file) => writeKept(userData, file), access = createPermission({ userData }), log = createAccessLog({ userData }).call, input = process.stdin, output = process.stdout, budgetMs, runner: given, watchMs = WATCH_MS, lastMs = LAST_MS, adb } = {}) {
  const [command = 'help', ...rest] = argv
  // Whoever reads may be gone (`fanotes-audit help | head -1`): no reason to fail.
  output.on?.('error', () => {})
  const print = (text) => new Promise((resolve) => { output.write(`${text}\n`, () => resolve()) })
  if (['help', '--help', '-h'].includes(command)) { await print(helpText(rest[0])); return 0 }
  if (command === 'status') {
    const state = await Promise.resolve().then(access).catch(() => null)
    await print(JSON.stringify(state?.ok === true ? { ok: true, on: true, ...(state.session ? { from: new Date(state.session.from).toISOString(), until: new Date(state.session.until).toISOString() } : {}) } : { ok: true, on: false, code: reasonOf(state?.code) }))
    return 0
  }
  if (command === 'off') {
    try { switchOff(userData) } catch { await print(JSON.stringify(failure('failed', 'The access could not be ended here. Stop it in FaNotes.'))); return 1 }
    await print(JSON.stringify({ ok: true, on: false }))
    return 0
  }
  if (command === 'tablet') {
    const { runTablet } = require('./tablet.cjs')
    const answer = await runTablet(rest, { run: adb })
    await print(JSON.stringify(answer))
    return answer.ok ? 0 : answer.error.code === 'bad-request' ? 2 : 1
  }
  if (command === 'on') { await print(JSON.stringify(failure('refused', 'This program cannot switch the access on.', failure('audit-off').error.do))); return 1 }
  const runner = given ?? createLanes({ userData, laneOf: (name) => toolOf(name)?.lane ?? 'files', budgetMs: budgetMs ?? (command === 'mcp' ? MCP_BUDGET_MS : CLI_BUDGET_MS), budgets: { live: LIVE_BUDGET_MS, follow: LIVE_BUDGET_MS } })
  const call = gated(access, runner, { watchMs, log, via: command === 'mcp' ? 'mcp' : 'cli', files })
  try {
    if (command === 'mcp') { await serve({ call, input, output, lastMs }); return 0 }
    const tool = toolOf(command.replace(/-/gu, '_'))
    if (!tool) { await print(JSON.stringify(failure('not-found', 'No such command.', 'fanotes-audit help'))); return 2 }
    const { args, json, error } = parseOptions(tool, rest)
    if (error) { await print(JSON.stringify(failure('bad-request', error))); return 2 }
    // Goes on until the access ends, the app is closed or nobody reads any more; one call that says how long it waits is one call.
    if (tool.name === 'log_follow' && args.wait === undefined) return await follow({ call, args, json, output, print })
    const answer = await call(tool.name, args)
    await print(json || !answer.ok ? JSON.stringify(answer) : readable(answer))
    return answer.ok ? 0 : 1
  } finally { if (!given) await runner.close() }
}

module.exports = { createMcpServer, helpText, runCli }

if (require.main === module) {
  // The app and its pen come first.
  try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL) } catch { /* as it is */ }
  // On Windows a connection to an app that hangs is given up only after half a minute, although nobody waits for it any
  // more (live-client.cjs), and `exit()` would wait for it as well. Its answer is an error, and so is the code of `kill`.
  const end = (code) => { process.exitCode = code; process.stdout.write('', () => { setTimeout(() => (process.platform === 'win32' && code ? process.kill(process.pid, 'SIGKILL') : process.exit()), 500).unref() }) }
  runCli(process.argv.slice(2)).then(end, () => end(1))
}

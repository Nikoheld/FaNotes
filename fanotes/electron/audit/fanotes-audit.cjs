'use strict'

// The door for an agent: a command line and an MCP server over stdin and stdout. It opens no port and no socket.
//
//   fanotes-audit <tool> [--option value]… [--json]     fanotes-audit mcp     fanotes-audit help [tool]
//
// Whether it may answer is not decided here: `access()` says so before every call. Until the app has a way to switch the
// access on (and to show and end it), the only one there is always says no; only tests pass another one in.

const os = require('node:os')
const { SUPPORTED_VERSIONS, rpcError } = require('../local-mcp.cjs')
const { defaultUserDataDir, runStdio } = require('../local-mcp-transport.cjs')
const { NOTICE, failure, schemaOf } = require('./core.cjs')
const { createRunner } = require('./runner.cjs')
const { TOOLS, toolOf } = require('./tools.cjs')

const CLI_BUDGET_MS = 10 * 60_000
const MCP_BUDGET_MS = 25_000
const MAX_BATCH = 10

/** `{ ok: true }`, or `{ code }` with one of the codes of core.cjs. */
const locked = async () => ({ code: 'audit-off' })

const INSTRUCTIONS = [
  'Read-only audit of the FaNotes app on this computer: its journal, figures, settings, sync record, conversions, updates and vault.',
  'Start with "audit", then follow the "next" of a finding. Notes appear as pseudonyms (n-…); names: true adds the names.',
  NOTICE,
].join(' ')

const gated = (access, runner) => async (name, args) => {
  let state = null
  try { state = await access() } catch { /* not allowed */ }
  if (state?.ok !== true) return failure(state?.code ?? 'audit-off')
  return runner.call(name, args)
}

// ---------------------------------------------------------------- MCP

function createMcpServer({ call, version = '1.0.0' }) {
  const result = (id, value) => ({ jsonrpc: '2.0', id, result: value })
  const one = async (message) => {
    if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0') return rpcError(null, -32600, 'Invalid request.')
    const { id, method } = message
    if (typeof method !== 'string' || id === undefined || id === null) return null
    if (typeof id !== 'string' && typeof id !== 'number') return rpcError(null, -32600, 'Invalid request id.')
    const params = message.params && typeof message.params === 'object' && !Array.isArray(message.params) ? message.params : {}
    if (method === 'initialize') return result(id, { protocolVersion: SUPPORTED_VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : SUPPORTED_VERSIONS[0], capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'fanotes-audit', title: 'FaNotes audit', version }, instructions: INSTRUCTIONS })
    if (method === 'ping') return result(id, {})
    if (method === 'tools/list') return result(id, { tools: TOOLS.map((tool) => ({ name: tool.name, description: tool.about, inputSchema: schemaOf(tool), annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } })) })
    if (method === 'tools/call') {
      if (!toolOf(params.name)) return rpcError(id, -32602, 'Unknown tool.')
      const answer = await call(params.name, params.arguments)
      return result(id, { content: [{ type: 'text', text: JSON.stringify(answer) }], isError: !answer.ok })
    }
    return rpcError(id, -32601, 'Method not found.')
  }
  return {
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
  if (!tool) return ['fanotes-audit <tool> [options] [--json]', '', ...TOOLS.map((item) => `  ${kebab(item.name).padEnd(18)}${item.about.length > 100 ? `${item.about.slice(0, 99)}…` : item.about}`), '', '  mcp               The same tools for an agent, over stdin and stdout.', '  status            Whether the access is on.', '  help <tool>       Its options.'].join('\n')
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

/**
 * Resolves to the exit code: 0 an answer, 1 an error, 2 a wrong command line. `options.access` is the only way in, and
 * nothing outside this process can set it. `runner`: one to use again, which stays open.
 */
async function runCli(argv, { access = locked, userData = defaultUserDataDir(), input = process.stdin, output = process.stdout, budgetMs, runner: given } = {}) {
  const [command = 'help', ...rest] = argv
  const print = (text) => new Promise((resolve) => { output.write(`${text}\n`, () => resolve()) })
  if (['help', '--help', '-h'].includes(command)) { await print(helpText(rest[0])); return 0 }
  if (command === 'status') {
    const state = await Promise.resolve().then(access).catch(() => null)
    await print(JSON.stringify(state?.ok === true ? { ok: true, on: true } : { ok: true, on: false, code: state?.code ?? 'audit-off' }))
    return 0
  }
  const runner = given ?? createRunner({ userData, budgetMs: budgetMs ?? (command === 'mcp' ? MCP_BUDGET_MS : CLI_BUDGET_MS) })
  const call = gated(access, runner)
  try {
    if (command === 'mcp') { await runStdio({ server: createMcpServer({ call }), input, output }); return 0 }
    const tool = toolOf(command.replace(/-/gu, '_'))
    if (!tool) { await print(JSON.stringify(failure('not-found', 'No such command.', 'fanotes-audit help'))); return 2 }
    const { args, json, error } = parseOptions(tool, rest)
    if (error) { await print(JSON.stringify(failure('bad-request', error))); return 2 }
    const answer = await call(tool.name, args)
    await print(json || !answer.ok ? JSON.stringify(answer) : readable(answer))
    return answer.ok ? 0 : 1
  } finally { if (!given) await runner.close() }
}

module.exports = { createMcpServer, helpText, locked, runCli }

if (require.main === module) {
  // The app and its pen come first.
  try { os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL) } catch { /* as it is */ }
  runCli(process.argv.slice(2)).then((code) => { process.exitCode = code }, () => { process.exitCode = 1 })
}

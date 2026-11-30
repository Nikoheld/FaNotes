'use strict'

// `FaNotes --search "<query>" [--json|--tsv] [--limit N] [--all-vaults] [--user-data DIR]`:
// answers from the persisted sidecars without opening a window. Runs before any Electron app start
// (see main.cjs) and also works as plain Node: `node os-search-cli.cjs --search ...`.
//
// Exit codes: 0 results printed (possibly none), 2 not set up, 64 bad arguments.

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const core = require('./os-search-core.cjs')
const { readState } = require('./os-search-store.cjs')

const MAX_LIMIT = 100
const MAX_FILE_BYTES = 4 * 1024 * 1024
const HEAD_BYTES = 8192

// Same location as defaultUserDataDir() in local-mcp-transport.cjs, without loading the MCP modules.
const defaultUserData = () => {
  if (process.env.FANOTES_USER_DATA) return path.resolve(process.env.FANOTES_USER_DATA)
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'FaNotes')
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'FaNotes')
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'FaNotes')
}

function parseArgs(argv) {
  const args = { query: '', limit: 10, format: 'text', allVaults: false, userData: '', error: '' }
  const list = argv.slice()
  while (list.length) {
    const arg = list.shift()
    if (arg === '--search') {
      const next = list[0]
      if (typeof next === 'string' && !next.startsWith('--')) args.query = list.shift()
    } else if (arg.startsWith('--search=')) args.query = arg.slice(9)
    else if (arg === '--json') args.format = 'json'
    else if (arg === '--tsv') args.format = 'tsv'
    else if (arg === '--all-vaults') args.allVaults = true
    else if (arg === '--limit' || arg.startsWith('--limit=')) {
      const value = arg === '--limit' ? list.shift() : arg.slice(8)
      const number = Number(value)
      if (!Number.isInteger(number) || number < 1) args.error = '--limit needs a positive integer'
      else args.limit = Math.min(MAX_LIMIT, number)
    } else if (arg === '--user-data') args.userData = list.shift() ?? ''
  }
  return args
}

/** Parsed entries by file, keyed by path: a file is read again only when its mtime or size changed. */
const FILE_CACHE_LIMIT = 50_000
const fileCache = new Map()

/** Prepared entries of one sidecar folder (synchronous reads: the folder holds small files only). */
function loadFolder(dir) {
  const entries = []
  let names = []
  try { names = fs.readdirSync(dir) } catch { return entries }
  const seen = new Set()
  for (const name of names) {
    if (!name.endsWith(core.SIDECAR_EXTENSION)) continue
    try {
      const file = path.join(dir, name)
      const info = fs.statSync(file)
      if (!info.isFile() || info.size > MAX_FILE_BYTES) continue
      seen.add(file)
      const cached = fileCache.get(file)
      if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
        if (cached.prepared) entries.push(cached.prepared)
        continue
      }
      const prepared = core.prepareEntry(fs.readFileSync(file, 'utf8'), info.mtimeMs)
      fileCache.set(file, { mtimeMs: info.mtimeMs, size: info.size, prepared })
      if (prepared) entries.push(prepared)
    } catch { /* a file that vanished or is unreadable is skipped */ }
  }
  // Forget the files of this folder that are gone (and bound the cache for a long-lived service).
  const prefix = dir.endsWith(path.sep) ? dir : dir + path.sep
  for (const file of fileCache.keys()) if (file.startsWith(prefix) && !seen.has(file)) fileCache.delete(file)
  if (fileCache.size > FILE_CACHE_LIMIT) fileCache.clear()
  return entries
}

/** The results of `query` over the current vault (or every known vault). `{ ok:false }` when not set up. */
function searchState(userData, query, { limit = 10, allVaults = false } = {}) {
  const state = readState(userData)
  if (!state.enabled) return { ok: false, reason: 'disabled', results: [] }
  const ids = allVaults ? Object.keys(state.vaults) : [state.current].filter((id) => state.vaults[id])
  if (!ids.length) return { ok: false, reason: 'no-vault', results: [] }
  const entries = ids.flatMap((id) => loadFolder(state.vaults[id].dir))
  return { ok: true, results: core.searchEntries(entries, query, limit) }
}

const cell = (text) => String(text ?? '').replace(/[\t\r\n]+/gu, ' ')

function format(results, kind) {
  if (kind === 'json') return `${JSON.stringify(results.map(({ title, path: notePath, vault, snippet, uri }) => ({ title, path: notePath, vault, snippet, uri })))}\n`
  if (kind === 'tsv') return results.map((r) => [r.title, r.path, r.uri, r.snippet].map(cell).join('\t')).join('\n') + (results.length ? '\n' : '')
  return results.map((r) => `${r.title}\n  ${r.vault ? `${r.vault}: ` : ''}${r.path}\n  ${r.snippet}\n  ${r.uri}\n`).join('\n')
}

/** Runs the CLI and returns the exit code. `io` is injectable for tests. */
function runSearch(argv, io = {}) {
  const out = io.stdout ?? ((text) => process.stdout.write(text))
  const err = io.stderr ?? ((text) => process.stderr.write(text))
  const args = parseArgs(argv)
  if (args.error) { err(`fanotes --search: ${args.error}\n`); return 64 }
  if (!args.query.trim()) { err('Usage: FaNotes --search "<query>" [--json|--tsv] [--limit N] [--all-vaults]\n'); return 64 }
  const userData = args.userData ? path.resolve(args.userData) : (io.userData ?? defaultUserData())
  const found = searchState(userData, args.query, args)
  if (!found.ok) {
    err(found.reason === 'disabled'
      ? 'FaNotes system search is off or not set up yet. Open FaNotes once and switch on "In der Systemsuche anzeigen".\n'
      : 'FaNotes has no searchable vault yet. Open a vault in FaNotes first.\n')
    if (args.format === 'json') out('[]\n')
    return 2
  }
  out(format(found.results, args.format))
  return 0
}

/** Exit once stdout has flushed. */
const exitAfterDrain = (code) => {
  const done = () => process.exit(code)
  try { process.stdout.write('', done) } catch { done() }
  setTimeout(done, 2000).unref()
}

module.exports = { exitAfterDrain, format, loadFolder, parseArgs, runSearch, searchState }

if (require.main === module) exitAfterDrain(runSearch(process.argv.slice(2)))

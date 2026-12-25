const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { MCP_RUNTIME_FILES, syncMcpRuntime } = require('./local-mcp-host.cjs')

test('the copy of the AI access for an AppImage has all it needs', () => {
  // What the files ask for, followed from the entry; the version is read from package.json where there is one.
  const needed = new Set()
  const follow = (file) => {
    const name = path.relative(__dirname, file).split(path.sep).join('/')
    if (needed.has(name)) return
    needed.add(name)
    for (const [, asked] of fs.readFileSync(file, 'utf8').matchAll(/(?:require\(|import\(|from )\s*['"](\.[^'"]+)['"]/gu)) if (!asked.endsWith('package.json')) follow(path.resolve(path.dirname(file), asked))
  }
  follow(path.join(__dirname, 'fanotes-mcp.cjs'))
  assert.deepEqual([...needed].filter((name) => !MCP_RUNTIME_FILES.includes(name)), [], 'add these to MCP_RUNTIME_FILES')
})

test('the copy adds text to a note and keeps the version before it', (context) => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-mcp-copy-'))
  context.after(() => fs.rmSync(base, { recursive: true, force: true }))
  const [vault, userData] = [path.join(base, 'Tresor'), path.join(base, 'profil')]
  fs.mkdirSync(vault); fs.mkdirSync(userData)
  fs.writeFileSync(path.join(vault, 'Notiz.md'), 'Vorher\n')
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ version: 2, vaultPath: vault, settings: { mcpEnabled: true, mcpWriteAccess: true } }))
  const entry = syncMcpRuntime(userData)
  assert.ok(entry)
  const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'append_to_note', arguments: { path: 'Notiz.md', text: 'Nachher' } } }
  const { stdout, stderr } = spawnSync(process.execPath, [entry, '--user-data', userData], { input: `${JSON.stringify(call)}\n`, encoding: 'utf8', timeout: 30_000 })
  assert.equal(fs.readFileSync(path.join(vault, 'Notiz.md'), 'utf8'), 'Vorher\n\nNachher\n', stdout + stderr)
  const history = path.join(vault, '.fanotes', 'history')
  const kept = fs.readdirSync(history, { recursive: true }).map((name) => path.join(history, String(name))).filter((file) => fs.statSync(file).isFile())
  assert.ok(kept.some((file) => fs.readFileSync(file, 'utf8').includes('Vorher')), 'the text before is in the version history')
})

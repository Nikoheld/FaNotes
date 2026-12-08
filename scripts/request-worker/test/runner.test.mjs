import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startClaude } from '../runner.mjs'

const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
const waitFor = async (fn, ms = 5000) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (fn()) return true; await new Promise((r) => setTimeout(r, 20)) }
  return fn()
}

// A stand-in `claude` that starts a long-running grandchild (like a dev server started by the Bash tool).
function fakeClaude(dir, { exitAfterSpawn }) {
  const pidFile = path.join(dir, 'child.pid')
  const script = path.join(dir, 'claude.mjs')
  fs.writeFileSync(script, `#!/usr/bin/env node
import { spawn } from 'node:child_process'
import fs from 'node:fs'
const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
fs.writeFileSync(${JSON.stringify(pidFile)}, String(child.pid))
${exitAfterSpawn ? 'process.exit(0)' : 'setInterval(() => {}, 1000)'}
`, { mode: 0o755 })
  return { script, pidFile }
}

for (const exitAfterSpawn of [false, true]) {
  test(`no process of the Claude run outlives it (${exitAfterSpawn ? 'normal exit' : 'kill'})`, async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-runner-'))
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
    const { script, pidFile } = fakeClaude(dir, { exitAfterSpawn })
    const config = { claudeBin: script, permissionMode: 'acceptEdits', allowedTools: 'Bash', model: '', maxTurns: null }
    const handle = startClaude(config, { cwd: dir, env: process.env, prompt: 'x', onItem() {} })
    assert.ok(await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8')), 'grandchild started')
    const grandchild = Number(fs.readFileSync(pidFile, 'utf8'))
    t.after(() => { try { process.kill(grandchild, 'SIGKILL') } catch { /* gone */ } })
    if (!exitAfterSpawn) handle.kill()
    await handle.done
    assert.ok(await waitFor(() => !alive(grandchild)), 'grandchild was terminated with the run')
  })
}

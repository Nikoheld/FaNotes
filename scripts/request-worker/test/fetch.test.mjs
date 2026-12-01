import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { run } from '../exec.mjs'
import { fetchMain } from '../worktree.mjs'

test('fetchMain retries a failing fetch and reports the last error', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-fail-'))
  const waits = []
  const f = await fetchMain(dir, { tries: 3, waitMs: 10, sleep: async (ms) => { waits.push(ms) } })
  assert.notEqual(f.code, 0)
  assert.deepEqual(waits, [10, 20])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('fetchMain succeeds against a reachable origin', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-ok-'))
  const origin = path.join(root, 'origin')
  const clone = path.join(root, 'clone')
  const git = (cwd, ...a) => run('git', ['-C', cwd, ...a])
  fs.mkdirSync(origin)
  await git(origin, 'init', '-q', '-b', 'main')
  await git(origin, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x')
  await run('git', ['clone', '-q', origin, clone])
  const waits = []
  const f = await fetchMain(clone, { sleep: async (ms) => { waits.push(ms) } })
  assert.equal(f.code, 0)
  assert.deepEqual(waits, [])
  fs.rmSync(root, { recursive: true, force: true })
})

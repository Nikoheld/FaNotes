// mergePhase against the fake gh: a transient `gh pr view` failure is retried, and a PR that is already merged
// (crash between the merge and saving the next phase) moves on to verifying instead of failing the request.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from '../config.mjs'
import { createLogger } from '../log.mjs'
import { Worker } from '../worker.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const ID = 'req-merge-1'

function setup(t, env = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rw-merge-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const wt = path.join(tmp, 'wt')
  fs.mkdirSync(path.join(wt, ID), { recursive: true }) // the fake gh derives the head branch from the cwd name
  Object.assign(process.env, { FAKE_GH_CI: 'pass', FAKE_GH_LOG: path.join(tmp, 'gh.log'), FAKE_GH_PR_STATE: '', FAKE_GH_VIEW_FAIL_COUNT_FILE: '', ...env })
  const config = {
    ...loadConfig({ FANOTES_SERVER_ORIGIN: 'http://127.0.0.1:1', FANOTES_AGENT_TOKEN: 'w'.repeat(40), FANOTES_REPO_PATH: tmp, FANOTES_WORKTREE_ROOT: wt, FANOTES_RULES_PATH: path.join(tmp, 'RULES.md'), FANOTES_GH_BIN: path.join(here, 'fake/gh.mjs'), FANOTES_WORKER_STATE_FILE: path.join(tmp, 'state.json') }),
    dryRun: true, pollWaitMs: 1,
  }
  fs.writeFileSync(config.stateFile, JSON.stringify({ jobs: { [ID]: { phase: 'merging', requestId: ID, pr: { number: 7, url: 'u' }, pending: [], startedAt: Date.now() } } }))
  const calls = []
  const api = new Proxy({}, { get: (_, name) => async (...args) => { calls.push([name, ...args]); return {} } })
  const worker = new Worker({ config, api, log: createLogger([], () => {}), sleep: async () => {} })
  return { tmp, worker, job: worker.jobs.get(ID), calls }
}
const merges = (tmp) => (fs.existsSync(path.join(tmp, 'gh.log')) ? fs.readFileSync(path.join(tmp, 'gh.log'), 'utf8').trim().split('\n').filter(Boolean) : [])

test('a transient gh failure at merge time is retried instead of failing an approved request', async (t) => {
  const { tmp, job } = setup(t)
  const counter = path.join(tmp, 'fails')
  fs.writeFileSync(counter, '2')
  process.env.FAKE_GH_VIEW_FAIL_COUNT_FILE = counter
  assert.equal(await job.mergePhase(), true)
  assert.equal(job.state.phase, 'verifying')
  assert.equal(merges(tmp).length, 1, 'merged once')
})

test('a PR that is already merged goes straight to verifying', async (t) => {
  const { tmp, job } = setup(t, { FAKE_GH_PR_STATE: 'MERGED' })
  assert.equal(await job.mergePhase(), true)
  assert.equal(job.state.phase, 'verifying')
  assert.equal(merges(tmp).length, 0, 'no second gh pr merge')
})

test('a persistent gh failure still ends the request after the retries', async (t) => {
  const { tmp, job } = setup(t)
  const counter = path.join(tmp, 'fails')
  fs.writeFileSync(counter, '50')
  process.env.FAKE_GH_VIEW_FAIL_COUNT_FILE = counter
  assert.equal(await job.mergePhase(), false)
  assert.equal(job.state.phase, 'failed')
  assert.equal(merges(tmp).length, 0)
})

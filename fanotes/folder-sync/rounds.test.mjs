// The folder sync's round log (src/rounds.mjs): counts and fixed words only, and never larger than two small files.
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createRounds, ROUNDS_FILE, ROUNDS_MAX_BYTES } from './src/rounds.mjs'

const temporary = (t) => { const folder = mkdtempSync(join(tmpdir(), 'fanotes-rounds-')); t.after(() => rmSync(folder, { recursive: true, force: true })); return folder }
const counters = (uploads = 0) => ({ uploads, uploadedBytes: uploads * 10, downloads: 0, downloadedBytes: 0, deletes: 0, written: 0, removed: 0 })
const lines = (folder) => readFileSync(join(folder, ROUNDS_FILE), 'utf8').trim().split('\n').map((line) => JSON.parse(line))

test('rounds that moved nothing are summed up, one line per hour', (t) => {
  const stateDir = temporary(t)
  let clock = Date.parse('2026-12-22T10:00:00Z')
  const rounds = createRounds({ stateDir, now: () => clock })
  const quiet = (ms) => rounds.round({ ms, ok: true, before: counters(), after: counters(), openConflicts: 0, notSynced: 0 })
  rounds.round({ ms: 5, ok: true, before: counters(), after: counters(1), openConflicts: 0, notSynced: 0 })
  for (let index = 0; index < 100; index += 1) quiet(10)
  clock += 3_600_000
  quiet(30)
  rounds.flush()
  assert.deepEqual(lines(stateDir).map((line) => [line.k, line.rounds ?? line.uploads, line.ms]), [['round', 1, 5], ['quiet', 100, 1000], ['quiet', 1, 30]])
})

test('a message, a path or a name never gets into the log', (t) => {
  const stateDir = temporary(t)
  const rounds = createRounds({ stateDir })
  rounds.event('turn-failed', { error: "ENOENT: no such file '/mnt/notes/Max Muster.md'" })
  rounds.event('state', { state: 'paused', reason: 'Max.Muster@example.com' })
  rounds.event('turn-failed', { error: 'EIO' })
  const text = readFileSync(join(stateDir, ROUNDS_FILE), 'utf8')
  assert.equal(/Muster|example|mnt/u.test(text), false, text)
  assert.deepEqual(lines(stateDir).map((line) => line.error ?? line.reason), ['other', 'other', 'EIO'])
})

test('the log stays within two files, private to the service', (t) => {
  const stateDir = temporary(t)
  const rounds = createRounds({ stateDir })
  for (let index = 0; index < 20_000; index += 1) rounds.round({ ms: index, ok: true, before: counters(), after: counters(index + 1), openConflicts: 0, notSynced: 0 })
  const names = readdirSync(stateDir).sort()
  assert.deepEqual(names, ['rounds.jsonl', 'rounds.old.jsonl'])
  for (const name of names) {
    assert.ok(statSync(join(stateDir, name)).size <= ROUNDS_MAX_BYTES, name)
    if (process.platform !== 'win32') assert.equal(statSync(join(stateDir, name)).mode & 0o777, 0o600)
  }
})

test('a state directory that cannot be written stops nothing', (t) => {
  const rounds = createRounds({ stateDir: join(temporary(t), 'missing') })
  rounds.event('start')
  rounds.round({ ms: 1, ok: false, before: counters(), after: counters(), openConflicts: 1, notSynced: 0 })
  rounds.flush()
})

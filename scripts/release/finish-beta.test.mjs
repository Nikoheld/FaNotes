import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { RELEASE_CERT, Stop, checkAssets, checkNotes, chooseRelease, finish, lock, parsePlayCheck, playAction } from './finish-beta.mjs'

const VERSION = '2026.12.1-beta.11'
const OLD = '2026.12.1-beta.10'
const CODE = 51100061
const hash = (name) => Buffer.from(name).toString('hex').padEnd(64, '0').slice(-64)
const packageNames = ({ linux = VERSION, windows = VERSION, fanotes = VERSION, kantiplus = VERSION } = {}) => [
  `FaNotes-${linux}-x86_64.AppImage`, `FaNotes-${linux}-x86_64.tar.gz`, `FaNotes-Setup-${windows}-x64.exe`, `FaNotes-Portable-${windows}-x64.exe`,
  `FaNotes-${fanotes}-android.apk`, `FaNotes-${fanotes}-android.aab`,
  `Kanti-Plus-${kantiplus}-android.apk`, `Kanti-Plus-${kantiplus}-android.aab`, `Kanti-Plus-${kantiplus}-native-debug-symbols.zip`,
]
const fixture = (versions = {}) => {
  const packages = packageNames(versions)
  const others = ['SHA256SUMS', 'FaNotes-update-linux-x64-beta.json', 'FaNotes-update-windows-x64-beta.json', `Kanti-Plus-${VERSION}-mapping.txt`]
    .filter((name) => !(versions.linux && /linux-x64-beta/u.test(name)) && !(versions.kantiplus && /mapping/u.test(name)))
  return {
    release: { tag_name: `v${VERSION}`, draft: false, prerelease: true, published_at: '2026-12-12T20:10:00Z', assets: [...packages, ...others].map((name) => ({ name, size: 5, state: 'uploaded', digest: `sha256:${hash(name)}` })) },
    sums: `${packages.map((name) => `${hash(name)}  ${name}`).join('\n')}\n`,
  }
}
const tracks = (fanotes, kantiplus) => `ch.fasrv.kantiplus: edits.insert OK; tracks: production[empty]; alpha[completed:51000174]; internal[completed:${kantiplus}]
ch.fasrv.kantiplus: edits.delete OK
ch.fasrv.fanotes: edits.insert OK; tracks: production[empty]; internal[completed:${fanotes}]
ch.fasrv.fanotes: edits.delete OK
`
const stops = (action, pattern) => assert.throws(action, (error) => error instanceof Stop && pattern.test(error.message))

test('a complete release passes, also with reused platforms', () => {
  const { release, sums } = fixture()
  const result = checkAssets(VERSION, release, sums)
  assert.equal(result.count, 13)
  assert.equal(result.apps.kantiplus.mapping, `Kanti-Plus-${VERSION}-mapping.txt`)
  const reused = fixture({ linux: OLD, kantiplus: OLD })
  const second = checkAssets(VERSION, reused.release, reused.sums)
  assert.deepEqual(second.platforms, { linux: OLD, windows: VERSION, fanotes: VERSION, kantiplus: OLD })
  assert.equal(second.apps.kantiplus.mapping, undefined)
})

test('every kind of mismatch in the release stops', () => {
  const broken = (change, pattern) => { const value = fixture(); change(value); stops(() => checkAssets(VERSION, value.release, value.sums), pattern) }
  broken(({ release }) => { release.assets.splice(5, 1) }, /android\.aab is missing/u)
  broken(({ release }) => { release.draft = true }, /draft/u)
  broken(({ release }) => { release.prerelease = false }, /prerelease/u)
  broken(({ release }) => { release.assets[0].digest = `sha256:${'1'.repeat(64)}` }, /AppImage: SHA256SUMS and the file on GitHub differ/u)
  broken(({ release }) => { release.assets[0].digest = null }, /no SHA-256/u)
  broken(({ release }) => { release.assets[0].state = 'starter' }, /not completely uploaded/u)
  broken(({ release }) => { release.assets.push({ name: 'extra.bin', size: 1, state: 'uploaded', digest: `sha256:${'2'.repeat(64)}` }) }, /extra\.bin does not belong/u)
  broken((value) => { value.sums = value.sums.split('\n').slice(1).join('\n') }, /not in SHA256SUMS/u)
  broken((value) => { value.sums += `${'3'.repeat(64)}  other.zip\n` }, /lists other\.zip/u)
  broken(({ release }) => { release.assets = release.assets.filter((asset) => !/update-windows/u.test(asset.name)) }, /update-windows-x64-beta\.json is missing/u)
})

test('Play state and notes', () => {
  const state = parsePlayCheck(tracks('51100060', '51100060,51100061'))
  assert.deepEqual(state['ch.fasrv.kantiplus'].alpha, [51000174])
  assert.equal(playAction(state, 'kantiplus', CODE), 'done')
  assert.equal(playAction(state, 'fanotes', CODE), 'upload')
  stops(() => playAction(parsePlayCheck(tracks('51100062', '1')), 'fanotes', CODE), /newer than/u)
  stops(() => playAction(parsePlayCheck('ch.fasrv.fanotes: edits.insert FAILED HTTP 403'), 'fanotes', CODE), /no internal track/u)
  stops(() => checkNotes({ 'fanotes-de-DE.txt': 'x'.repeat(501), 'fanotes-en-US.txt': 'a', 'kantiplus-de-DE.txt': 'a' }), /501 characters[\s\S]*kantiplus-en-US\.txt has 0/u)
})

/** A fake GitHub, Play and clock. Every side effect lands in `did`. */
const world = (change = {}) => {
  const { release, sums } = fixture(change.versions)
  const did = []
  const w = {
    did, saved: null, clock: Date.parse('2026-12-12T20:00:00Z'), play: { fanotes: '51100060', kantiplus: '51100060' }, sha: 'a'.repeat(40),
    checks: [{ flows: 'green', updater: 'green', windows: 'green' }], e2e: ['success'], runs: [], e2eRuns: [], alphaJobs: null, release, files: new Map(),
    notes: Object.fromEntries(['fanotes-de-DE', 'fanotes-en-US', 'kantiplus-de-DE', 'kantiplus-en-US'].map((name) => [`${name}.txt`, 'Text'])),
    certificate: RELEASE_CERT, badgingCode: CODE, ...change,
  }
  const job = (name, conclusion = 'success') => ({ name: `Build the beta / ${name}`, status: conclusion ? 'completed' : 'in_progress', conclusion: conclusion || null, html_url: `url/${name}` })
  w.io = {
    work: '/work',
    api: (route) => {
      const path = route.replace('repos/Nikoheld/FaNotes/', '')
      if (path.startsWith('actions/workflows/alpha.yml/runs')) return { workflow_runs: w.runs }
      if (path.startsWith('actions/workflows/real-update-e2e.yml/runs')) return { workflow_runs: w.e2eRuns }
      if (path === 'actions/runs/1') return { id: 1, path: '.github/workflows/alpha.yml', head_sha: w.sha, created_at: '2026-12-12T20:00:00Z', updated_at: '2026-12-12T20:12:00Z', status: 'completed', conclusion: 'success', html_url: 'alpha', run_attempt: 1 }
      if (path.startsWith('actions/runs/1/jobs')) return { jobs: w.alphaJobs?.shift() ?? [job('Android'), job('Publish GitHub release'), job('Verify the published release')] }
      if (path === 'actions/runs/2') { const attempt = w.e2eRuns[0].run_attempt; return { ...w.e2eRuns[0], status: 'completed', conclusion: w.e2e[attempt - 1], html_url: 'e2e' } }
      if (path.startsWith('actions/runs/2/jobs')) return { jobs: [job('linux (quit)', 'failure')] }
      if (path.startsWith('releases?')) return [w.release]
      if (path.startsWith('compare/')) return { status: 'ahead', commits: [{ sha: 'b'.repeat(40) }] }
      if (path.startsWith('actions/runs?event=pull_request&status=')) return { workflow_runs: w.pullRuns?.[/status=(\w+)/u.exec(path)[1]] ?? [] }
      const paused = Object.values(w.pullRuns ?? {}).flat().find((run) => path === `actions/runs/${run.id}`)
      if (paused) return { status: 'completed', conclusion: did.includes(`run cancel ${paused.id}`) ? 'cancelled' : 'success', ...paused }
      if (path.startsWith('pulls?state=open&head=')) return w.pulls.filter((pull) => path.endsWith(`:${pull.head.ref}`))
      throw new Error(`unexpected ${path}`)
    },
    gh: (...args) => {
      did.push(args.slice(0, 3).join(' '))
      if (args[2] === 'alpha.yml') w.runs = [{ id: 1, status: 'queued', created_at: new Date(w.clock).toISOString() }]
      if (args[2] === 'real-update-e2e.yml') w.e2eRuns = [{ id: 2, display_title: `Real update e2e ${VERSION}`, run_attempt: 1 }]
      if (args[1] === 'rerun' && args[2] === '2') w.e2eRuns[0].run_attempt += 1
    },
    mainSha: () => w.sha,
    checks: async () => Object.fromEntries(Object.entries(w.checks.length > 1 ? w.checks.shift() : w.checks[0]).map(([name, state]) => [name, { state, url: `url/${name}` }])),
    now: () => w.clock,
    sleep: async (ms) => { w.clock += ms },
    log: () => {},
    save: (state) => { w.saved = structuredClone(state) },
    notes: () => w.notes,
    writeNotes: () => {},
    handOver: async (version) => { did.push(`hand over ${version}`); if (w.handOverFails) throw new Error('no sudo') },
    sha256: async (file) => w.files.get(file) ?? '',
    download: async (tag, name, directory) => { did.push(`download ${name}`); w.files.set(`${directory}/${name}`, w.badDownload === name ? 'sha256:bad' : `sha256:${hash(name)}`) },
    text: async () => sums,
    badging: async (apk) => (apk.includes('Kanti') ? `package: name='ch.fasrv.kantiplus' versionCode='${/beta\.10-/u.test(apk) ? CODE - 1 : w.badgingCode}' versionName='${/beta\.10-/u.test(apk) ? OLD : VERSION}' x` : `package: name='ch.fasrv.fanotes' versionCode='${CODE}' versionName='${VERSION}' x`),
    apkCertificates: async () => [w.certificate],
    aabCertificates: async () => [RELEASE_CERT],
    playCheck: async () => tracks(w.play.fanotes, w.play.kantiplus),
    playUpload: async (args) => {
      const app = args[1].split('.').at(-1)
      const real = args.includes('--commit')
      assert.equal(args[args.indexOf('--track') + 1], 'internal')
      if (w.refuse === `${app}${real ? ' commit' : ''}`) throw new Stop(`${app} refused`)
      did.push(`play ${app}${real ? ' commit' : ' dry run'}`)
      if (real) w.play[app] = args[args.indexOf('--version-code') + 1]
    },
  }
  return w
}
const playSteps = (w) => w.did.filter((entry) => entry.startsWith('play'))

test('one command: start, verify, upload both apps, update e2e, report', async () => {
  const w = world()
  const result = await finish(w.io, {}, { start: true, commit: true })
  assert.equal(w.did.filter((entry) => entry === 'workflow run alpha.yml').length, 1)
  assert.deepEqual(playSteps(w), ['play fanotes dry run', 'play kantiplus dry run', 'play fanotes commit', 'play kantiplus commit'])
  assert.match(result.line, /^RELEASED 2026\.12\.1-beta\.11: 13 assets verified, Play internal: fanotes 51100061, kantiplus 51100061, update e2e ok, \d+:\d\d min/u)
  assert.equal(w.saved.done, true)
  assert.deepEqual(w.did.filter((entry) => entry.startsWith('hand over')), [`hand over ${VERSION}`], 'the website gets the new list, once')
  assert.ok(w.did.indexOf(`hand over ${VERSION}`) < w.did.indexOf('play fanotes dry run'))
  // The same command again changes nothing.
  const before = w.did.length
  await finish(w.io, w.saved, { start: true, commit: true })
  assert.deepEqual(w.did.slice(before), [])
})

test('a website that cannot be reached does not stop the release', async () => {
  const w = world()
  w.handOverFails = true
  const lines = []
  w.io.log = (line) => lines.push(line)
  await finish(w.io, {}, { start: true, commit: true })
  assert.equal(w.saved.done, true)
  assert.ok(lines.some((line) => /not handed over \(no sudo\).*hand-over-releases\.mjs --expect 2026\.12\.1-beta\.11/u.test(line)), lines.join('\n'))
})

test('without --commit nothing is published on Play', async () => {
  const w = world()
  const result = await finish(w.io, { runId: 1 }, {})
  assert.deepEqual(playSteps(w), ['play fanotes dry run', 'play kantiplus dry run'])
  assert.match(result.line, /^CHECKED .*dry run only/u)
  assert.notEqual(w.saved.done, true)
  assert.ok(!w.did.includes('workflow run alpha.yml'))
  assert.ok(!w.did.some((entry) => entry.startsWith('hand over')))
})

test('checks: a red one stops, others are left to the release itself', async () => {
  const red = world({ checks: [{ flows: 'red', updater: 'green', windows: 'green' }] })
  await assert.rejects(finish(red.io, {}, { start: true, commit: true }), /Not released: flows failed \(url\/flows\)/u)
  assert.deepEqual(red.did, [])
  const missing = world({ checks: [{ flows: 'missing', updater: 'running', windows: 'green' }] })
  await finish(missing.io, {}, { start: true, commit: true })
  assert.equal(missing.did[0], 'workflow run alpha.yml')
})

test('an interrupted start never dispatches twice', async () => {
  const w = world({ runs: [{ id: 1, status: 'in_progress', created_at: '2026-12-12T20:00:03Z' }] })
  await finish(w.io, { dispatchedAt: '2026-12-12T20:00:00.000Z' }, { start: true, commit: true })
  assert.ok(!w.did.includes('workflow run alpha.yml'))
  const lost = world()
  await assert.rejects(finish(lost.io, { dispatchedAt: '2026-12-12T20:00:00.000Z' }, { start: true, commit: true }), /Nothing is dispatched twice/u)
  assert.deepEqual(lost.did, [])
  const other = world({ runs: [{ id: 9, status: 'in_progress', html_url: 'u', created_at: '2026-12-12T19:50:00Z' }] })
  await assert.rejects(finish(other.io, {}, { start: true, commit: true }), /already active/u)
})

test('a failed Alpha job stops before anything else', async () => {
  const failed = { name: 'Build the beta / Android', status: 'completed', conclusion: 'failure', html_url: 'u' }
  const w = world({ alphaJobs: [[failed, { name: 'Build the beta / Linux', status: 'in_progress', conclusion: null }]] })
  await assert.rejects(finish(w.io, { runId: 1 }, { commit: true }), /Alpha failed: Build the beta \/ Android/u)
  assert.deepEqual(w.did, [])
})

test('mismatches in the Android files stop before Play', async () => {
  for (const [change, pattern] of [
    [{ certificate: 'f'.repeat(64) }, /not signed with the FaNotes release key/u],
    [{ badgingCode: 1 }, /is not ch\.fasrv\.kantiplus/u],
    [{ badDownload: `FaNotes-${VERSION}-android.aab` }, /the download has sha256:bad/u],
    [{ notes: {} }, /Play release notes/u],
  ]) {
    const w = world(change)
    await assert.rejects(finish(w.io, { runId: 1 }, { commit: true }), pattern)
    assert.deepEqual(playSteps(w), [])
  }
})

test('Play: no app goes out when the other dry run is refused, and a half-finished upload is completed', async () => {
  const w = world({ refuse: 'kantiplus' })
  await assert.rejects(finish(w.io, { runId: 1 }, { commit: true }), /kantiplus refused/u)
  assert.ok(!w.did.some((entry) => entry.endsWith('commit')))
  const half = world({ refuse: 'kantiplus commit' })
  await assert.rejects(finish(half.io, { runId: 1 }, { commit: true }), /kantiplus refused/u)
  half.refuse = ''
  half.did.length = 0
  const result = await finish(half.io, half.saved, { commit: true })
  assert.deepEqual(playSteps(half), ['play kantiplus dry run', 'play kantiplus commit'])
  assert.match(result.line, /^RELEASED/u)
})

test('update e2e: one rerun, then it stops; skipped without new desktop packages', async () => {
  const once = world({ e2e: ['failure', 'success'] })
  assert.match((await finish(once.io, { runId: 1 }, { commit: true })).line, /update e2e ok after one rerun/u)
  const twice = world({ e2e: ['failure', 'failure'] })
  await assert.rejects(finish(twice.io, { runId: 1 }, { commit: true }), /update e2e failed twice: Build the beta \/ linux \(quit\)/u)
  const reused = world({ versions: { linux: OLD, windows: OLD } })
  reused.release.assets = reused.release.assets.filter((asset) => !/update-windows/u.test(asset.name))
  await finish(reused.io, { runId: 1 }, { commit: true })
  assert.ok(!reused.did.includes('workflow run real-update-e2e.yml'))
})

test('an update e2e inside the Alpha run is waited for, not started again', async () => {
  const jobs = ['Publish GitHub release', 'Verify the published release', 'Real update e2e / linux (quit)'].map((name) => ({ name: `Build the beta / ${name}`, status: 'completed', conclusion: 'success' }))
  const w = world({ alphaJobs: [jobs, jobs, jobs] })
  assert.match((await finish(w.io, { runId: 1 }, { commit: true })).line, /update e2e ok/u)
  assert.ok(!w.did.includes('workflow run real-update-e2e.yml'))
})

test('a repeated command never starts a second beta', () => {
  const now = 7
  const call = (options) => chooseRelease({ start: true, commit: true, fresh: false, run: '', key: '', state: null, now, ...options })
  assert.deepEqual(call({}), { key: 'start-7', state: {} })
  const going = { dispatchedAt: 'x', runId: 1, version: '2026.12.1-beta.11' }
  assert.equal(call({ key: 'start-1', state: going }).state, going)
  const done = { ...going, done: true }
  assert.deepEqual(call({ key: 'start-1', state: done }), { key: 'start-1', state: done, finished: true })
  assert.deepEqual(call({ key: 'start-1', state: done, fresh: true }), { key: 'start-7', state: {} })
  assert.throws(() => call({ key: 'start-1', state: going, fresh: true }), /not finished/u)
  assert.deepEqual(call({ key: 'start-1', state: { checkedSha: 'a' } }), { key: 'start-7', state: {} }, 'stopped before Alpha')
  assert.throws(() => call({ commit: false }), /needs --commit/u)
  assert.throws(() => call({ run: '5' }), /do not go together/u)
  assert.throws(() => call({ start: false, fresh: true }), /belongs to --start/u)
  assert.throws(() => call({ start: false }), /no release to finish/u)
  assert.deepEqual(call({ start: false, commit: false, run: '5', key: 'run-5' }), { key: 'run-5', state: { runId: 5 }, finished: false })
  assert.equal(call({ start: false, run: '5', key: 'run-5', state: done }).finished, false, '--run checks a finished release again')
})

test('only one finish-beta runs at a time', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'finish-beta-')), 'lock')
  fs.writeFileSync(file, '4242')
  assert.throws(() => lock(file, { alive: () => true }), /already running \(process 4242\)/u)
  lock(file, { alive: () => false })
  assert.equal(fs.readFileSync(file, 'utf8'), String(process.pid))
  fs.rmSync(path.dirname(file), { recursive: true })
})

const busy = () => ({
  pullRuns: {
    queued: [{ id: 11, event: 'pull_request', head_branch: 'a', head_sha: 'a1' }, { id: 12, event: 'pull_request', head_branch: 'b', head_sha: 'b1' }],
    in_progress: [{ id: 13, event: 'pull_request', head_branch: 'c', head_sha: 'c1' }, { id: 14, event: 'push', head_branch: 'main', head_sha: 'm' }],
  },
  pulls: [{ head: { ref: 'a', sha: 'a1' } }, { head: { ref: 'b', sha: 'b2' } }],
})

test('--make-room pauses pull request runs before Alpha and starts the current ones again after it', async () => {
  const w = world(busy())
  const state = {}
  await finish(w.io, state, { start: true, commit: true, room: true })
  const runs = w.did.filter((entry) => /^run (cancel|rerun)|alpha/u.test(entry))
  // b has a newer commit and c is closed: only a's run is still wanted. Run 14 belongs to main.
  assert.deepEqual(runs, ['run cancel 11', 'run cancel 12', 'run cancel 13', 'workflow run alpha.yml', 'run rerun 11'])
  assert.deepEqual(state.paused, [])
})

test('--make-room gives the runners back when the release fails, and nothing is paused without it', async () => {
  const failed = world({ ...busy(), alphaJobs: [[{ name: 'Build the beta / Linux', status: 'completed', conclusion: 'failure', html_url: 'x' }]] })
  await assert.rejects(finish(failed.io, {}, { start: true, commit: true, room: true }), /Alpha failed/u)
  assert.ok(failed.did.includes('run rerun 11'))
  const red = world({ ...busy(), checks: [{ flows: 'red' }] })
  await assert.rejects(finish(red.io, {}, { start: true, commit: true, room: true }), /Not released/u)
  const plain = world(busy())
  await finish(plain.io, {}, { start: true, commit: true })
  for (const w of [red, plain]) assert.ok(!w.did.some((entry) => entry.startsWith('run cancel')))
})

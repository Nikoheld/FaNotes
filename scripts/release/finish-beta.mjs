#!/usr/bin/env node

// One command from "go" to "the beta is out and checked". Runs on the release host, because the Google Play key
// stays there: this script never reads it, it only starts play_upload.py and play_check.py next to it.
//
//   node scripts/release/finish-beta.mjs --start --commit     publish a beta: start the Alpha workflow, then everything below
//   node scripts/release/finish-beta.mjs --start --new --commit   the next beta, after a finished one
//   node scripts/release/finish-beta.mjs --commit             finish a run that was started (or interrupted)
//   node scripts/release/finish-beta.mjs [--run <id>]         the same without publishing anything on Play
//
// 1. --start only: no release check may be red on origin/main (checks.mjs). Then Alpha is dispatched once; it runs the
//    checks that are not green yet itself and publishes only when they pass.
// 2. Waits for the Alpha run, up to its "Verify the published release" job. A failed job stops.
// 3. Checks every asset: complete set, SHA256SUMS against GitHub's digests and the downloaded Android files, the
//    release key's certificate, package names, versionCodes.
//    With --commit the website gets GitHub's release list now (hand-over-releases.mjs), not at its next look.
// 4. Play, internal test track only: both apps as a dry run first, then (--commit) both for real, then play_check.py.
//    An app whose versionCode is already there is left alone.
// 5. At the same time the real update e2e (real-update-e2e.yml): started if the release has none, failed jobs rerun once.
// 6. Prints one summary line and a log entry (also <work>/<run>/log-entry.md).
//
// Interrupted? Run the same command again: every step first looks at what is already done, and a finished release is
// only reported; a second beta needs --new. Any mismatch stops with
// the reason and changes nothing further. Options: --run <id>, --notes-dir <dir> (fanotes-de-DE.txt, fanotes-en-US.txt,
// kantiplus-de-DE.txt, kantiplus-en-US.txt; without it notes.mjs writes them), --work <dir>, --skip-e2e,
// --make-room (with --start: pause the running checks of pull requests until the release is verified).

import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { androidVersionCode } from '../../fanotes/scripts/android-version-code.mjs'
import { ghApi, releaseChecks } from './checks.mjs'
import { handOver } from './hand-over-releases.mjs'
import { APPS, PLAY_LIMIT, collectNotes, playFiles } from './notes.mjs'

export const REPOSITORY = 'Nikoheld/FaNotes'
/** SHA-256 of the FaNotes release certificate (CN=FaNotes, O=FaSRV, C=CH): public, in every published APK. */
export const RELEASE_CERT = '3d7a4c224b8b24a1f68496a21156964ba5671dcbfe69effb42e829efe794c2d2'
const PACKAGE = { fanotes: 'ch.fasrv.fanotes', kantiplus: 'ch.fasrv.kantiplus' }
const LANGUAGES = ['de-DE', 'en-US']
const BETA = /^\d{4}\.\d{1,2}\.[1-9]\d*-beta\.[1-9]\d*$/u
const V = String.raw`(\d{4}\.\d{1,2}\.\d+-beta\.\d+)`
const VERIFY_JOB = /Verify the published release$/u

/** A reason to stop that needs a person; everything done so far stays recorded. */
export class Stop extends Error {}

// ---- pure checks ----------------------------------------------------------

/**
 * The published asset set of a beta. Returns each platform's version (an older beta's when unchanged packages were
 * reused) and the Android files; throws with every problem found.
 */
export const checkAssets = (version, release, sumsText) => {
  const problems = []
  if (release.tag_name !== `v${version}`) problems.push(`the release is ${release.tag_name}`)
  if (release.draft) problems.push('it is a draft')
  if (!release.prerelease) problems.push('it is not marked as a prerelease')
  const assets = new Map(release.assets.map((asset) => [asset.name, asset]))
  for (const asset of assets.values()) {
    if (asset.state !== 'uploaded' || !(asset.size > 0)) problems.push(`${asset.name} is not completely uploaded`)
    if (!/^sha256:[0-9a-f]{64}$/u.test(asset.digest ?? '')) problems.push(`GitHub gives no SHA-256 for ${asset.name}`)
  }
  const versionFrom = (label, pattern) => {
    const found = [...assets.keys()].map((name) => new RegExp(`^${pattern}$`, 'u').exec(name)?.[1]).filter(Boolean)
    if (found.length !== 1) { problems.push(`${found.length} ${label} packages instead of 1`); return version }
    return found[0]
  }
  const platforms = {
    linux: versionFrom('Linux', String.raw`FaNotes-${V}-x86_64\.AppImage`),
    windows: versionFrom('Windows', String.raw`FaNotes-Setup-${V}-x64\.exe`),
    fanotes: versionFrom('FaNotes Android', String.raw`FaNotes-${V}-android\.apk`),
    kantiplus: versionFrom('Kanti+', String.raw`Kanti-Plus-${V}-android\.apk`),
  }
  const { linux, windows, fanotes, kantiplus } = platforms
  const packages = [
    `FaNotes-${linux}-x86_64.AppImage`, `FaNotes-${linux}-x86_64.tar.gz`,
    `FaNotes-Setup-${windows}-x64.exe`, `FaNotes-Portable-${windows}-x64.exe`,
    `FaNotes-${fanotes}-android.apk`, `FaNotes-${fanotes}-android.aab`,
    `Kanti-Plus-${kantiplus}-android.apk`, `Kanti-Plus-${kantiplus}-android.aab`, `Kanti-Plus-${kantiplus}-native-debug-symbols.zip`,
  ]
  const mapping = `Kanti-Plus-${kantiplus}-mapping.txt`
  const others = ['SHA256SUMS']
  // A reused platform keeps its signed manifest on its own release, and Kanti+ its R8 mapping.
  if (linux === version) others.push('FaNotes-update-linux-x64-beta.json')
  if (windows === version) others.push('FaNotes-update-windows-x64-beta.json')
  if (kantiplus === version) others.push(mapping)
  for (const name of [...packages, ...others]) if (!assets.has(name)) problems.push(`${name} is missing`)
  for (const name of assets.keys()) if (![...packages, ...others].includes(name)) problems.push(`${name} does not belong to this release`)

  const sums = new Map()
  for (const line of sumsText.split(/\r?\n/u).filter(Boolean)) {
    const match = /^([0-9a-f]{64}) {2}(\S+)$/u.exec(line)
    if (!match || sums.has(match[2])) problems.push(`SHA256SUMS has a bad line: ${line.slice(0, 100)}`)
    else sums.set(match[2], match[1])
  }
  for (const name of packages) {
    if (!sums.has(name)) problems.push(`${name} is not in SHA256SUMS`)
    else if (assets.has(name) && assets.get(name).digest !== `sha256:${sums.get(name)}`) problems.push(`${name}: SHA256SUMS and the file on GitHub differ`)
  }
  for (const name of sums.keys()) if (!packages.includes(name)) problems.push(`SHA256SUMS lists ${name}, which does not belong to this release`)
  if (problems.length) throw new Stop(`v${version} is not complete:\n- ${problems.join('\n- ')}`)
  return {
    platforms,
    count: assets.size,
    apps: {
      fanotes: { version: fanotes, apk: packages[4], aab: packages[5] },
      kantiplus: { version: kantiplus, apk: packages[6], aab: packages[7], native: packages[8], ...(assets.has(mapping) ? { mapping } : {}) },
    },
  }
}

/** play_check.py output -> { package: { track: [versionCode, …] } } */
export const parsePlayCheck = (text) => {
  const out = {}
  for (const line of text.split(/\r?\n/u)) {
    const match = /^(\S+): edits\.insert OK; tracks: (.*)$/u.exec(line)
    if (!match) continue
    out[match[1]] = Object.fromEntries([...match[2].matchAll(/(\S+)\[([^\]]*)\]/gu)].map(([, track, releases]) => [
      track, [...releases.matchAll(/completed:([\d,]+)/gu)].flatMap((entry) => entry[1].split(',').map(Number)),
    ]))
  }
  return out
}

/** What to do with one app: 'done' when Play's internal track has the build, 'upload' when it has an older one. */
export const playAction = (tracks, app, code) => {
  const internal = tracks[PACKAGE[app]]?.internal
  if (!internal) throw new Stop(`play_check.py gives no internal track for ${PACKAGE[app]}.`)
  if (internal.includes(code)) return 'done'
  const newest = Math.max(0, ...internal)
  if (newest > code) throw new Stop(`Play's internal track of ${PACKAGE[app]} already has ${newest}, newer than ${code}.`)
  return 'upload'
}

export const checkNotes = (texts) => {
  const problems = []
  for (const app of APPS) {
    for (const language of LANGUAGES) {
      const size = [...(texts[`${app}-${language}.txt`] ?? '').trim()].length
      if (size < 1 || size > PLAY_LIMIT) problems.push(`${app}-${language}.txt has ${size} characters (1 to ${PLAY_LIMIT})`)
    }
  }
  if (problems.length) throw new Stop(`Play release notes:\n- ${problems.join('\n- ')}`)
}

const minutes = (ms) => `${Math.floor(ms / 60_000)}:${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')} min`
const stamp = (ms) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Zurich', dateStyle: 'short', timeStyle: 'short' }).format(ms)

export const report = ({ state, commit, now }) => {
  const codes = APPS.map((app) => `${app} ${state.apps[app].code}`).join(', ')
  const reused = Object.entries(state.platforms).filter(([, version]) => version !== state.version).map(([name, version]) => `${name} from ${version}`)
  const play = commit ? `Play internal: ${codes}` : `Play: dry run only (${codes})`
  const e2e = state.e2e ? `update e2e ok${state.e2e.reruns ? ' after one rerun' : ''}` : 'update e2e not run'
  const took = minutes(now - Date.parse(state.startedAt))
  return {
    line: `${commit && state.e2e ? 'RELEASED' : 'CHECKED'} ${state.version}: ${state.count} assets verified, ${play}, ${e2e}, ${took} after the start.`,
    entry: `- ${stamp(now)} ${commit && state.e2e ? 'RELEASED' : 'CHECKED (not finished)'} ${state.version} on ${state.sha.slice(0, 9)}. Alpha ${state.runId}: all jobs up to Verify green, ${state.count} assets, SHA256SUMS = GitHub digests, release certificate and versionCodes ok (${codes})${reused.length ? `, unchanged: ${reused.join(', ')}` : ''}. ${play}. ${state.e2e ? `real-update-e2e ${state.e2e.runId} success${state.e2e.reruns ? ' (failed jobs rerun once)' : ''}` : 'real-update-e2e not run'}. ${took} from start to finish.`,
  }
}

// ---- steps ---------------------------------------------------------------

const api = (io, route) => io.api(`repos/${REPOSITORY}/${route}`)
const jobsOf = (io, runId) => api(io, `actions/runs/${runId}/jobs?filter=latest&per_page=100`).jobs
const isFailed = (job) => job.status === 'completed' && !['success', 'skipped', 'neutral'].includes(job.conclusion)

/** Starts Alpha on a green main, exactly once: the intent is saved before the dispatch. */
const start = async (io, state, room) => {
  if (!state.dispatchedAt) {
    const active = api(io, 'actions/workflows/alpha.yml/runs?per_page=10').workflow_runs.find((run) => run.status !== 'completed')
    if (active) throw new Stop(`An Alpha run is already active: ${active.html_url}. Finish it with --run ${active.id}.`)
    const sha = io.mainSha()
    const checks = await io.checks(sha)
    io.log(`Release checks for ${sha.slice(0, 9)}: ${Object.entries(checks).map(([name, entry]) => `${name} ${entry.state}`).join(', ')}`)
    const red = Object.entries(checks).filter(([, entry]) => entry.state === 'red')
    if (red.length) throw new Stop(`Not released: ${red.map(([name, entry]) => `${name} failed (${entry.url})`).join(', ')}`)
    if (!Object.values(checks).every((entry) => entry.state === 'green')) io.log('The release runs the checks that are not green next to the builds, and publishes only when they pass.')
    if (room) makeRoom(io, state)
    state.dispatchedAt = new Date(io.now()).toISOString()
    io.save(state)
    io.gh('workflow', 'run', 'alpha.yml', '-R', REPOSITORY, '--ref', 'main')
    io.log('Alpha started.')
  }
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const run = api(io, 'actions/workflows/alpha.yml/runs?event=workflow_dispatch&per_page=10').workflow_runs
      .filter((item) => Date.parse(item.created_at) >= Date.parse(state.dispatchedAt) - 10_000).at(-1)
    if (run) { state.runId = run.id; io.save(state); return }
    await io.sleep(6_000)
  }
  throw new Stop(`Alpha was dispatched at ${state.dispatchedAt} but no run shows up. Look at the Actions page, then use --run <id>. Nothing is dispatched twice.`)
}

/** Waits until the release is published and verified. Returns the run. */
const waitForRelease = async (io, state) => {
  let last = ''
  const deadline = io.now() + 120 * 60_000
  for (;;) {
    const run = api(io, `actions/runs/${state.runId}`)
    if (!/(?:^|\/)alpha\.yml(?:@|$)/u.test(run.path ?? '')) throw new Stop(`Run ${state.runId} is not an Alpha run (${run.path}).`)
    state.startedAt ??= state.dispatchedAt ?? run.created_at
    const jobs = jobsOf(io, state.runId)
    const line = jobs.filter((job) => job.conclusion !== 'skipped').map((job) => `${job.name.split(' / ').at(-1)}: ${job.status === 'completed' ? job.conclusion : job.status}`).join(', ')
    if (line !== last) io.log(line)
    last = line
    const verify = jobs.find((job) => VERIFY_JOB.test(job.name))
    const failed = jobs.filter(isFailed)
    // Once the release is verified, only its own update check can still fail; that is judged in the e2e step.
    if (verify?.conclusion === 'success') return run
    if (failed.length) throw new Stop(`Alpha failed: ${failed.map((job) => `${job.name} (${job.html_url})`).join(', ')}. For a network error: gh run rerun ${state.runId} --failed -R ${REPOSITORY}, then run this command again.`)
    if (run.status === 'completed') throw new Stop(`Alpha ended as ${run.conclusion} without a verified release: ${run.html_url}`)
    if (io.now() > deadline) throw new Stop(`Alpha is still running after two hours: ${run.html_url}`)
    await io.sleep(15_000)
  }
}

/** The beta this run published: the one whose version commit follows the run's commit and that appeared during the run. */
const findRelease = (io, run) => {
  const end = run.status === 'completed' ? Date.parse(run.updated_at) : io.now()
  const found = api(io, 'releases?per_page=20').filter((release) => {
    const at = Date.parse(release.published_at ?? '')
    return !release.draft && BETA.test(release.tag_name.slice(1)) && at >= Date.parse(run.created_at) && at <= end + 60_000
  })
  if (found.length !== 1) throw new Stop(`${found.length} betas were published during run ${run.id}; expected exactly one.`)
  const compare = api(io, `compare/${run.head_sha}...${found[0].tag_name}`)
  if (!['ahead', 'identical'].includes(compare.status)) throw new Stop(`${found[0].tag_name} does not contain the commit of run ${run.id}.`)
  return { release: found[0], sha: compare.commits.at(-1)?.sha ?? run.head_sha }
}

const verifyFiles = async (io, state, assets, release) => {
  const directory = path.join(io.work, 'assets')
  const names = APPS.flatMap((app) => ['apk', 'aab', 'native', 'mapping'].map((kind) => assets.apps[app][kind]).filter(Boolean))
  const digest = (name) => release.assets.find((asset) => asset.name === name).digest
  await Promise.all(names.map(async (name) => {
    const file = path.join(directory, name)
    if (await io.sha256(file) === digest(name)) return
    await io.download(`v${state.version}`, name, directory)
    const actual = await io.sha256(file)
    if (actual !== digest(name)) throw new Stop(`${name}: the download has ${actual}, GitHub says ${digest(name)}.`)
  }))
  for (const app of APPS) {
    const { version, apk, aab } = assets.apps[app]
    const code = androidVersionCode(version)
    const badging = await io.badging(path.join(directory, apk))
    if (!badging.startsWith(`package: name='${PACKAGE[app]}' versionCode='${code}' versionName='${version}' `)) throw new Stop(`${apk} is not ${PACKAGE[app]} ${version} (${code}): ${badging.slice(0, 160)}`)
    for (const [file, certificates] of [[apk, await io.apkCertificates(path.join(directory, apk))], [aab, await io.aabCertificates(path.join(directory, aab))]]) {
      if (certificates.length !== 1 || certificates[0] !== RELEASE_CERT) throw new Stop(`${file} is not signed with the FaNotes release key (certificate ${certificates.join(', ') || 'none'}).`)
    }
    assets.apps[app].code = code
  }
  return directory
}

const play = async (io, state, directory, commit) => {
  const before = parsePlayCheck(await io.playCheck())
  const todo = APPS.filter((app) => {
    const action = playAction(before, app, state.apps[app].code)
    if (action === 'done') io.log(`Play: ${PACKAGE[app]} ${state.apps[app].code} is already on the internal track.`)
    return action === 'upload'
  })
  const upload = (app, real) => {
    const { aab, mapping, native, code } = state.apps[app]
    return io.playUpload([
      '--package', PACKAGE[app], '--aab', path.join(directory, aab), '--version-code', String(code), '--track', 'internal',
      ...LANGUAGES.flatMap((language) => ['--notes', `${language}=${path.join(io.work, 'notes', `${app}-${language}.txt`)}`]),
      ...(mapping ? ['--mapping', path.join(directory, mapping)] : []),
      ...(native ? ['--native', path.join(directory, native)] : []),
      ...(real ? ['--commit'] : []),
    ])
  }
  // Both dry runs first: no app goes out when the other one would be refused.
  await Promise.all(todo.map((app) => upload(app, false)))
  if (todo.length) io.log(`Play: dry run ok for ${todo.map((app) => PACKAGE[app]).join(' and ')}.`)
  if (!commit) return
  // Two separate apps on Play. Let both uploads end, then report: a stopped command continues with what is missing.
  const uploads = await Promise.allSettled(todo.map((app) => upload(app, true)))
  const refused = uploads.filter((result) => result.status === 'rejected').map((result) => result.reason)
  if (refused.length) throw refused.length === 1 ? refused[0] : new Stop(refused.map((error) => error.message).join('\n'))
  const after = parsePlayCheck(await io.playCheck())
  for (const app of APPS) if (playAction(after, app, state.apps[app].code) !== 'done') throw new Stop(`Play's internal track of ${PACKAGE[app]} does not show ${state.apps[app].code} after the upload.`)
  io.log(`Play: internal track has ${APPS.map((app) => `${PACKAGE[app]} ${state.apps[app].code}`).join(' and ')}.`)
}

const updateE2e = async (io, state) => {
  if (![state.platforms.linux, state.platforms.windows].includes(state.version)) {
    io.log('Update e2e: no new desktop package in this beta, nothing to update to.')
    state.e2e = { runId: 'not needed (desktop packages unchanged)', reruns: 0 }
    return
  }
  const own = jobsOf(io, state.runId).some((job) => /Real update e2e/u.test(job.name))
  const find = () => api(io, 'actions/workflows/real-update-e2e.yml/runs?event=workflow_dispatch&per_page=20').workflow_runs
    .find((run) => run.display_title === `Real update e2e ${state.version}`)
  let runId = own ? state.runId : find()?.id
  if (!runId) {
    io.gh('workflow', 'run', 'real-update-e2e.yml', '-R', REPOSITORY, '--ref', 'main', '-f', 'channel=beta', '-f', `expect_version=${state.version}`)
    for (let attempt = 0; attempt < 20 && !runId; attempt += 1) { await io.sleep(6_000); runId = find()?.id }
    if (!runId) throw new Stop('The update e2e was dispatched but its run does not show up.')
  }
  io.log(`Update e2e: https://github.com/${REPOSITORY}/actions/runs/${runId}`)
  const deadline = io.now() + 90 * 60_000
  for (;;) {
    const run = api(io, `actions/runs/${runId}`)
    if (run.status === 'completed') {
      if (run.conclusion === 'success') { state.e2e = { runId, reruns: run.run_attempt - 1 }; io.save(state); return }
      const failed = jobsOf(io, runId).filter(isFailed)
      if (run.run_attempt > 1) throw new Stop(`The update e2e failed twice: ${failed.map((job) => `${job.name} (${job.html_url})`).join(', ') || run.html_url}`)
      io.log(`Update e2e failed, running the failed jobs once more: ${failed.map((job) => job.name).join(', ')}`)
      io.gh('run', 'rerun', String(runId), '--failed', '-R', REPOSITORY)
      while (api(io, `actions/runs/${runId}`).run_attempt === run.run_attempt) {
        if (io.now() > deadline) throw new Stop(`The rerun of ${run.html_url} does not start.`)
        await io.sleep(6_000)
      }
    }
    if (io.now() > deadline) throw new Stop(`The update e2e is still running after 90 minutes: ${run.html_url}`)
    await io.sleep(15_000)
  }
}

const runsNow = (io) => ['queued', 'in_progress', 'pending', 'waiting'].flatMap((status) => api(io, `actions/runs?event=pull_request&status=${status}&per_page=100`).workflow_runs)

/**
 * GitHub gives every job the same priority and runs about 40 at a time for this account, so a release waits behind open
 * pull requests. --make-room cancels their running checks and starts them again once the release is verified or has
 * stopped. Only runs of pull requests are touched, never those of main or of a release. The list is saved before the
 * first cancel, so a repeated command still starts them again.
 */
export const makeRoom = (io, state) => {
  const runs = runsNow(io).filter((run) => run.event === 'pull_request')
  if (!runs.length) return
  state.paused = [...new Set([...(state.paused ?? []), ...runs.map((run) => run.id)])]
  io.save(state)
  for (const run of runs) {
    try { io.gh('run', 'cancel', String(run.id), '-R', REPOSITORY) } catch { /* it just ended */ }
  }
  io.log(`Made room: paused ${runs.length} runs of pull requests (${[...new Set(runs.map((run) => run.head_branch))].join(', ')}).`)
}

/** Starts the paused runs again; one whose branch has a newer commit or is gone is not needed any more. */
export const giveBack = async (io, state) => {
  let again = 0
  for (const id of [...(state.paused ?? [])]) {
    try {
      let run = api(io, `actions/runs/${id}`)
      for (let attempt = 0; attempt < 10 && run.status !== 'completed'; attempt += 1) { await io.sleep(6_000); run = api(io, `actions/runs/${id}`) }
      const pull = api(io, `pulls?state=open&head=${REPOSITORY.split('/')[0]}:${encodeURIComponent(run.head_branch)}`).find((item) => item.head.sha === run.head_sha)
      if (run.conclusion === 'cancelled' && pull) { io.gh('run', 'rerun', String(id), '-R', REPOSITORY); again += 1 }
      state.paused = state.paused.filter((item) => item !== id)
      io.save(state)
    } catch (error) {
      io.log(`Run ${id} could not be started again: ${String(error.stderr || error.message).trim().slice(0, 200)}. By hand: gh run rerun ${id} -R ${REPOSITORY}`)
    }
  }
  if (again) io.log(`Started ${again} paused runs of pull requests again.`)
}

/** Runs every step that is not done yet. state is saved by io.save after each change. */
export const finish = async (io, state, { start: mayStart = false, commit = false, e2e = true, room = false } = {}) => {
  let run
  try {
    if (!state.runId) {
      if (!mayStart && !state.dispatchedAt) throw new Stop('There is no release to finish. Use --run <id>, or --start to start one.')
      if (mayStart && !state.dispatchedAt) checkNotes(io.notes(io.mainSha()))
      await start(io, state, room)
    }
    io.log(`Alpha: https://github.com/${REPOSITORY}/actions/runs/${state.runId}`)
    run = await waitForRelease(io, state)
  } finally {
    await giveBack(io, state)
  }
  const { release, sha } = findRelease(io, run)
  state.version = release.tag_name.slice(1)
  state.sha = sha
  io.save(state)
  const assets = checkAssets(state.version, release, await io.text(`v${state.version}`, 'SHA256SUMS'))
  const directory = await verifyFiles(io, state, assets, release)
  Object.assign(state, { platforms: assets.platforms, apps: assets.apps, count: assets.count })
  io.save(state)
  io.log(`${state.version}: ${state.count} assets complete, checksums, certificate and versionCodes ok.`)
  if (commit && !state.handedOver) {
    // Not a reason to stop: the website finds the release itself within minutes.
    try {
      await io.handOver(state.version)
      state.handedOver = true
      io.save(state)
      io.log('Website: the new release list is handed over.')
    } catch (error) {
      io.log(`Website: the release list was not handed over (${String(error.stderr || error.message).trim().slice(0, 200)}). By hand: node scripts/release/hand-over-releases.mjs --expect ${state.version}`)
    }
  }
  const texts = io.notes(sha)
  checkNotes(texts)
  io.writeNotes(texts)
  // Independent of each other: let both finish, then report every problem.
  const results = await Promise.allSettled([play(io, state, directory, commit), e2e ? updateE2e(io, state) : null])
  const problems = results.filter((result) => result.status === 'rejected').map((result) => result.reason)
  const unexpected = problems.find((error) => !(error instanceof Stop))
  if (unexpected) throw unexpected
  if (problems.length) throw new Stop(problems.map((error) => error.message).join('\n'))
  const result = report({ state, commit, now: io.now() })
  if (commit && state.e2e) state.done = true
  io.save(state)
  return result
}

// ---- the real world --------------------------------------------------------

const HOST = {
  work: process.env.FANOTES_RELEASE_WORK || '/srv/agents/fanotes/.site-redesign-tools/tmp/release',
  play: process.env.FANOTES_PLAY_DIR || '/srv/agents/play-publisher',
  sdk: process.env.ANDROID_HOME || '/mnt/nvme_jellyfin/android-sdk',
}
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')

const run = (command, args, options = {}) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], ...options })
  let out = ''
  let error = ''
  child.stdout.on('data', (chunk) => { out += chunk })
  child.stderr.on('data', (chunk) => { error += chunk })
  child.on('error', reject)
  child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Stop(`${path.basename(args[0]?.endsWith('.py') ? args[0] : command)} failed (${code}): ${(out + error).trim().slice(-1500)}`))))
})

const realIo = (key, notesDir) => {
  const work = path.join(HOST.work, key)
  const buildTools = path.join(HOST.sdk, 'build-tools', fs.readdirSync(path.join(HOST.sdk, 'build-tools')).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1))
  const python = path.join(HOST.play, 'venv/bin/python')
  return {
    work,
    api: ghApi,
    gh: (...args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }),
    mainSha: () => {
      execFileSync('git', ['-C', repoRoot, 'fetch', '-q', 'origin', 'main'], { stdio: ['ignore', 'ignore', 'pipe'] })
      return execFileSync('git', ['-C', repoRoot, 'rev-parse', 'origin/main'], { encoding: 'utf8' }).trim()
    },
    handOver: (version) => handOver({ expect: version }),
    checks: (sha) => releaseChecks(sha, { repository: REPOSITORY }),
    now: Date.now,
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (line) => console.log(`[${new Date().toLocaleTimeString('de-CH', { timeZone: 'Europe/Zurich' })}] ${line}`),
    save: (state) => {
      fs.mkdirSync(work, { recursive: true, mode: 0o700 })
      const file = path.join(work, 'state.json')
      fs.writeFileSync(`${file}.new`, `${JSON.stringify(state, null, 2)}\n`)
      fs.renameSync(`${file}.new`, file)
    },
    notes: (sha) => {
      if (notesDir) return Object.fromEntries(APPS.flatMap((app) => LANGUAGES.map((language) => `${app}-${language}.txt`)).map((name) => [name, fs.existsSync(path.join(notesDir, name)) ? fs.readFileSync(path.join(notesDir, name), 'utf8') : '']))
      execFileSync('git', ['-C', repoRoot, 'fetch', '-q', 'origin', 'main'], { stdio: ['ignore', 'ignore', 'pipe'] })
      // After publishing, the release's own tag is the newest one: compare with the release before it.
      const tag = execFileSync('git', ['-C', repoRoot, 'tag', '--points-at', sha, '--list', 'v*-beta.*'], { encoding: 'utf8' }).trim()
      return playFiles(collectNotes({ sha: tag ? `${sha}^` : sha, repository: REPOSITORY }).notes)
    },
    writeNotes: (texts) => {
      fs.mkdirSync(path.join(work, 'notes'), { recursive: true })
      for (const [name, text] of Object.entries(texts)) fs.writeFileSync(path.join(work, 'notes', name), text)
    },
    sha256: async (file) => {
      if (!fs.existsSync(file)) return ''
      const hash = crypto.createHash('sha256')
      for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
      return `sha256:${hash.digest('hex')}`
    },
    download: (tag, name, directory) => run('gh', ['release', 'download', tag, '-R', REPOSITORY, '-p', name, '-D', directory, '--clobber']),
    text: (tag, name) => run('gh', ['release', 'download', tag, '-R', REPOSITORY, '-p', name, '-O', '-']),
    badging: async (apk) => (await run(path.join(buildTools, 'aapt2'), ['dump', 'badging', apk])).split('\n')[0],
    apkCertificates: async (apk) => [...(await run(path.join(buildTools, 'apksigner'), ['verify', '--min-sdk-version', '29', '--print-certs', apk])).matchAll(/certificate SHA-256 digest: ([0-9a-f]{64})/gu)].map((match) => match[1]),
    aabCertificates: async (aab) => {
      if (!/^jar verified\./mu.test(await run('jarsigner', ['-J-Duser.language=en', '-verify', aab]))) return []
      return [...(await run('keytool', ['-J-Duser.language=en', '-printcert', '-jarfile', aab])).matchAll(/SHA256: ([0-9A-F:]{95})/gu)].map((match) => match[1].replaceAll(':', '').toLowerCase())
    },
    playCheck: () => run(python, [path.join(HOST.play, 'play_check.py')]),
    playUpload: async (args) => {
      const text = await run(python, [path.join(HOST.play, 'play_upload.py'), ...args])
      if (args.includes('--commit') !== /: COMMITTED to internal: versionCode \d+/u.test(text)) throw new Stop(`play_upload.py ended in an unexpected state: ${text.trim().slice(-600)}`)
      return text
    },
  }
}

/**
 * Which release a call is about. --start publishes for real, so it needs --commit; it continues an unfinished release,
 * and only --new begins another one after a finished release. Repeating a command can therefore never start a second beta.
 */
export const chooseRelease = ({ start, fresh, commit, run, key, state, now }) => {
  if (start && !commit) throw new Stop('--start publishes a beta for real, so it needs --commit. To only look at a release: --run <id>.')
  if (start && run) throw new Stop('--start and --run do not go together.')
  if (fresh && !start) throw new Stop('--new belongs to --start.')
  const dispatched = Boolean(state?.dispatchedAt || state?.runId)
  if (start && fresh && dispatched && !state.done) throw new Stop(`${state.version ?? 'The last release'} is not finished. Finish it first: the same command without --new.`)
  if (start && (!key || (!dispatched && !state?.done) || (fresh && state.done))) return { key: `start-${now}`, state: {} }
  if (!key) throw new Stop('There is no release to finish. Use --run <id>, or --start to start one.')
  return { key, state: state ?? (run ? { runId: Number(run) } : {}), finished: Boolean(state?.done && !run) }
}

/** One finish-beta at a time: two could each start Alpha. The lock of a process that is gone does not count. */
export const lock = (file, { pid = process.pid, alive = (id) => { try { process.kill(id, 0); return true } catch (error) { return error.code === 'EPERM' } } } = {}) => {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(file, String(pid), { flag: 'wx' })
      process.on('exit', () => { try { fs.rmSync(file) } catch { /* gone */ } })
      return
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      const other = Number(fs.readFileSync(file, 'utf8'))
      if (alive(other)) throw new Stop(`finish-beta is already running (process ${other}).`)
      fs.rmSync(file, { force: true })
    }
  }
  throw new Stop(`Another finish-beta took ${file} at the same moment.`)
}

const main = async () => {
  const has = (name) => process.argv.includes(name)
  const argument = (name) => { const index = process.argv.indexOf(name); return index === -1 ? '' : process.argv[index + 1] ?? '' }
  const known = ['--start', '--new', '--make-room', '--commit', '--skip-e2e', '--run', '--notes-dir', '--work']
  for (const [index, value] of process.argv.slice(2).entries()) {
    if (value.startsWith('--') ? !known.includes(value) : !['--run', '--notes-dir', '--work'].includes(process.argv[index + 1])) throw new Stop(`Unknown option: ${value}`)
  }
  if (argument('--work')) HOST.work = path.resolve(argument('--work'))
  fs.mkdirSync(HOST.work, { recursive: true, mode: 0o700 })
  const current = path.join(HOST.work, 'current')
  let key = argument('--run') && `run-${argument('--run')}`
  if (key && !/^run-\d+$/u.test(key)) throw new Stop('--run needs a run id.')
  if (!key && fs.existsSync(current)) key = fs.readFileSync(current, 'utf8').trim()
  const read = (name) => { try { return JSON.parse(fs.readFileSync(path.join(HOST.work, name, 'state.json'), 'utf8')) } catch { return null } }
  const chosen = chooseRelease({ start: has('--start'), fresh: has('--new'), commit: has('--commit'), run: argument('--run'), key, state: key ? read(key) : null, now: Date.now() })
  key = chosen.key
  const state = chosen.state
  if (chosen.finished) {
    console.log(`${state.version} is finished already:\n${fs.readFileSync(path.join(HOST.work, key, 'log-entry.md'), 'utf8')}\nFor the next beta: --start --new --commit.`)
    return
  }
  lock(path.join(HOST.work, 'lock'))
  fs.writeFileSync(current, `${key}\n`)
  const io = realIo(key, argument('--notes-dir'))
  const result = await finish(io, state, { start: has('--start'), commit: has('--commit'), e2e: !has('--skip-e2e'), room: has('--make-room') })
  fs.writeFileSync(path.join(io.work, 'log-entry.md'), `${result.entry}\n`)
  console.log(`\n${result.line}\n\n${result.entry}`)
  // The packages are on GitHub; only the state and the texts stay.
  if (state.done) fs.rmSync(path.join(io.work, 'assets'), { recursive: true, force: true })
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => {
    console.error(error instanceof Stop ? `\nSTOPPED: ${error.message}` : error)
    process.exitCode = 1
  })
}

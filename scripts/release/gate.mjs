#!/usr/bin/env node

// The two decisions of .github/workflows/release-build.yml.
//
// `gate.mjs plan --sha <commit> --mode auto|all|none`: which release checks the build has to run itself. Prints
// `check_<workflow>=green|run|skip` lines for $GITHUB_OUTPUT. auto (betas): a check that is green on main for this
// commit (checks.mjs) is not repeated, everything else runs next to the builds. all (stable releases): every check
// runs. none: only for a dry run.
//
// `gate.mjs verdict`: the last job. Reads NEEDS (toJSON(needs)), VERSION and DRY_RUN and fails unless every platform
// was built (or, for a beta, reused from an earlier beta) and every check is green or ran successfully. Publishing
// needs this job, so a red, cancelled or missing check can never be published.

import { fileURLToPath } from 'node:url'
import { CHECKS, releaseChecks } from './checks.mjs'

/** The called workflows, by the name of their job in release-build.yml. */
export const GROUPS = Object.freeze({
  flows: ['flows'],
  updater: ['updater'],
  windows_checks: ['windows'],
  android_checks: ['core', 'app'],
  companion_checks: ['kanti', 'site'],
})
const BUILDS = { linux: 'linux', windows: 'windows', android: 'android', companion: 'android-companion' }
const BETA = /^\d{4}\.\d{1,2}\.[1-9]\d*-beta\.[1-9]\d*$/u

export const planChecks = (mode, states) => Object.fromEntries(Object.entries(GROUPS).map(([group, names]) => {
  if (mode === 'none') return [group, 'skip']
  return [group, mode === 'auto' && names.every((name) => states[name]?.state === 'green') ? 'green' : 'run']
}))

/** Every reason not to publish; empty when the release is ready. */
export const verdict = ({ needs, version, dryRun }) => {
  const problems = []
  const beta = BETA.test(version)
  const plan = needs.plan
  if (plan?.result !== 'success') return [`The release plan ended as ${plan?.result ?? 'missing'}.`]
  for (const [platform, job] of Object.entries(BUILDS)) {
    const result = needs[job]?.result
    const reused = plan.outputs[platform]
    if (reused) {
      if (!beta || !/^v\d{4}\.\d{1,2}\.\d+-beta\.\d+$/u.test(reused)) problems.push(`${platform}: only a beta may reuse packages, and only a beta's (${reused}).`)
      else if (result !== 'skipped') problems.push(`${platform}: reused from ${reused}, but its build ended as ${result}.`)
    } else if (result !== 'success') problems.push(`${platform}: the build ended as ${result ?? 'missing'}.`)
  }
  for (const group of Object.keys(GROUPS)) {
    const state = plan.outputs[`check_${group}`]
    const result = needs[group]?.result
    if (state === 'run') { if (result !== 'success') problems.push(`${group}: the check ended as ${result ?? 'missing'}.`) }
    else if (state === 'green' && beta) { if (result !== 'skipped') problems.push(`${group}: green on main, but its job ended as ${result}.`) }
    else if (state !== 'skip' || !dryRun) problems.push(`${group}: not checked (${state || 'no state'}).`)
  }
  return problems
}

const main = async () => {
  const argument = (name) => { const index = process.argv.indexOf(name); return index === -1 ? '' : process.argv[index + 1] ?? '' }
  if (process.argv[2] === 'plan') {
    const mode = argument('--mode')
    if (!['auto', 'all', 'none'].includes(mode)) throw new Error('--mode auto, all or none')
    if (!/^[0-9a-f]{40}$/u.test(argument('--sha'))) throw new Error('--sha needs a full commit id')
    let states = {}
    if (mode === 'auto') {
      try { states = await releaseChecks(argument('--sha'), { repository: process.env.GITHUB_REPOSITORY || 'Nikoheld/FaNotes' }) } catch (error) {
        // Unknown is not green: run everything.
        console.error(`::warning::Could not read the checks on main (${error.message}); running all of them.`)
      }
    }
    for (const [name, entry] of Object.entries(states)) console.error(`${name}: ${entry.state} ${entry.url ?? ''}`)
    for (const [group, state] of Object.entries(planChecks(mode, states))) console.log(`check_${group}=${state}`)
  } else if (process.argv[2] === 'verdict') {
    const problems = verdict({ needs: JSON.parse(process.env.NEEDS), version: process.env.VERSION ?? '', dryRun: process.env.DRY_RUN === 'true' })
    for (const problem of problems) console.error(`::error::${problem}`)
    if (problems.length) process.exitCode = 1
    else console.log('Every platform is built or reused and every release check is green.')
  } else throw new Error('gate.mjs plan | verdict')
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().catch((error) => { console.error(`::error::${error.message}`); process.exitCode = 1 })
}
if (Object.values(GROUPS).flat().sort().join() !== Object.keys(CHECKS).sort().join()) throw new Error('gate.mjs GROUPS and checks.mjs CHECKS differ')

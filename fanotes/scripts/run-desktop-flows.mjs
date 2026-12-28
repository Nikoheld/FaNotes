// Runs one shard of the desktop flow checks (.github/workflows/desktop-flows.yml), one check after the other.
//
//   node scripts/run-desktop-flows.mjs --shard 1 --of 9      the checks of one shard
//   node scripts/run-desktop-flows.mjs --only <text>         the checks whose name contains the text
//   node scripts/run-desktop-flows.mjs --list --of 9         how the checks are divided
//   node scripts/run-desktop-flows.mjs --sort                puts every line of the list at its place in the alphabet
//   … --file nightly-flows.json                              the slow ones (.github/workflows/nightly-checks.yml)
//
// The checks are in desktop-flows.json, sorted by name: { name, run, seconds, env? }. `run` is a bash script, started in
// fanotes/. `seconds` is the usual time on a runner and only balances the shards; a wrong number costs time, never a
// check. To add a check, insert its line anywhere and run `--sort`: the shards rebalance themselves.
// A check that could not run (no browser, no desktop) exits with 77. It guarded nothing, so it counts as not passed.
// `open` in an entry names a known fault of the app that is still to be repaired (with the commit it came with). Its check
// keeps its limits and stays red in the nightly run; only a pull request is not held up by it. Take `open` out with the repair.
// A failed check does not stop the others, so one run shows everything that is broken.

import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const listed = (file) => JSON.parse(fs.readFileSync(path.join(root, 'scripts', path.basename(file)), 'utf8'))
export const CHECKS = listed('desktop-flows.json')

const place = ({ name }) => name.toLowerCase()
const inOrder = (a, b) => (place(a) < place(b) ? -1 : place(a) > place(b) ? 1 : 0)

/** The first check that does not stand at its place in the alphabet, or null. */
export const misplaced = (list) => {
  const index = list.findIndex((check, at) => at > 0 && inOrder(list[at - 1], check) > 0)
  if (index < 1) return null
  // Of the two that clash it is the one without which the others are in order.
  return index > 1 && inOrder(list[index - 2], list[index]) > 0 ? list[index] : list[index - 1]
}

/** The text of a list with its lines in order. The lines themselves stay as they are, so a merge sees only the ones that moved. */
export const sortedText = (text) => {
  const lines = text.trimEnd().split('\n')
  const entries = lines.slice(1, -1).map((line) => line.replace(/,$/u, '')).map((line) => ({ line, name: JSON.parse(line).name }))
  if (lines[0] !== '[' || lines.at(-1) !== ']') throw new Error('The list has one check per line between [ and ].')
  return `[\n${entries.sort(inOrder).map(({ line }) => line).join(',\n')}\n]\n`
}

/** The longest check first, always into the emptiest shard. Every check ends up in exactly one shard. */
export const divide = (checks, count) => {
  const shards = Array.from({ length: count }, () => ({ seconds: 0, checks: [] }))
  for (const check of [...checks].sort((a, b) => b.seconds - a.seconds || (a.name < b.name ? -1 : 1))) {
    const target = shards.reduce((least, shard) => (shard.seconds < least.seconds ? shard : least))
    target.checks.push(check)
    target.seconds += check.seconds
  }
  return shards
}

export const runChecks = (checks, { start, log = console.log, now = Date.now }) => checks.map((check) => {
  log(`::group::${check.name}`)
  const began = now()
  const status = start(check)
  const ok = status === 0
  const skipped = status === 77
  const seconds = Math.round((now() - began) / 1000)
  log('::endgroup::')
  log(ok ? `ok ${seconds} s  ${check.name}` : `::error title=Desktop flows::${check.name} ${skipped ? 'was skipped, nothing was checked' : `failed after ${seconds} s`}`)
  return { name: check.name, ok, skipped, seconds, planned: check.seconds, open: check.open ?? '' }
})

/** What fails the run. A known open item that fails does not fail a pull request; a skipped one always counts. */
export const verdict = (results, pullRequest) => {
  const waits = results.filter((item) => item.open && !item.ok && !item.skipped)
  return { waits, failed: results.filter((item) => !item.ok && !(pullRequest && waits.includes(item))) }
}

const main = () => {
  const argument = (name) => { const index = process.argv.indexOf(name); return index === -1 ? '' : process.argv[index + 1] ?? '' }
  if (process.argv.includes('--sort')) {
    const file = path.join(root, 'scripts', path.basename(argument('--file') || 'desktop-flows.json'))
    const text = fs.readFileSync(file, 'utf8')
    const sorted = sortedText(text)
    if (sorted !== text) fs.writeFileSync(file, sorted)
    console.log(sorted === text ? 'Already sorted.' : `Sorted ${path.basename(file)}.`)
    return
  }
  const list = argument('--file') ? listed(argument('--file')) : CHECKS
  const count = Number(argument('--of') || 1)
  const shard = Number(argument('--shard') || 1)
  if (!Number.isInteger(count) || count < 1 || !Number.isInteger(shard) || shard < 1 || shard > count) throw new Error('--shard 1 to N --of N')
  if (process.argv.includes('--list')) {
    divide(list, count).forEach((item, index) => console.log(`\n${index + 1}: ${(item.seconds / 60).toFixed(1)} min\n${item.checks.map((check) => `  ${String(check.seconds).padStart(4)} s  ${check.name}`).join('\n')}`))
    return
  }
  const only = argument('--only')
  const checks = only ? list.filter((check) => check.name.toLowerCase().includes(only.toLowerCase())) : divide(list, count)[shard - 1].checks
  if (!checks.length) throw new Error('No check to run.')
  const results = runChecks(checks, {
    // The options GitHub uses for `shell: bash`.
    start: (check) => spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', check.run], { cwd: root, stdio: 'inherit', env: { ...process.env, ...check.env } }).status,
  })
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `| Result | Seconds | Planned | Check |\n| --- | ---: | ---: | --- |\n${results.map((item) => `| ${item.ok ? 'ok' : item.skipped ? '**skipped**' : '**failed**'} | ${item.seconds} | ${item.planned} | ${item.name.replaceAll('|', '\\|')} |`).join('\n')}\n`)
  }
  const { failed, waits } = verdict(results, process.env.GITHUB_EVENT_NAME === 'pull_request')
  console.log(`\n${results.length - failed.length} of ${results.length} checks passed.${failed.map((item) => `\n${item.skipped ? 'SKIPPED' : 'FAILED'}: ${item.name}`).join('')}`)
  for (const item of waits) console.log(`::warning title=Known open item::${item.name}: ${item.open}`)
  if (failed.length) process.exitCode = 1
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()

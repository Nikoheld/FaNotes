// Runs checks on a computer that many agents share: each one is a job of its own in the queue (`heavy`), always under the
// same name. The queue learns from the name how much memory and time a job needs. Loops in throwaway scripts gave every
// run another name ("bash b1.sh", "hunt-look"), so it had to guess.
//
// The name is the one the queue gives `node scripts/check-X.mjs` itself, so what it has learned so far still counts.
//
// Many checks can run one of their parts alone, each with a variable of its own. Repeating a check, or proving that it finds
// a planted bug, needs only the part that is about it: `--parts` shows the variables, and a repeat without one says so.
//
// Usage: node scripts/local-check.mjs [--cached | --fresh] [--repeat N] [--planted] [--parts] [--limit SECONDS] [KEY=value] check-a check-b ...
//   --cached   a check that passed on identical content is not run again (not before a release; see `heavy --help`)
//   --fresh    runs it in any case and renews what the cache knows
//   --repeat   runs each check N times, every time for real, and counts how often it failed
//   --planted  there is a bug in the code on purpose: good is a check that fails. Skipped, stopped or never started is not
//   --parts    only shows which variables pick a part of the check
//   --limit    a check that takes longer is stopped and has failed (900)
//   KEY=value  counts for all checks of this call. HEAVY_PRIORITY and HEAVY_WAIT in the environment work as always.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { judge, partsOf } from './lib/check-parts.mjs'

const appRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const words = process.argv.slice(2)
const take = (flag) => { const at = words.indexOf(flag); if (at < 0) return false; words.splice(at, 1); return true }
const number = (flag, usual) => { const at = words.indexOf(flag); return at < 0 ? usual : Number(words.splice(at, 2)[1]) }
const repeat = number('--repeat', 1)
const planted = take('--planted')
const onlyParts = take('--parts')
const fresh = take('--fresh') || repeat > 1
const cached = take('--cached') || fresh
const limit = number('--limit', 900)
const variables = words.filter((word) => /^\w+=/u.test(word))
const checks = words.filter((word) => !variables.includes(word) && !word.startsWith('--')).map((word) => {
  const name = word.replace(/^(fanotes\/)?scripts\//u, '')
  return [name, `${name}.mjs`, `${name}.cjs`].find((file) => /\.[cm]js$/u.test(file) && existsSync(join(appRoot, 'scripts', file))) ?? null
})
const unknown = words.filter((word) => word.startsWith('--')).concat(checks.includes(null) ? ['a check that does not exist'] : [])
if (!checks.length || unknown.length || !(limit > 0) || !(Number.isInteger(repeat) && repeat > 0)) {
  console.error(`Usage: node scripts/local-check.mjs [--cached | --fresh] [--repeat N] [--planted] [--parts] [--limit SECONDS] [KEY=value] check-a check-b ...${unknown.length ? `\nNot understood: ${unknown.join(', ')}` : ''}`)
  process.exit(64)
}
const queue = spawnSync('sh', ['-c', 'command -v heavy'], { stdio: 'ignore' }).status === 0

let bad = 0
for (const check of checks) {
  const parts = partsOf(readFileSync(join(appRoot, 'scripts', check), 'utf8'))
  if (onlyParts) { console.log(`${check}: ${parts.length ? '' : 'no variable for a part'}${parts.map(({ name, about }) => `\n  ${name}  ${about}`).join('')}`); continue }
  if ((repeat > 1 || planted) && parts.length && !parts.some(({ name }) => variables.some((word) => word.startsWith(`${name}=`)))) {
    console.log(`${check} runs as a whole. One part is enough if you know which: ${parts.map(({ name }) => `${name}=...`).join(' or ')} (--parts)`)
  }
  const command = ['timeout', String(limit), ...(variables.length ? ['env', ...variables] : []), 'node', `scripts/${check}`]
  if (queue) command.unshift('heavy', ...(cached ? ['--cached'] : []), ...(fresh ? ['--fresh'] : []), '--pool', 'medium', '--label', `node ${check}`, '--')
  const count = { good: 0, bad: 0, none: 0 }
  for (let run = 1; run <= repeat; run += 1) {
    const started = Date.now()
    const result = spawnSync(command[0], command.slice(1), { cwd: appRoot, stdio: 'inherit' })
    const { verdict, word } = judge(result.status, planted)
    count[verdict] += 1
    console.log(`${word} ${check}${repeat > 1 ? ` run ${run} of ${repeat}` : ''} (${((Date.now() - started) / 1000).toFixed(0)} s with waiting, exit ${result.status ?? result.signal})`)
  }
  if (repeat > 1) console.log(`${check}: ${count.good} of ${repeat} runs ${planted ? 'found the planted bug' : 'passed'}, ${count.bad} did not${count.none ? `, ${count.none} gave no result` : ''}`)
  if (count.good !== repeat) bad += 1
}
if (!onlyParts) console.log(`${checks.length - bad}/${checks.length} checks ${planted ? 'found the planted bug' : 'passed'}`)
process.exit(bad ? 1 : 0)

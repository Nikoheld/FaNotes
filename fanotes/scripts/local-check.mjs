// Runs checks on a computer that many agents share: each one is a job of its own in the queue (`heavy`), always under the
// same name. The queue learns from the name how much memory and time a job needs. Loops in throwaway scripts gave every
// run another name ("bash b1.sh", "hunt-look"), so it had to guess.
//
// The name is the one the queue gives `node scripts/check-X.mjs` itself, so what it has learned so far still counts.
//
// Usage: node scripts/local-check.mjs [--cached | --fresh] [--limit SECONDS] [KEY=value] check-a check-b ...
//   --cached   a check that passed on identical content is not run again (not before a release; see `heavy --help`)
//   --fresh    runs it in any case and renews what the cache knows
//   --limit    a check that takes longer is stopped and has failed (900)
//   KEY=value  counts for all checks of this call. HEAVY_PRIORITY and HEAVY_WAIT in the environment work as always.
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const appRoot = join(dirname(fileURLToPath(import.meta.url)), '..')
const words = process.argv.slice(2)
const take = (flag) => { const at = words.indexOf(flag); if (at < 0) return false; words.splice(at, 1); return true }
const fresh = take('--fresh')
const cached = take('--cached') || fresh
const at = words.indexOf('--limit')
const limit = at < 0 ? 900 : Number(words.splice(at, 2)[1])
const variables = words.filter((word) => /^\w+=/u.test(word))
const checks = words.filter((word) => !variables.includes(word) && !word.startsWith('--')).map((word) => {
  const name = word.replace(/^(fanotes\/)?scripts\//u, '')
  return [name, `${name}.mjs`, `${name}.cjs`].find((file) => /\.[cm]js$/u.test(file) && existsSync(join(appRoot, 'scripts', file))) ?? null
})
const unknown = words.filter((word) => word.startsWith('--')).concat(checks.includes(null) ? ['a check that does not exist'] : [])
if (!checks.length || unknown.length || !(limit > 0)) {
  console.error(`Usage: node scripts/local-check.mjs [--cached | --fresh] [--limit SECONDS] [KEY=value] check-a check-b ...${unknown.length ? `\nNot understood: ${unknown.join(', ')}` : ''}`)
  process.exit(64)
}
const queue = spawnSync('sh', ['-c', 'command -v heavy'], { stdio: 'ignore' }).status === 0

const failed = []
for (const check of checks) {
  const command = ['timeout', String(limit), ...(variables.length ? ['env', ...variables] : []), 'node', `scripts/${check}`]
  if (queue) command.unshift('heavy', ...(cached ? ['--cached'] : []), ...(fresh ? ['--fresh'] : []), '--pool', 'medium', '--label', `node ${check}`, '--')
  const started = Date.now()
  const result = spawnSync(command[0], command.slice(1), { cwd: appRoot, stdio: 'inherit' })
  const status = result.status ?? 1
  // 75: the queue never started it. That is no result, neither good nor bad.
  console.log(`${status === 0 ? 'ok   ' : status === 75 ? 'NOT RUN' : 'FAIL '} ${check} (${((Date.now() - started) / 1000).toFixed(0)} s with waiting, exit ${status})`)
  if (status !== 0) failed.push(check)
}
console.log(`${checks.length - failed.length}/${checks.length} checks passed${failed.length ? `; not passed: ${failed.join(', ')}` : ''}`)
process.exit(failed.length ? 1 : 0)

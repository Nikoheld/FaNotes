// Every check script runs in a workflow, or stands in checks-by-hand.json with the reason why not.
//
// A check nobody runs looks like protection and is none: 113 of 737 had ended up that way, and some of them were red.
//   node scripts/check-checks-run.mjs
import { verdict } from './run-desktop-flows.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const CHECK = /check-[\w.-]+?\.(?:mjs|cjs|js|ts|sh)\b/g

/** The checks reached from `text`: by file name, through npm scripts, and from one check to the next. */
export const reached = (text, { files, npmScripts, source }) => {
  const found = new Set()
  const seenScripts = new Set()
  /** The switches a command sets (NAME=1, or NAME: '1' in a workflow). */
  const switches = new Set()
  /** The unit tests named anywhere on the way (electron/x.test.cjs). */
  const tests = new Set()
  const scan = (part) => {
    for (const [test] of part.matchAll(/[\w./-]+\.test\.[cm]js\b/g)) tests.add(path.posix.basename(test))
    for (const [, name] of part.matchAll(/\b([A-Z][A-Z0-9_]+)\s*[=:]\s*['"]?1\b/g)) switches.add(name)
    for (const [, name = 'test'] of part.matchAll(/npm (?:run|test)(?: -s| --silent)*(?: ([\w:.-]+))?/g)) {
      if (seenScripts.has(name) || !npmScripts[name]) continue
      seenScripts.add(name)
      for (const key of [`pre${name}`, name, `post${name}`]) if (npmScripts[key]) scan(npmScripts[key])
    }
    for (const [file] of part.matchAll(CHECK)) {
      if (found.has(file) || !files.has(file)) continue
      found.add(file)
      // A check that starts another one: spawn(…, 'check-other.mjs').
      for (const [, call] of source(file).matchAll(/(?:spawn\w*|exec\w*|import|fork|run)\(([^\n]*)/g)) scan(call)
    }
  }
  scan(text)
  return { found, switches, tests }
}

/** The switches a check wants before it runs its part in the real app or browser. */
export const partSwitches = (source) => [...new Set([...source.matchAll(/process\.env\.(FANOTES_(?!SKIP_)[A-Z0-9_]*(?:DESKTOP|BROWSER|REQUIRE_ELECTRON))\s*[!=]==\s*'1'/g)].map(([, name]) => name))]

/** The commands of `text` in two heaps: those told to leave a part out (FANOTES_SKIP_BROWSER=1 node …) and the whole ones. */
export const byRequest = (text) => {
  const heaps = { asked: [], whole: [] }
  for (const command of text.split(/\n|;|&&/)) heaps[/\bFANOTES_\w*SKIP_\w+=1\b/.test(command) ? 'asked' : 'whole'].push(command)
  return { asked: heaps.asked.join('\n'), whole: heaps.whole.join('\n') }
}

/** A script that does without a browser or an app that is not there, and passes. */
export const passesWithout = (source) => /^.*\bskipped\b.*(?:\n\s*)?process\.exit\(0\)/im.test(source)
  || /if \(!(?:app|browser|playwright|chromium|electron|xvfb)\) process\.exit\(0\)/.test(source)
  || (/console\.\w+\(.*\bno (?:chromium|playwright|xvfb|electron)\b/i.test(source) && !/\bexit\w*\b.*\b77\b|browser-part\.mjs|\(missing\).*return null/.test(source))

// Paths that only trigger a workflow and comments run nothing.
const running = (yaml) => yaml.replace(/^\s*- '[^'\n]*'\s*$/gm, '').replace(/^\s*#.*$/gm, '')

{
  const files = new Set(['check-a.mjs', 'check-b.mjs', 'check-c.mjs', 'check-d.mjs', 'check-e.mjs'])
  const sources = { 'check-b.mjs': "spawnSync(node, ['scripts/check-c.mjs'])" }
  const { found, switches } = reached(running("  - 'scripts/check-d.mjs'\n  # node scripts/check-e.mjs\n  - run: npm run -s one && node scripts/check-b.mjs\n"),
    { files, npmScripts: { one: 'cross-env FANOTES_A_DESKTOP=1 node scripts/check-a.mjs', two: 'FANOTES_B_DESKTOP=1 node scripts/check-b.mjs' }, source: (file) => sources[file] ?? '' })
  assert.deepEqual([...found].sort(), ['check-a.mjs', 'check-b.mjs', 'check-c.mjs'], 'a trigger path or a comment does not count as a run')
  assert.deepEqual([...switches], ['FANOTES_A_DESKTOP'], 'a script nobody runs sets no switch')
  assert.deepEqual(partSwitches("if (process.env.FANOTES_B_DESKTOP !== '1' || process.env.FANOTES_SKIP_BROWSER === '1')"), ['FANOTES_B_DESKTOP'])
}

{
  const { asked, whole } = byRequest("for s in 1 2; do SEED=$s FANOTES_SKIP_BROWSER=1 node scripts/check-a.mjs; done\nnode scripts/check-b.mjs && FANOTES_DIALOG_SKIP_APP=1 node scripts/check-c.mjs")
  assert.deepEqual([asked.match(CHECK), whole.match(CHECK)], [['check-a.mjs', 'check-c.mjs'], ['check-b.mjs']])
  assert.ok(passesWithout("console.log('SKIP  no chromium / playwright-core')"), 'says it skips and goes on to pass')
  assert.ok(passesWithout('const app = await start()\nif (!app) process.exit(0)'))
  assert.ok(passesWithout("console.log('x: skipped (why)')\n  process.exit(0)"))
  assert.ok(!passesWithout("console.log('skipped (no chromium)')\n  process.exit(77)"))
}

const files = new Set(fs.readdirSync(path.join(root, 'scripts')).filter((file) => /^check-.*\.(?:mjs|cjs|js|ts|sh)$/.test(file)))
const workflows = path.join(root, '../.github/workflows')
const flows = fs.readdirSync(path.join(root, 'scripts')).filter((file) => /-flows\.json$/.test(file))
const lookup = { files, npmScripts: JSON.parse(read('package.json')).scripts, source: (file) => read(`scripts/${file}`) }
const yamls = fs.readdirSync(workflows).map((file) => running(fs.readFileSync(path.join(workflows, file), 'utf8')))
const listed = (names) => names.flatMap((file) => JSON.parse(read(`scripts/${file}`)).map((check) => check.run))
const fast = read('scripts/ci-fast-checks.txt').replace(/^#.*$/gm, '')
const { found, switches, tests } = reached([...yamls, ...listed(flows), fast].join('\n'), lookup)

// Left out on request passes, so the same check has to run whole on pull requests. For a whole job or behind an npm script nobody would see the request.
const asked = reached(byRequest([...yamls, ...listed(flows), fast].join('\n')).asked, lookup).found
const whole = reached(byRequest([...yamls.filter((yaml) => /^ {2}pull_request:/m.test(yaml)), ...listed(['desktop-flows.json']), fast].join('\n')).whole, lookup).found
assert.deepEqual([...asked].filter((file) => !whole.has(file)).sort(), [], 'these checks run only with a part left out (FANOTES_SKIP_…=1): run them whole on pull requests too')
assert.deepEqual([...yamls, ...Object.values(lookup.npmScripts)].flatMap((text) => text.match(/\bFANOTES_\w*SKIP_\w+: .*/g) ?? []), [], 'leave a part out in the one command it is meant for, not for a whole step or job')
assert.deepEqual(Object.entries(lookup.npmScripts).filter(([, command]) => byRequest(command).asked).map(([name]) => name), [], 'an npm script that leaves a part out hides it from the workflow that calls it')

// A job without a browser that runs a check with a browser part whole: the check ends with 77 there, every time.
const jobs = fs.readdirSync(workflows).flatMap((file) => running(fs.readFileSync(path.join(workflows, file), 'utf8')).split(/^jobs:\s*$/m).at(-1).split(/^(?= {2}[\w-]+:\s*$)/m).map((job) => ({ job, name: `${file} ${job.trim().split(':')[0]}` })))
const needsBrowser = (source) => /existsSync\(chromium\)|browser-part\.mjs/.test(source)
const blind = jobs.filter(({ job }) => !/FANOTES_CHROMIUM|chromium-env/.test(job))
  .flatMap(({ job, name }) => [...reached(byRequest(job).whole, lookup).found].filter((file) => needsBrowser(read(`scripts/${file}`))).map((file) => `${name}: ${file}`)).sort()
assert.deepEqual(blind, [], 'these jobs have no browser for the browser part: set FANOTES_CHROMIUM and PLAYWRIGHT_CORE, or leave the part out with FANOTES_SKIP_BROWSER=1')

const byHand = JSON.parse(read('scripts/checks-by-hand.json'))
const forgotten = [...files].filter((file) => !found.has(file) && !byHand[file]).sort()
assert.deepEqual(forgotten, [], 'no workflow runs these checks: add each to ci-fast-checks.txt, desktop-flows.json, nightly-flows.json or a workflow, or to checks-by-hand.json with the reason')
for (const [file, reason] of Object.entries(byHand)) {
  assert.ok(files.has(file), `checks-by-hand.json names ${file}, which does not exist`)
  assert.ok(!found.has(file), `${file} runs in a workflow: take it out of checks-by-hand.json`)
  assert.ok(typeof reason === 'string' && reason.length > 15, `${file} needs a reason in checks-by-hand.json`)
}

// A check that runs only its small part unless a switch is set, and nobody sets it: green, and the app was never started.
const halves = [...found].filter((file) => file !== 'check-checks-run.mjs').flatMap((file) => partSwitches(read(`scripts/${file}`)).filter((name) => !switches.has(name)).map((name) => `${file} (${name})`)).sort()
assert.deepEqual(halves, [], 'no workflow sets the switch these checks need for their part in the app: run them with it too')

// A known fault of the app may wait only in the nightly list, with the commit it came with; there it stays red, and only a pull request goes on.
for (const file of flows) for (const { name, open } of JSON.parse(read(`scripts/${file}`))) {
  if (open === undefined) continue
  assert.equal(file, 'nightly-flows.json', `${name}: a check every pull request needs cannot be a known open item`)
  assert.match(open, /\b[0-9a-f]{9}\b.{20,}/u, `${name}: name the commit and what is wrong`)
}
{
  const known = { name: 'a', ok: false, skipped: false, open: 'x' }
  const names = (results, pullRequest) => verdict(results, pullRequest).failed.map((item) => item.name)
  assert.deepEqual(names([known], false), ['a'], 'the nightly run stays red')
  assert.deepEqual(names([known, { name: 'b', ok: false, skipped: false, open: '' }], true), ['b'], 'a pull request goes on past the known item only')
  assert.deepEqual(names([{ ...known, skipped: true }], true), ['a'], 'a skipped check guarded nothing')
}

const units = fs.readdirSync(path.join(root, 'electron'), { recursive: true }).map(String).filter((file) => /\.test\.[cm]js$/.test(file))
assert.deepEqual(units.filter((file) => !tests.has(path.basename(file))).sort(), [], 'no workflow runs these unit tests: add each to check:main-units or check:audit in package.json')

// A check that could not run guarded nothing: it exits with 77, which both runners and every workflow step count as not passed.
const quiet = ['.', 'lib'].flatMap((folder) => fs.readdirSync(path.join(root, 'scripts', folder)).map((file) => path.posix.join(folder, file)))
  .filter((file) => /\.[cm]js$/.test(file) && file !== 'check-checks-run.mjs' && passesWithout(read(`scripts/${file}`))).sort()
assert.deepEqual(quiet, [], 'these scripts pass although their browser or app is missing: use process.exit(77)')

// A test class whose @Test belongs to the other JUnit compiles and is never run: the core module runs JUnit 5, both apps JUnit 4.
const android = path.join(root, '../android')
const strangers = [['core', /^import org\.junit\.(?!jupiter|Assert\b|Assume\b)/m], ['app', /^import org\.junit\.jupiter/m], ['companion', /^import org\.junit\.jupiter/m]].flatMap(([module, wrong]) =>
  fs.readdirSync(path.join(android, module, 'src/test'), { recursive: true }).map(String)
    .filter((file) => file.endsWith('.kt') && wrong.test(fs.readFileSync(path.join(android, module, 'src/test', file), 'utf8')))
    .map((file) => `${module}: ${path.basename(file)}`))
assert.deepEqual(strangers, [], 'these tests are written for the other JUnit and never run (use kotlin.test)')
console.log(`checks run: ${found.size} of ${files.size} run in a workflow, ${Object.keys(byHand).length} by hand with a reason`)

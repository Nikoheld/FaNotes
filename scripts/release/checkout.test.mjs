import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'

const folder = new URL('../../.github/workflows/', import.meta.url)
const LIMITS = /^( *)env:\n(?:\1 +.*\n)*?\1 +GIT_HTTP_LOW_SPEED_LIMIT: '1000'\n\1 +GIT_HTTP_LOW_SPEED_TIME: '60'\n/mu

/** The checkouts of a workflow that would wait for a silent server until the job's own limit. */
const unprotected = (yaml) => {
  if (LIMITS.exec(yaml.split(/^jobs:$/mu)[0])?.[1] === '') return 0
  // A step reaches to the next line that is not indented deeper than its dash.
  const steps = [...yaml.matchAll(/^( *)- (?:.*\n)(?:\1 +.*\n|\n)*/gmu)].map(([step]) => step).filter((step) => /^ *(?:- )?uses: actions\/checkout@/mu.test(step))
  return steps.filter((step) => !LIMITS.test(step)).length
}

test('the guard sees a checkout without the limits', () => {
  const env = "env:\n  GIT_HTTP_LOW_SPEED_LIMIT: '1000'\n  GIT_HTTP_LOW_SPEED_TIME: '60'\n"
  const step = '      - uses: actions/checkout@v5\n'
  const jobs = `jobs:\n  a:\n    steps:\n${step}      - run: x\n`
  const own = `${step}${env.replace(/^/gmu, '        ').trimEnd()}\n`
  assert.equal(unprotected(jobs), 1)
  assert.equal(unprotected(env + jobs), 0)
  assert.equal(unprotected(jobs.replace(step, own)), 0)
  assert.equal(unprotected(jobs.replace(step, own + step)), 1, 'one of two')
  assert.equal(unprotected(jobs.replace('- run: x\n', `- run: x\n${env.replace(/^/gmu, '        ').trimEnd()}\n`)), 1, 'the limits of another step do not count')
})

// Twice on 28 December 2026 a fetch got no answer, and the job stood until its limit without running a test.
// git ends such a fetch after GIT_HTTP_LOW_SPEED_TIME, and actions/checkout tries it twice more. Nothing else repeats.
for (const file of fs.readdirSync(folder).filter((name) => /\.ya?ml$/u.test(name))) {
  test(`${file}: a checkout does not wait for a silent server`, () => {
    assert.equal(unprotected(fs.readFileSync(new URL(file, folder), 'utf8')), 0, "add GIT_HTTP_LOW_SPEED_LIMIT: '1000' and GIT_HTTP_LOW_SPEED_TIME: '60' to the workflow's env")
  })
}

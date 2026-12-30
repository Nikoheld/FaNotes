// The cases of docs/FANOTE_FORMAT.md 11.3 as the desktop and web apps answer them: the list shared with the tablet, with what
// scripts/fixtures/famd-owner-cases-desktop.json overrides and adds. When the tablet has the same rule, that file goes into the shared one.
import fs from 'node:fs'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'

export function readFamdOwnerCases(root) {
  const read = (name) => JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', name), 'utf8'))
  const shared = read('famd-owner-cases.json'), own = read('famd-owner-cases-desktop.json')
  const bad = (what) => { throw new Error(`famd-owner-cases-desktop.json: ${what}`) }
  if (Object.keys(own).some((key) => !['about', 'overrides', 'adds'].includes(key))) bad('an unknown part')
  for (const [name, row] of Object.entries(own.overrides.outcomes)) if (!shared.outcomes[name] || isDeepStrictEqual(shared.outcomes[name], row)) bad(`"${name}" overrides nothing`)
  for (const name of Object.keys(own.adds.outcomes)) if (shared.outcomes[name]) bad(`the outcome "${name}" is in the shared list`)
  for (const [name, expect] of Object.entries(own.overrides.cases)) {
    const entry = shared.cases.find((one) => one.name === name)
    if (!entry || isDeepStrictEqual(entry.expect, expect)) bad(`"${name}" overrides nothing`)
  }
  return {
    ...shared,
    outcomes: { ...shared.outcomes, ...own.overrides.outcomes, ...own.adds.outcomes },
    cases: [...shared.cases.map((entry) => (own.overrides.cases[entry.name] ? { ...entry, expect: own.overrides.cases[entry.name] } : entry)), ...own.adds.cases],
  }
}

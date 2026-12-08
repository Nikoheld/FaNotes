#!/usr/bin/env node
// Fake gh: CI state from FAKE_GH_CI (pass | fail | pending, default pass); records merges.
import fs from 'node:fs'
import path from 'node:path'
const a = process.argv.slice(2)
// Like gh 2.46 on the build host: `pr view --json statusCheckRollup` (no `pr checks --json`).
if (a[0] === 'pr' && a[1] === 'view' && a.some((x) => x.includes('statusCheckRollup'))) {
  // The request's PR lives on request/<worktree name>; FAKE_GH_FOREIGN_PR names a PR from somewhere else.
  // FAKE_GH_VIEW_FAIL_FILE: while that file exists `gh pr view` fails like a timeout; FAKE_GH_VIEW_FAIL_COUNT_FILE holds
  // how many more calls fail. FAKE_GH_PR_STATE overrides the PR state (default OPEN).
  const failCount = process.env.FAKE_GH_VIEW_FAIL_COUNT_FILE
  if (failCount && fs.existsSync(failCount)) {
    const left = Number(fs.readFileSync(failCount, 'utf8')) || 0
    if (left > 0) { fs.writeFileSync(failCount, String(left - 1)); process.exit(1) }
  }
  const foreign = a[2] === process.env.FAKE_GH_FOREIGN_PR
  const b = process.env.FAKE_GH_CI || 'pass'
  const run = b === 'pending' ? { status: 'IN_PROGRESS', conclusion: '' } : { status: 'COMPLETED', conclusion: b === 'pass' ? 'SUCCESS' : 'FAILURE' }
  // FAKE_GH_CONFLICT_FILE: while that file exists the PR reports CONFLICTING.
  const conflict = process.env.FAKE_GH_CONFLICT_FILE && fs.existsSync(process.env.FAKE_GH_CONFLICT_FILE)
  process.stdout.write(JSON.stringify({
    mergeable: conflict ? 'CONFLICTING' : 'MERGEABLE',
    headRefName: foreign ? 'someone-elses-branch' : `request/${path.basename(process.cwd())}`,
    headRefOid: 'abc123def456',
    baseRefName: 'main',
    state: process.env.FAKE_GH_PR_STATE || 'OPEN',
    statusCheckRollup: [{ __typename: 'CheckRun', name: 'build', ...run }],
  }))
  process.exit(0)
}
if (a[0] === 'pr' && a[1] === 'list') { process.stdout.write('[]'); process.exit(0) }
if (a[0] === 'pr' && a[1] === 'merge') {
  fs.appendFileSync(process.env.FAKE_GH_LOG, a.join(' ') + '\n')
  // A PR that is already merged cannot be merged again.
  process.exit(process.env.FAKE_GH_PR_STATE === 'MERGED' ? 1 : 0)
}
process.exit(1)

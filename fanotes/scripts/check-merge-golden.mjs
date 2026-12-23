// The golden merge cases the Android tests read (scripts/fixtures/merge-golden.json, fanote-merge-golden.json, text-box-merge-golden.json) are
// generated from the desktop merge code. They must match what the code gives now: otherwise the Android port is
// being compared against a stale answer. Fix: node scripts/gen-merge-golden.mjs
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('./gen-merge-golden.mjs', import.meta.url))
const run = spawnSync(process.execPath, [script, '--check'], { encoding: 'utf8' })
process.stdout.write(run.stdout)
process.stderr.write(run.stderr)
process.exit(run.status ?? 1)

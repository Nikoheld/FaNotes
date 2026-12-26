// dist/version.json: which commit this build is, shown by /api/v1/kanti-web/health.
import { writeFileSync } from 'node:fs'
import { buildCommit } from './build-commit.mjs'

writeFileSync(new URL('../dist/version.json', import.meta.url), `${JSON.stringify({ commit: buildCommit(), builtAt: new Date().toISOString() })}\n`)

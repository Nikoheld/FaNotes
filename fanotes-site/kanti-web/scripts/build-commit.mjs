// The commit a build is made from: in dist/version.json (shown by /health) and in the page itself.
import { execFileSync } from 'node:child_process'

export const buildCommit = () => {
  if (process.env.KANTI_WEB_COMMIT) return process.env.KANTI_WEB_COMMIT.slice(0, 40)
  try { return execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim().slice(0, 40) } catch { return '' }
}

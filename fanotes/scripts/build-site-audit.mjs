// Puts the server audit (fanotes-site/scripts/site-audit.mjs) together for an installation: its own files and, in
// audit-lib/, the modules of the desktop audit it uses, copied as they are.
//   node scripts/build-site-audit.mjs --out <directory>      the directory then goes over /opt/fanotes-site
import { cpSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { LIBRARY } from '../../fanotes-site/site-audit/manifest.mjs'

const app = dirname(dirname(fileURLToPath(import.meta.url)))

export const buildSiteAudit = (out) => {
  const site = join(app, '..', 'fanotes-site')
  const put = (from, to) => { mkdirSync(dirname(join(out, to)), { recursive: true }); cpSync(from, join(out, to)) }
  put(join(site, 'scripts', 'site-audit.mjs'), 'scripts/site-audit.mjs')
  for (const name of readdirSync(join(site, 'site-audit')).filter((name) => name.endsWith('.mjs'))) put(join(site, 'site-audit', name), `site-audit/${name}`)
  for (const name of LIBRARY) put(join(app, 'electron', name), `audit-lib/${name}`)
  return out
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const at = process.argv.indexOf('--out')
  if (at < 0 || !process.argv[at + 1]) { process.stderr.write('usage: build-site-audit.mjs --out <directory>\n'); process.exit(2) }
  process.stdout.write(`${buildSiteAudit(resolve(process.argv[at + 1]))}\n`)
}

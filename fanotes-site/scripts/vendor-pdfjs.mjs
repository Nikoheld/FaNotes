// Copies pdf.js (Apache-2.0, Mozilla) into fanotes-site/public/vendor/pdfjs/ for the share page, which paints the
// PDF of a shared PDF note. The version is the one the desktop app ships (fanotes/package-lock.json), so the share
// page and the app read PDFs the same way. The site keeps running without node_modules.
//   node fanotes-site/scripts/vendor-pdfjs.mjs            copy the files
//   node fanotes-site/scripts/vendor-pdfjs.mjs --check    fail when the copy is not the lock's version
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const site = fileURLToPath(new URL('..', import.meta.url))
const app = join(site, '..', 'fanotes')
const target = join(site, 'public', 'vendor', 'pdfjs')
const lock = JSON.parse(readFileSync(join(app, 'package-lock.json'), 'utf8'))
const version = lock.packages?.['node_modules/pdfjs-dist']?.version
if (!version) throw new Error('pdfjs-dist is missing from fanotes/package-lock.json')
const files = ['pdf.min.mjs', 'pdf.worker.min.mjs']

if (process.argv.includes('--check')) {
  const stamp = existsSync(join(target, 'VERSION')) ? readFileSync(join(target, 'VERSION'), 'utf8').trim() : ''
  const missing = files.filter((name) => !existsSync(join(target, name)))
  if (stamp !== `pdfjs-dist ${version}` || missing.length) {
    console.error(`public/vendor/pdfjs is not pdfjs-dist ${version}${missing.length ? ` (missing ${missing.join(', ')})` : ''}; run node fanotes-site/scripts/vendor-pdfjs.mjs`)
    process.exit(1)
  }
  console.log(`public/vendor/pdfjs matches pdfjs-dist ${version}`)
  process.exit(0)
}

const source = join(app, 'node_modules', 'pdfjs-dist')
mkdirSync(target, { recursive: true })
for (const name of files) copyFileSync(join(source, 'build', name), join(target, name))
copyFileSync(join(source, 'LICENSE'), join(target, 'LICENSE'))
writeFileSync(join(target, 'VERSION'), `pdfjs-dist ${version}\n`)
console.log(`copied pdfjs-dist ${version} to ${target}`)

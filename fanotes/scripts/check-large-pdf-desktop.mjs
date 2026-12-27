// Real Electron check for large PDF notes: a PDF above the old 96 MB cap opens and renders, one above the
// 512 MB cap shows a readable message. Synthetic files in a temp vault only.
// Needs `vite build` (dist/), xvfb-run, playwright-core. FANOTES_LARGE_PDF_SHOTS=<dir> saves screenshots.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skip = (why) => { console.log(`large-pdf-desktop: skipped (${why})`); process.exit(77) }
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, stop, sleep, dismissNotices, openFile, waitPdfRendered } = flow
const shots = process.env.FANOTES_LARGE_PDF_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

const MB = 1024 * 1024

/** A one-page PDF made large by an unused stream object, written in chunks. */
const writeLargePdf = (file, paddingBytes) => {
  const handle = fs.openSync(file, 'w')
  let length = 0
  const write = (data) => { const buffer = Buffer.from(data); fs.writeSync(handle, buffer); length += buffer.length }
  const offsets = []
  const object = (body) => { offsets.push(length); write(`${offsets.length} 0 obj\n${body}\nendobj\n`) }
  const text = 'BT /F1 24 Tf 40 700 Td (Grosses Buch) Tj ET'
  write('%PDF-1.4\n')
  object('<< /Type /Catalog /Pages 2 0 R >>')
  object('<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
  object('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>')
  object(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`)
  object('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  offsets.push(length)
  write(`6 0 obj\n<< /Length ${paddingBytes} >>\nstream\n`)
  const chunk = Buffer.alloc(MB, 0x20)
  for (let left = paddingBytes; left > 0; left -= chunk.length) write(chunk.subarray(0, Math.min(left, chunk.length)))
  write('\nendstream\nendobj\n')
  const xref = length
  write(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`)
  write(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
  fs.closeSync(handle)
}

const profile = createProfile('large-pdf-', {})
writeLargePdf(path.join(profile.vault, 'Grossbuch.pdf'), 140 * MB)
writeLargePdf(path.join(profile.vault, 'Riesig.pdf'), 513 * MB)
const app = launch(profile)
let browser
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await sleep(1000)
  await dismissNotices(page)

  await openFile(page, 'Grossbuch')
  await waitPdfRendered(page, 1)
  await sleep(800)
  assert.equal(await page.locator('.pdf-note-error').count(), 0, 'no error for a 140 MB PDF')
  if (shots) await page.screenshot({ path: path.join(shots, 'large-pdf-open.png') })
  console.log('PASS a 140 MB PDF note opens and renders')

  await openFile(page, 'Riesig')
  const error = page.locator('.pdf-note-error')
  await error.waitFor({ state: 'visible', timeout: 30_000 })
  const message = await error.innerText()
  assert.match(message, /Das PDF ist größer als 512 MB und kann nicht geöffnet werden\./u)
  assert.doesNotMatch(message, /remote method|read-asset-bytes/u, 'no technical IPC text')
  if (shots) await page.screenshot({ path: path.join(shots, 'large-pdf-too-large.png') })
  console.log('PASS a PDF above 512 MB shows a readable message')
} finally {
  await stop(app, browser)
  profile.dispose()
}

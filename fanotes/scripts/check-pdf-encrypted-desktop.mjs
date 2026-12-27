// Real Electron check for a password protected PDF note: a refused password is said out loud (the form used to
// stay as it was, without a word), the right one opens the pages, and exporting the note with the default options
// (annotations on) hands out the file as it is instead of failing when there is nothing to add.
// The fixture is a 2 page PDF encrypted with AES-256 (user password "user1"), embedded so no qpdf is needed.
// Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { captureDownload, connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, root, sleep, stop, waitPdfRendered } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`pdf-encrypted-desktop: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }

const ENCRYPTED = Buffer.from('JVBERi0xLjcKJb/3ov4KMSAwIG9iago8PCAvRXh0ZW5zaW9ucyA8PCAvQURCRSA8PCAvQmFzZVZlcnNpb24gLzEuNyAvRXh0ZW5zaW9uTGV2ZWwgOCA+PiA+PiAvUGFnZXMgMiAwIFIgL1R5cGUgL0NhdGFsb2cgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL0NvdW50IDIgL0tpZHMgWyAzIDAgUiA0IDAgUiBdIC9UeXBlIC9QYWdlcyA+PgplbmRvYmoKMyAwIG9iago8PCAvQ29udGVudHMgNSAwIFIgL01lZGlhQm94IFsgMCAwIDMwMCAyMDAgXSAvUGFyZW50IDIgMCBSIC9SZXNvdXJjZXMgPDwgL0ZvbnQgPDwgL0YxIDYgMCBSID4+ID4+IC9UeXBlIC9QYWdlID4+CmVuZG9iago0IDAgb2JqCjw8IC9Db250ZW50cyA3IDAgUiAvTWVkaWFCb3ggWyAwIDAgMzAwIDIwMCBdIC9QYXJlbnQgMiAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNiAwIFIgPj4gPj4gL1R5cGUgL1BhZ2UgPj4KZW5kb2JqCjUgMCBvYmoKPDwgL0xlbmd0aCA2NCAvRmlsdGVyIC9GbGF0ZURlY29kZSA+PgpzdHJlYW0K2nUb+bFq+LypPBhxoFDe0MffIqLZuNYtpgLUcD+p36OMz4Vt7i3nd3TQYOTEsLAiga6UtF6il3zSUrgNXIOxU2VuZHN0cmVhbQplbmRvYmoKNiAwIG9iago8PCAvQmFzZUZvbnQgL0hlbHZldGljYSAvU3VidHlwZSAvVHlwZTEgL1R5cGUgL0ZvbnQgPj4KZW5kb2JqCjcgMCBvYmoKPDwgL0xlbmd0aCA2NCAvRmlsdGVyIC9GbGF0ZURlY29kZSA+PgpzdHJlYW0K1io5fSV9wMGWn5CVGG1EltS8zumymcSWfN3VCK3MXaD2sKgO45N8FVIG5+XzkZT+wq6eJt6F2Jnpb30PCOpMbGVuZHN0cmVhbQplbmRvYmoKOCAwIG9iago8PCAvQ0YgPDwgL1N0ZENGIDw8IC9BdXRoRXZlbnQgL0RvY09wZW4gL0NGTSAvQUVTVjMgL0xlbmd0aCAzMiA+PiA+PiAvRmlsdGVyIC9TdGFuZGFyZCAvTGVuZ3RoIDI1NiAvTyA8YjAwMjNmZDRjZDY4MTVmNGMwY2U0NGZjNjA5NTAwMmMzNDIwMmZiYjc5MjcyODc2ZjllODUyMTQ0ZTMxYzUwODcxOTg5Nzk1MTMzYmQyMDIwZjg3MTljMTk3MDIwNDZhPiAvT0UgPGY0ZjI2Yzc5ZDhjM2FjMWNlOTZlZTEwMDk4Zjc3MmJmYWI5NmY3NDNmN2M2Njg5MTA0MWY2NGFlZDVkNDU2Yjk+IC9QIC00IC9QZXJtcyA8NWRjNTEzODkyOTZlMDAwZTFhOGI2YWFmZjFlNTdkZjM+IC9SIDYgL1N0bUYgL1N0ZENGIC9TdHJGIC9TdGRDRiAvVSA8MDUxMzZkZWQwYTY5NjRkNDYxNWU3ZmQ4ZDJmN2Q0ZjlkY2Y3NjVkZGVhZmIwMjFjOTEwZmI2OWExZTY3NGQwNGQ4MGIyZDdjMGJjNTcxMDllY2EwZTliNDBiYzE3NmVkPiAvVUUgPDU4NjQ4NDZhM2RmODc5NGVmMGViYzY5NzdiNTA5ZDFlZjRlNjYyYzM0NDhmZGNlZjUwY2NlYzU2OTg5MDNiMWY+IC9WIDUgPj4KZW5kb2JqCnhyZWYKMCA5CjAwMDAwMDAwMDAgNjU1MzUgZiAKMDAwMDAwMDAxNSAwMDAwMCBuIAowMDAwMDAwMTMwIDAwMDAwIG4gCjAwMDAwMDAxOTUgMDAwMDAgbiAKMDAwMDAwMDMyMyAwMDAwMCBuIAowMDAwMDAwNDUxIDAwMDAwIG4gCjAwMDAwMDA1ODUgMDAwMDAgbiAKMDAwMDAwMDY1NSAwMDAwMCBuIAowMDAwMDAwNzg5IDAwMDAwIG4gCnRyYWlsZXIgPDwgL1Jvb3QgMSAwIFIgL1NpemUgOSAvSUQgWzxkZTBhZmY5NWY5YzA2MDdiNjE2MmZkYWZjNjc2NTdkYj48ZGUwYWZmOTVmOWMwNjA3YjYxNjJmZGFmYzY3NjU3ZGI+XSAvRW5jcnlwdCA4IDAgUiA+PgpzdGFydHhyZWYKMTMzNgolJUVPRgo=', 'base64')
const { ok, failed } = createReporter()
const profile = createProfile('pdf-encrypted-')
fs.writeFileSync(path.join(profile.vault, 'Geschuetzt.pdf'), ENCRYPTED)
fs.writeFileSync(path.join(profile.vault, 'Zweite.pdf'), ENCRYPTED)
const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  await openFile(page, 'Geschuetzt')
  await page.waitForSelector('.pdf-note-password', { timeout: 30_000 })
  ok('a protected PDF asks for its password', true)
  ok('no complaint before a password was tried', await page.locator('.pdf-note-password-error').count() === 0)
  await page.fill('.pdf-note-password input', 'falsch')
  await page.click('.pdf-note-password button')
  await page.waitForSelector('.pdf-note-password-error', { timeout: 15_000 }).catch(() => {})
  ok('a refused password is said out loud and the form stays', await page.locator('.pdf-note-password-error').count() === 1 && await page.locator('.pdf-note-password input').count() === 1)
  await page.fill('.pdf-note-password input', 'user1')
  await page.click('.pdf-note-password button')
  await waitPdfRendered(page, 1)
  ok('the right password opens the pages', await page.locator('.pdf-note-password').count() === 0)
  await sleep(1500)
  // The password belongs to the note it was typed for. Another protected note, opened in the same viewer, asks
  // for its own and does not start with a "wrong password" from the first note's.
  await openFile(page, 'Zweite')
  await page.waitForSelector('.pdf-note-password', { timeout: 30_000 }).catch(() => {})
  await sleep(1000)
  ok('another protected PDF asks for its own password', await page.locator('.pdf-note-password').count() === 1)
  ok('and does not call the first one\'s password wrong', await page.locator('.pdf-note-password-error').count() === 0)
  await openFile(page, 'Geschuetzt')
  await sleep(2500)
  if (await page.locator('.pdf-note-password').count() > 0) {
    await page.fill('.pdf-note-password input', 'user1')
    await page.click('.pdf-note-password button')
  }
  await waitPdfRendered(page, 1)
  await sleep(1000)
  await page.locator('button[aria-label="Weitere Notizaktionen"]').first().click()
  await page.locator('[role=menuitem][aria-label="Exportieren …"]').click()
  const dialog = page.locator('.note-export-dialog')
  await dialog.waitFor({ state: 'visible', timeout: 15_000 })
  await dialog.locator('[data-format="pdf"]').click()
  const file = await captureDownload(page, profile, () => dialog.locator('.primary-button').click()).catch((error) => String(error).slice(0, 100))
  ok('the default export of a protected PDF without marks downloads the file', typeof file === 'string' && fs.existsSync(file) && fs.readFileSync(file).equals(ENCRYPTED), String(file))
} finally {
  await stop(app, browser)
  profile.dispose()
}
const bad = failed()
console.log(bad ? `pdf-encrypted-desktop: ${bad} failed` : 'pdf-encrypted-desktop: ok')
process.exit(bad ? 1 : 0)

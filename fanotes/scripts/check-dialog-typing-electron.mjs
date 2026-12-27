/**
 * Real keys in the real desktop app:
 *  - a dialog opened from the command palette takes what is typed next. Before, the ✕ had the focus: of "Milch und Brot"
 *    the first word was lost, the space closed the dialog and the rest went into the open note,
 *  - an Enter that is still held down when such a dialog opens files or inserts nothing,
 *  - a dialog that is not made for typing (settings; backups, which has a text field further down) keeps the focus
 *    on its first control, with a mouse and by touch,
 *  - Ctrl+F right after opening a PDF from the file list opens the search of the PDF, and only there.
 * Needs a build (dist/), xvfb-run and playwright-core. FANOTES_LOOK_SHOTS=dir keeps the pictures.
 */
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, makePdf, sleep, stop, waitPdfRendered } from './lib/desktop-flow.mjs'

const shots = process.env.FANOTES_LOOK_SHOTS
const profile = createProfile('fanotes-dialog-typing-')
const FOX = '# Fuchs\n\nEin Satz.\n'
fs.writeFileSync(path.join(profile.vault, 'Fuchs.md'), FOX)
fs.writeFileSync(path.join(profile.vault, 'Hase.md'), '# Hase\n\nEin anderer Satz.\n')
fs.writeFileSync(path.join(profile.vault, 'Blatt.pdf'), makePdf(['[0 0 595 842]']))
fs.mkdirSync(path.join(profile.vault, 'Deutsch'), { recursive: true })
const { ok: check, failed, count } = createReporter()
const app = launch(profile)
let browser
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  page.setDefaultTimeout(8000)
  await dismissNotices(page)
  const shot = async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `${name.replace(/\W+/gu, '-')}.png`) }) } }
  const noteText = () => page.locator('.cm-content').first().innerText()
  const command = async (name) => {
    await page.keyboard.press('Control+p')
    await page.locator('.command-palette input').waitFor()
    await page.keyboard.type(name)
    await sleep(300)
  }
  // Quick capture stays open on Escape while something is typed in it.
  const leave = async () => { const cancel = page.locator('.quick-capture button', { hasText: 'Abbrechen' }); if (await cancel.count()) await cancel.click(); await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await sleep(300) }
  await page.locator('.file-tree__row', { hasText: 'Fuchs' }).first().dblclick()
  await page.locator('.cm-content').waitFor()
  await sleep(500)
  const before = await noteText()

  const typeInto = async (label, name, dialog, words) => {
    await command(name)
    await page.keyboard.press('Enter')
    await page.locator(dialog).waitFor()
    await sleep(300)
    await page.keyboard.type(words)
    await sleep(200)
    const value = await page.evaluate((selector) => document.querySelector(`${selector} textarea, ${selector} input[type="search"]`)?.value ?? null, dialog)
    await shot(label)
    check(`${label}: the words typed after opening are in its field`, value === words, JSON.stringify(value))
    await leave()
    const now = await noteText()
    check(`${label}: nothing of it went into the open note`, now === before, JSON.stringify(now.slice(0, 60)))
  }
  await typeInto('Schnellerfassung', 'Schnellerfassung', '.quick-capture', 'Milch und Brot')
  await typeInto('Notiz verschieben', 'Notiz verschieben', '.move-to-dialog', 'Deutsch')
  await typeInto('Notiz einfügen', 'Notiz in Notiz einfügen', '.insert-note-dialog', 'Hase')

  for (const [name, dialog] of [['Notiz verschieben', '.move-to-dialog'], ['Notiz in Notiz einfügen', '.insert-note-dialog']]) {
    await command(name)
    await page.keyboard.down('Enter')
    await page.locator(dialog).waitFor()
    for (let i = 0; i < 6; i += 1) { await page.keyboard.down('Enter'); await sleep(60) }
    await page.keyboard.up('Enter')
    await sleep(700)
    const open = await page.locator(dialog).count()
    check(`${name}: a held Enter opens the dialog and does nothing more`, open === 1 && fs.existsSync(path.join(profile.vault, 'Fuchs.md')) && await noteText() === before, `open ${open}`)
    await leave()
  }

  const focusIn = (dialog) => page.evaluate((selector) => {
    const node = document.activeElement
    const first = [...document.querySelector(selector).querySelectorAll('a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled])')]
      .find((item) => item.getClientRects().length > 0 && getComputedStyle(item).visibility !== 'hidden')
    return { inside: Boolean(node?.closest(selector)), first: node === first, what: `${node?.tagName} ${node?.getAttribute('aria-label') ?? node?.textContent?.slice(0, 30)}` }
  }, dialog)
  const calm = async (how) => {
    for (const [name, open, dialog] of [
      ['settings', () => page.keyboard.press('Control+,'), '.settings-modal'],
      ['versions', async () => { await command('Versionsverlauf'); await page.keyboard.press('Enter') }, '.backup-browser'],
    ]) {
      await open()
      const box = page.locator(dialog).last()
      await box.waitFor()
      await sleep(500)
      const state = await focusIn(dialog)
      check(`${how}: ${name} opens with the focus on its first control, as before`, state.inside && state.first, JSON.stringify(state))
      await leave()
    }
  }
  await calm('mouse')
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'pointer', value: 'coarse' }, { name: 'any-pointer', value: 'coarse' }, { name: 'hover', value: 'none' }] })
  check('the window counts as a touch device', await page.evaluate(() => matchMedia('(pointer: coarse)').matches))
  await calm('touch')
  await cdp.send('Emulation.setEmulatedMedia', { features: [] })
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false })

  await page.locator('.file-tree__row', { hasText: 'Blatt' }).first().click()
  await waitPdfRendered(page)
  await sleep(500)
  await page.keyboard.press('Control+f')
  await page.keyboard.type('Seite')
  const found = await page.locator('.fanotes-find__field input').first().inputValue({ timeout: 3000 }).catch(() => null)
  await shot('PDF-Suche')
  check('Ctrl+F after opening a PDF from the list searches in the PDF', found === 'Seite', JSON.stringify(found))
  await leave()
  check('the note file is unchanged', fs.readFileSync(path.join(profile.vault, 'Fuchs.md'), 'utf8') === FOX)
} finally {
  await stop(app, browser)
  profile.dispose()
}
if (failed()) { console.error(`${failed()} of ${count()} checks failed`); process.exit(1) }
console.log(`ok: ${count()} checks`)

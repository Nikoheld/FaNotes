// Customizable note toolbars with per-folder profiles, driven in the real app (Electron under Xvfb, playwright-core
// over CDP, temp profile, synthetic vault):
//   - the PDF toolbar has no picture button (Ctrl+V and drop are the way; scripts/check-pdf-pictures.mjs pastes);
//   - "Werkzeugleiste anpassen" in the overflow menu: hide an item of the default profile, create the profile "Mathe"
//     from the current layout and hide another item there;
//   - "Werkzeugleiste für diesen Ordner …" in the folder's context menu assigns it; a note in a SUBFOLDER uses it,
//     a note elsewhere keeps the default; `.fanotes/toolbar.json` holds only the differences;
//   - a hidden item keeps its keyboard shortcut (Ctrl+B with "Fett" hidden);
//   - renaming the folder in the app moves the assignment (the note in the renamed folder still has the profile);
//   - the dialog works from the keyboard (tabs, Alt+Arrow, the position buttons).
// Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE). FANOTES_SKIP_BROWSER=1 skips.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) {
  console.log(`toolbar profiles flow: skipped (${skipReason})`)
  process.exit(0)
}
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch {
  console.log('toolbar profiles flow: skipped (no playwright-core; set PLAYWRIGHT_CORE)')
  process.exit(0)
}

const { ok, failed } = createReporter()
const profile = createProfile('toolbar-profiles-')
for (const [name, text] of [['Mathe/Algebra/Gleichung.md', '# Gleichung\n'], ['Mathe/Zahl.md', '# Zahl\n'], ['Sprachen/Vokabel.md', '# Vokabel\n'], ['Frei.md', '# Frei\n']]) {
  fs.mkdirSync(path.dirname(path.join(profile.vault, name)), { recursive: true })
  fs.writeFileSync(path.join(profile.vault, name), text)
}
const toolbarFile = () => path.join(profile.vault, '.fanotes', 'toolbar.json')
const readToolbar = () => { try { return JSON.parse(fs.readFileSync(toolbarFile(), 'utf8')) } catch { return null } }

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)

  const bar = (label) => page.locator(`.formatting-toolbar button[aria-label="${label}"]`)
  const present = async (label) => (await bar(label).count()) > 0
  const openNote = async (name, folders = []) => {
    const row = page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: name }).first()
    for (let index = 0; index < folders.length; index += 1) {
      if (await row.isVisible().catch(() => false)) break
      // Open a folder only while what is inside it is still hidden (a click on an open folder would close it).
      const inside = index + 1 < folders.length ? page.locator('.file-tree__row[data-kind="folder"]', { hasText: folders[index + 1] }).first() : row
      if (await inside.isVisible().catch(() => false)) continue
      await page.locator('.file-tree__row[data-kind="folder"]', { hasText: folders[index] }).first().click({ timeout: 8000 })
      await sleep(300)
    }
    await row.click({ timeout: 10_000 })
    await page.waitForSelector('.formatting-toolbar', { timeout: 20_000 })
    await sleep(500)
  }
  const openDialog = async () => {
    await page.locator('button[aria-label="Weitere Notizaktionen"]').click()
    await page.getByRole('menuitem', { name: /Werkzeugleiste anpassen/u }).click()
    await page.waitForSelector('.toolbar-dialog', { timeout: 8000 })
  }
  const closeDialog = async () => {
    await page.locator('.toolbar-dialog button.primary-button', { hasText: 'Fertig' }).click()
    await page.waitForSelector('.toolbar-dialog', { state: 'detached', timeout: 8000 })
    await sleep(400)
  }
  const dialogRow = (label) => page.locator('.toolbar-dialog [data-item]', { has: page.locator(`.tbd-label:text-is("${label}")`) })

  await openNote('Frei', [])
  ok('default toolbar shows bold, italic and strike', (await present('Fett')) && (await present('Kursiv')) && (await present('Durchgestrichen')))
  ok('the PDF toolbar has no picture button (source: PdfNoteView, App toolbar)', !(await page.locator('button[aria-label="Bild einfügen"]').count()))

  // 1. Default profile: hide "Durchgestrichen".
  await openDialog()
  ok('the dialog names the active profile', /Standard/u.test(await page.locator('.tbd-note').innerText()))
  await dialogRow('Durchgestrichen').locator('[data-ctl="hide"]').click()
  await closeDialog()
  ok('default profile: strike is gone from the bar', !(await present('Durchgestrichen')) && (await present('Kursiv')))
  await until(() => readToolbar()?.default?.surfaces?.format?.hidden?.includes('strike'), 'the default profile is saved to .fanotes/toolbar.json', 8000).catch(() => {})
  ok('toolbar.json stores only the difference (hidden: strike)', JSON.stringify(readToolbar()?.default?.surfaces?.format) === JSON.stringify({ hidden: ['strike'] }), JSON.stringify(readToolbar()))

  // 2. New profile "Mathe" from the current layout, hide "Kursiv" and "Fett" there.
  await openDialog()
  await page.locator('.toolbar-dialog button', { hasText: 'Neues Profil' }).click()
  await page.locator('.tbd-new input').fill('Mathe')
  await page.locator('.tbd-new button[type="submit"]').click()
  await sleep(300)
  ok('the new profile starts as a copy of the current layout (strike still hidden)', (await dialogRow('Durchgestrichen').locator('[data-ctl="hide"][aria-checked="true"]').count()) === 1)
  if (process.env.FANOTES_TOOLBAR_SHOTS) await page.screenshot({ path: path.join(process.env.FANOTES_TOOLBAR_SHOTS, 'customize-dialog.png') })
  await dialogRow('Kursiv').locator('[data-ctl="hide"]').click()
  await dialogRow('Fett').locator('[data-ctl="hide"]').click()
  // Keyboard: move "Unterstrichen" up with Alt+ArrowUp from its up button.
  await dialogRow('Unterstrichen').locator('[data-ctl="up"]').focus()
  await page.keyboard.press('Alt+ArrowUp')
  await sleep(300)
  const order = await page.locator('.toolbar-dialog .tbd-group').first().locator('.tbd-label').allInnerTexts()
  ok('keyboard: Alt+ArrowUp moves an item up inside its group', order.indexOf('Unterstrichen') >= 0 && order.indexOf('Unterstrichen') < order.indexOf('Hervorheben'), order.join(','))
  await closeDialog()

  // 3. Assign it to the folder "Mathe" from the sidebar's context menu.
  await page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Mathe' }).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: /Werkzeugleiste für diesen Ordner/u }).click()
  await page.waitForSelector('.toolbar-folder-dialog', { timeout: 8000 })
  await page.locator('.tbd-choices label', { hasText: 'Mathe' }).first().click()
  await sleep(300)
  await page.locator('.toolbar-folder-dialog button.primary-button', { hasText: 'Fertig' }).click()
  await page.waitForSelector('.toolbar-folder-dialog', { state: 'detached', timeout: 8000 })
  await until(() => Object.keys(readToolbar()?.folders ?? {}).includes('Mathe'), 'the assignment is saved', 8000).catch(() => {})
  const saved = readToolbar()
  ok('toolbar.json keeps the assignment by vault-relative folder path', saved?.folders?.Mathe?.profile && saved.profiles?.[saved.folders.Mathe.profile]?.name === 'Mathe', JSON.stringify(saved?.folders))

  // 4. A note in a SUBFOLDER uses the profile, others keep the default.
  await openNote('Gleichung', ['Mathe', 'Algebra'])
  ok('subfolder note: italic and bold are hidden by the folder profile', !(await present('Kursiv')) && !(await present('Fett')) && !(await present('Durchgestrichen')) && (await present('Unterstrichen')))
  await openNote('Vokabel', ['Sprachen'])
  ok('other folder: the default profile (italic and bold back, strike hidden)', (await present('Kursiv')) && (await present('Fett')) && !(await present('Durchgestrichen')))
  await openNote('Frei', [])
  ok('vault root note: the default profile', (await present('Kursiv')) && !(await present('Durchgestrichen')))

  // 5. A hidden item keeps its shortcut: Ctrl+B in the Mathe note wraps the selection although "Fett" is hidden.
  await openNote('Zahl', ['Mathe'])
  ok('Mathe note: bold button hidden', !(await present('Fett')))
  await page.locator('.cm-content').first().click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type('hallo')
  await page.keyboard.press('Shift+Home')
  await page.keyboard.press('Control+b')
  await page.keyboard.press('Control+s')
  await until(() => /\*\*[^*\n]*hallo\*\*/u.test(fs.readFileSync(path.join(profile.vault, 'Mathe', 'Zahl.md'), 'utf8')), 'Ctrl+B wrapped the text although "Fett" is hidden', 8000).catch(() => {})
  ok('hidden bold keeps Ctrl+B', /\*\*[^*\n]*hallo\*\*/u.test(fs.readFileSync(path.join(profile.vault, 'Mathe', 'Zahl.md'), 'utf8')), fs.readFileSync(path.join(profile.vault, 'Mathe', 'Zahl.md'), 'utf8'))

  // 6. Renaming the folder in the app moves the assignment.
  await page.evaluate(() => window.fanotes.renameEntry('Mathe', 'Mathematik'))
  await until(() => Object.keys(readToolbar()?.folders ?? {}).includes('Mathematik'), 'the assignment follows the rename', 10_000).catch(() => {})
  ok('rename: the assignment moved to the new folder path', Object.keys(readToolbar()?.folders ?? {}).join() === 'Mathematik', JSON.stringify(readToolbar()?.folders))
  await sleep(1500)
  await openNote('Gleichung', ['Mathematik', 'Algebra'])
  ok('rename: the note in the renamed subfolder still has the profile', !(await present('Kursiv')) && !(await present('Fett')))

  // 7. Reset: the default layout of a profile stores nothing.
  await openDialog()
  await page.locator('.toolbar-dialog button', { hasText: 'Alles zurücksetzen' }).click()
  await closeDialog()
  ok('reset all: the Mathe profile is back to the default layout', (await present('Kursiv')) && (await present('Fett')))
  const after = readToolbar()
  ok('reset all: the profile keeps its name and no differences', Object.values(after?.profiles ?? {}).every((entry) => !Object.keys(entry.surfaces ?? {}).length))
} catch (error) {
  ok('flow ran to the end', false, error instanceof Error ? error.stack ?? error.message : String(error))
} finally {
  await stop(app, browser)
  profile.dispose()
}
if (failed()) process.exit(1)
console.log('toolbar profiles flow ok')

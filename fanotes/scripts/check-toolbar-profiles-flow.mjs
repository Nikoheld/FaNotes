// Customizable note toolbars with per-folder profiles, driven in the real app (Electron under Xvfb, playwright-core
// over CDP, temp profile, synthetic vault):
//   - the PDF toolbar has no picture button (Ctrl+V and drop are the way; scripts/check-pdf-pictures.mjs pastes);
//   - "Werkzeugleiste anpassen" in the overflow menu: hide an item of the default profile, create the profile "Mathe"
//     from the current layout and hide another item there;
//   - "Werkzeugleiste für diesen Ordner …" in the folder's context menu assigns it; a note in a SUBFOLDER uses it,
//     a note elsewhere keeps the default; `.fanotes/toolbar.json` holds only the differences;
//   - a hidden item keeps its keyboard shortcut (Ctrl+B with "Fett" hidden);
//   - renaming the folder in the app moves the assignment (the note in the renamed folder still has the profile);
//   - built-in subject profiles: the top-level folders "Mathe" and "Deutsch" get their subject's toolbar by themselves
//     (the bars differ from each other and from the default), the dialogs say "Automatisch: Mathematik", the toggle
//     "Fachprofile automatisch anwenden" turns it off and on, a user edit of a built-in is an override in toolbar.json
//     and "Original wiederherstellen" removes it; nothing is stored until the user changes something;
//   - the dialog works from the keyboard (tabs, select with Enter + arrow keys, the Ausblenden/Hinzufügen buttons);
//     drag and drop is covered by check-toolbar-dnd-flow.mjs.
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
  process.exit(77)
}
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch {
  console.log('toolbar profiles flow: skipped (no playwright-core; set PLAYWRIGHT_CORE)')
  process.exit(77)
}

const { ok, failed } = createReporter()
const profile = createProfile('toolbar-profiles-')
for (const [name, text] of [['Mathe/Algebra/Gleichung.md', '# Gleichung\n'], ['Mathe/Zahl.md', '# Zahl\n'], ['Allerlei/Vokabel.md', '# Vokabel\n'], ['Deutsch/Aufsatz.md', '# Aufsatz\n'], ['Frei.md', '# Frei\n']]) {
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
  // The dialog is a live preview: chips of the bar and the menu, tiles in the palette; "Ausblenden" hides the selected one.
  const chip = (id) => page.locator(`.toolbar-dialog [data-chip][data-item="${id}"]`)
  const hideItem = async (id) => {
    await chip(id).click()
    await page.locator('.toolbar-dialog button[data-act="hide"]').click()
    await sleep(250)
  }
  const barIds = () => page.locator('.toolbar-dialog .tbd-bar [data-chip]').evaluateAll((nodes) => nodes.map((node) => node.dataset.item))

  await openNote('Frei', [])
  ok('default toolbar shows bold, italic and strike', (await present('Fett')) && (await present('Kursiv')) && (await present('Durchgestrichen')))
  ok('the PDF toolbar has no picture button (source: PdfNoteView, App toolbar)', !(await page.locator('button[aria-label="Bild einfügen"]').count()))

  // 0. Built-in subject profiles apply to the top-level folders Mathe and Deutsch without any assignment.
  await openNote('Zahl', ['Mathe'])
  const mathBar = { sup: await present('Text hochgestellt'), sub: await present('Text tiefgestellt'), strike: await present('Durchgestrichen'), todo: await present('Aufgabenliste'), quote: await present('Zitat') }
  ok('Mathe note: the Mathematik toolbar (x², x₂ on the bar, strike and tasks in the menu)', mathBar.sup && mathBar.sub && !mathBar.strike && !mathBar.todo, JSON.stringify(mathBar))
  await openNote('Aufsatz', ['Deutsch'])
  const deBar = { sup: await present('Text hochgestellt'), strike: await present('Durchgestrichen'), quote: await present('Zitat'), highlight: await present('Hervorheben') }
  ok('Deutsch note: the Sprachen toolbar (strike, quote, highlight; no x²)', !deBar.sup && deBar.strike && deBar.quote && deBar.highlight, JSON.stringify(deBar))
  await openNote('Frei', [])
  ok('vault root note: still the default (tasks on the bar, no x²)', (await present('Aufgabenliste')) && !(await present('Text hochgestellt')) && (await present('Durchgestrichen')))
  ok('nothing is stored until the user changes something', !readToolbar() || (!readToolbar().profiles && !readToolbar().folders && !readToolbar().autoSubjects), JSON.stringify(readToolbar()))
  await openNote('Zahl', ['Mathe'])
  await openDialog()
  ok('the dialog says why: "Automatisch: Mathematik"', /Automatisch: Mathematik/u.test(await page.locator('.tbd-note').innerText()), await page.locator('.tbd-note').innerText())
  ok('the built-in subject profiles are listed', (await page.locator('.toolbar-dialog select optgroup option').allInnerTexts()).join().includes('Mathematik,Physik,Chemie,Biologie,Sprachen'))
  const toggle = page.locator('.toolbar-dialog .tbd-auto input')
  ok('"Fachprofile automatisch anwenden" is on by default', await toggle.isChecked())
  await toggle.uncheck()
  await sleep(400)
  await closeDialog()
  ok('toggle off: the Mathe note has the default toolbar again', (await present('Durchgestrichen')) && (await present('Aufgabenliste')) && !(await present('Text hochgestellt')))
  await until(() => readToolbar()?.autoSubjects === false, 'the toggle is saved', 8000).catch(() => {})
  ok('toggle off is one flag in toolbar.json', readToolbar()?.autoSubjects === false && !readToolbar()?.profiles, JSON.stringify(readToolbar()))
  await openDialog()
  await page.locator('.toolbar-dialog .tbd-auto input').check()
  await sleep(400)
  // Edit the built-in: hide "Hervorheben" in the Mathematik profile (an override).
  await page.locator('.toolbar-dialog select').selectOption('builtin:math')
  await sleep(200)
  await hideItem('highlight')
  await closeDialog()
  ok('toggle on again and the Mathematik override applies (highlight hidden, x² still there)', (await present('Text hochgestellt')) && !(await present('Hervorheben')))
  await until(() => readToolbar()?.profiles?.['builtin:math'], 'the override is saved', 8000).catch(() => {})
  ok('toolbar.json stores the override under the built-in id, no toggle flag', readToolbar()?.profiles?.['builtin:math']?.surfaces?.format?.hidden?.includes('highlight') && readToolbar()?.autoSubjects === undefined, JSON.stringify(readToolbar()))
  await openNote('Aufsatz', ['Deutsch'])
  ok('the other subject keeps its profile (highlight on the bar)', await present('Hervorheben'))
  await openNote('Zahl', ['Mathe'])
  await openDialog()
  await page.locator('.toolbar-dialog button', { hasText: 'Original wiederherstellen' }).click()
  await closeDialog()
  ok('restore original: the shipped Mathematik toolbar is back', (await present('Hervorheben')) && (await present('Text hochgestellt')))
  ok('restore original: the override is gone from toolbar.json', !readToolbar()?.profiles?.['builtin:math'], JSON.stringify(readToolbar()))
  // The folder menu says which profile applies and why.
  await page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Mathe' }).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: /Werkzeugleiste für diesen Ordner/u }).click()
  await page.waitForSelector('.toolbar-folder-dialog', { timeout: 8000 })
  ok('folder menu: "Gilt jetzt: Automatisch: Mathematik"', /Gilt jetzt: Automatisch: Mathematik/u.test(await page.locator('.toolbar-folder-dialog .tbd-note').innerText()), await page.locator('.toolbar-folder-dialog .tbd-note').innerText())
  await page.locator('.toolbar-folder-dialog button.primary-button', { hasText: 'Fertig' }).click()
  await page.waitForSelector('.toolbar-folder-dialog', { state: 'detached', timeout: 8000 })

  // 1. Default profile: hide "Durchgestrichen".
  await openNote('Frei', [])
  await openDialog()
  ok('the dialog names the active profile', /Standard/u.test(await page.locator('.tbd-note').innerText()))
  await hideItem('strike')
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
  ok('the new profile starts as a copy of the current layout (strike still hidden)', (await page.locator('.toolbar-dialog .tbd-palette [data-item="strike"]').count()) === 1)
  if (process.env.FANOTES_TOOLBAR_SHOTS) await page.screenshot({ path: path.join(process.env.FANOTES_TOOLBAR_SHOTS, 'customize-dialog.png') })
  await hideItem('italic')
  await hideItem('bold')
  // Keyboard: select "Unterstrichen" with Enter, then Alt+ArrowLeft (or a plain arrow while selected) moves it earlier.
  await chip('underline').focus()
  await page.keyboard.press('Enter')
  await page.keyboard.press('ArrowLeft')
  await sleep(300)
  const order = await barIds()
  ok('keyboard: an arrow key moves the selected item earlier on the bar', order.indexOf('underline') >= 0 && order.indexOf('underline') < order.indexOf('heading'), order.join(','))
  await closeDialog()

  // 3. Assign it to the folder "Mathe" from the sidebar's context menu.
  await page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Mathe' }).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: /Werkzeugleiste für diesen Ordner/u }).click()
  await page.waitForSelector('.toolbar-folder-dialog', { timeout: 8000 })
  await page.locator('.tbd-choices label:has(strong:text-is("Mathe"))').first().click()
  await sleep(300)
  await page.locator('.toolbar-folder-dialog button.primary-button', { hasText: 'Fertig' }).click()
  await page.waitForSelector('.toolbar-folder-dialog', { state: 'detached', timeout: 8000 })
  await until(() => Object.keys(readToolbar()?.folders ?? {}).includes('Mathe'), 'the assignment is saved', 8000).catch(() => {})
  const saved = readToolbar()
  ok('toolbar.json keeps the assignment by vault-relative folder path', saved?.folders?.Mathe?.profile && saved.profiles?.[saved.folders.Mathe.profile]?.name === 'Mathe', JSON.stringify(saved?.folders))

  // 4. A note in a SUBFOLDER uses the profile, others keep the default.
  await openNote('Gleichung', ['Mathe', 'Algebra'])
  ok('subfolder note: italic and bold are hidden by the folder profile', !(await present('Kursiv')) && !(await present('Fett')) && !(await present('Durchgestrichen')) && (await present('Unterstrichen')))
  await openNote('Vokabel', ['Allerlei'])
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

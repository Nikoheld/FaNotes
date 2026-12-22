// QA desktop (findings-d.md): D-5 the subject-book pop-out renders only the book (no second app with its sync
// engine, settings and workspace writers), D-6 "Reset app data" keeps the sync folder and linked folder paths,
// D-32 first-run setup opens the welcome note, not a template, D-40 viewing a PDF writes no `.famd` beside it,
// D-41 a broken PDF does not show the previous PDF's page counter.
// Node part first; the app part runs Electron under Xvfb with a temp profile and a synthetic vault.
// FANOTES_QA_UI_NODE_ONLY=1 runs the node part only.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// ---- D-6 reset keeps the sync folder and folder links -----------------------------------------------------
{
  const reset = require(path.join(root, 'electron', 'app-data-reset.cjs'))
  const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-reset-'))
  try {
    const userData = path.join(temporary, 'FaNotes')
    fs.mkdirSync(path.join(userData, 'sync'), { recursive: true })
    fs.writeFileSync(path.join(userData, 'sync', 'device-keys.secret'), 'device-key')
    fs.writeFileSync(path.join(userData, 'folder-locations.json'), '{"version":1,"vaults":{}}')
    fs.writeFileSync(path.join(userData, '.journal-choice.json'), '{"on":false}')
    fs.mkdirSync(path.join(userData, '.audit', 'journal'), { recursive: true })
    fs.writeFileSync(path.join(userData, 'config.json'), '{}')
    fs.mkdirSync(path.join(userData, 'Cache'))
    reset.resetAppDataKeeping(userData)
    assert.deepEqual(fs.readdirSync(userData).sort(), ['.journal-choice.json', 'folder-locations.json', 'sync'], 'who switched the journal off keeps it off; the journal itself goes')
    assert.equal(fs.readFileSync(path.join(userData, 'sync', 'device-keys.secret'), 'utf8'), 'device-key')
    assert.equal(fs.existsSync(reset.keepDirectoryFor(userData)), false)
    // A reset that stopped after moving the kept entries aside is finished on the next start.
    const keep = reset.keepDirectoryFor(userData)
    fs.mkdirSync(keep)
    fs.renameSync(path.join(userData, 'sync'), path.join(keep, 'sync'))
    fs.rmSync(userData, { recursive: true })
    reset.restoreKeptAppData(userData)
    assert.equal(fs.readFileSync(path.join(userData, 'sync', 'device-keys.secret'), 'utf8'), 'device-key')
    assert.equal(fs.existsSync(keep), false)
    const main = fs.readFileSync(path.join(root, 'electron', 'main.cjs'), 'utf8')
    assert.match(main, /resetAppDataKeeping\(userDataPath\)/u)
    assert.doesNotMatch(main, /fs\.rmSync\(userDataPath, \{ recursive: true/u, 'the reset must not delete the profile folder wholesale')
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true })
  }
  console.log('PASS reset keeps sync and folder links (D-6)')
}

// ---- D-32 the note opened after first-run setup -----------------------------------------------------------
{
  const { startNoteAfterOnboarding } = await import(pathToFileURL(path.join(root, 'src', 'lib', 'noteTemplates.ts')).href)
  const firstDepth = (entries) => {
    for (const entry of entries) {
      if (entry.kind === 'file') return entry.relativePath
      const nested = firstDepth(entry.children ?? [])
      if (nested) return nested
    }
    return undefined
  }
  const tree = [
    { kind: 'folder', relativePath: 'Vorlagen', children: [{ kind: 'file', relativePath: 'Vorlagen/Cornell.md' }] },
    { kind: 'folder', relativePath: 'Eingang', children: [] },
    { kind: 'file', relativePath: 'Willkommen.md' },
  ]
  assert.equal(firstDepth(tree), 'Vorlagen/Cornell.md', 'the plain first-note search still picks the template')
  assert.equal(startNoteAfterOnboarding(tree, firstDepth), 'Willkommen.md')
  assert.equal(startNoteAfterOnboarding([{ kind: 'folder', relativePath: 'Templates', children: [{ kind: 'file', relativePath: 'Templates/Cornell.md' }] }, { kind: 'file', relativePath: 'Welcome.md' }], firstDepth), 'Welcome.md')
  assert.equal(startNoteAfterOnboarding([{ kind: 'folder', relativePath: 'Vorlagen', children: [{ kind: 'file', relativePath: 'Vorlagen/Cornell.md' }] }], firstDepth), undefined, 'a template is never the start note')
  const app = fs.readFileSync(path.join(root, 'src', 'App.tsx'), 'utf8')
  assert.match(app, /let initialNote = startNoteAfterOnboarding\(initialTree, firstNote\)/u)
  console.log('PASS start note after setup (D-32)')
}

if (process.env.FANOTES_QA_UI_NODE_ONLY === '1') process.exit(0)

// ---- app part -----------------------------------------------------------------------------------------------
const { connect, createProfile, createReporter, describeApp, launch, makePdf, sleep, stop, until } = await import('./lib/desktop-flow.mjs')
const { ok, failed } = createReporter()
const profile = createProfile('fanotes-qa-ui-')
let app = null
let browser = null
try {
  fs.mkdirSync(path.join(profile.vault, 'Mathe'), { recursive: true })
  fs.writeFileSync(path.join(profile.vault, 'Mathe', 'Buch.pdf'), makePdf(Array.from({ length: 6 }, () => '[0 0 595 842]'), 'Buchseite'))
  fs.writeFileSync(path.join(profile.vault, 'Gut.pdf'), makePdf(Array.from({ length: 30 }, () => '[0 0 595 842]')))
  fs.writeFileSync(path.join(profile.vault, 'Kaputt.pdf'), Buffer.from('%PDF-1.4\nthis is broken\n'))
  fs.writeFileSync(path.join(profile.vault, 'Notiz.md'), '# Notiz\n')
  app = launch(profile)
  let page
  ;({ browser, page } = await connect(app))
  const open = async (name) => {
    await page.locator('.file-tree__row', { hasText: name }).first().click()
    await sleep(2500)
  }

  // D-40 / D-41: view a PDF, scroll, leave it for a broken one.
  await open('Gut')
  await page.mouse.move(800, 500)
  for (let step = 0; step < 25; step += 1) { await page.mouse.wheel(0, 800); await sleep(100) }
  await sleep(2500)
  const before = await page.evaluate(() => document.querySelector('input[aria-label="Seitennummer"]')?.value ?? '')
  ok('scrolled into the PDF', Number(before) > 1, before)
  await open('Kaputt')
  await until(() => page.evaluate(() => Boolean(document.querySelector('.pdf-note-error'))), 'broken PDF error', 15_000).catch(() => null)
  const counter = await page.evaluate(() => ({
    input: document.querySelector('input[aria-label="Seitennummer"]')?.value ?? null,
    total: [...document.querySelectorAll('.pdf-note-toolbar span')].map((node) => node.textContent?.trim()).find((text) => text?.startsWith('/')) ?? null,
  }))
  ok('broken PDF shows 0 / 0, not the previous counter (D-41)', counter.input === '0' && counter.total === '/ 0', JSON.stringify(counter))
  await open('Notiz')
  await sleep(4000)
  const sidecars = fs.readdirSync(profile.vault).filter((name) => name.endsWith('.famd'))
  ok('viewing PDFs wrote no .famd (D-40)', sidecars.length === 0, JSON.stringify(sidecars))
  const stats = await page.evaluate(() => window.fanotes.readNoteCompanion('Gut.pdf').then((value) => Boolean(value?.pageStats)).catch(() => false))
  ok('the PDF statistics are kept locally', stats === true)

  // D-5: the pop-out renders the book without the app around it.
  await page.evaluate(() => window.fanotes.writeSubjectBooks([{ subjectPath: 'Mathe', bookPath: 'Mathe/Buch.pdf', lastPage: 2 }]))
  const settingsBefore = fs.readFileSync(path.join(profile.userData, 'config.json'), 'utf8')
  await page.evaluate(() => window.fanotes.openSubjectBookPopout('Mathe/Buch.pdf'))
  const popout = await until(() => browser.contexts().flatMap((context) => context.pages()).find((candidate) => !candidate.isClosed() && candidate.url().includes('#subject-book=')), 'pop-out window', 20_000).catch(() => null)
  ok('pop-out window opened', Boolean(popout))
  if (popout) {
    const shape = await until(() => popout.evaluate(() => document.querySelector('.subject-book-pane') ? {
      pane: true,
      standalone: document.documentElement.dataset.window === 'subject-book',
      appShell: Boolean(document.querySelector('.app-shell, .ribbon, .file-tree__row')),
      startup: Boolean(document.querySelector('.startup-screen')),
    } : null), 'pop-out pane', 30_000).catch(() => null)
    ok('pop-out shows the book', shape?.pane === true, JSON.stringify(shape))
    ok('pop-out runs no app shell (no second sync/settings/workspace owner) (D-5)', shape?.standalone === true && !shape.appShell && !shape.startup, JSON.stringify(shape))
    await sleep(4000)
    ok('pop-out did not rewrite the settings', fs.readFileSync(path.join(profile.userData, 'config.json'), 'utf8') === settingsBefore)
    await page.evaluate(() => window.fanotes.closeSubjectBookPopout())
  }
} catch (error) {
  ok('flow ran', false, `${error?.stack ?? error} ${app ? describeApp(app) : ''}`)
} finally {
  if (app) await stop(app, browser)
  profile.dispose()
}
if (failed()) {
  console.log(`${failed()} check(s) failed`)
  process.exit(1)
}
console.log('qa desktop ui: all checks passed')

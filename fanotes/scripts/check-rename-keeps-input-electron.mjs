// The real desktop app (Electron under Xvfb, temp profile, made-up vault): the open note is renamed or moved, and the person
// types or draws on without a break: from the moment the name is confirmed, while the file moves, while the window takes over
// the new name, and after it. The two moments of the file operation are held (as on a slow drive) and let go in the middle of a
// word or a stroke, so every phase is met each time and nothing depends on how fast the computer is.
//   text: every letter is in the file, once and in its place, for each way a note gets another path
//   ink:  every stroke is in the file, pen and mouse, on a typed note, a .fanote and a PDF (with and without ink); undo still
//         takes back a stroke made before the move
//   the page itself is never swapped (same editor, same board), and a new note under the freed name is a note of its own
// PART=text or PART=ink runs one half; CASE=.famd draws only where that is in the name. SYNC=1 does it signed in to a local server, with every change synced. Needs a built renderer (`vite build`), xvfb-run and playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, root, routeSyncTo, sleep, startSite, stop, until, waitPdfRendered } from './lib/desktop-flow.mjs'
import { plainPdf } from './lib/pdf-mark-fixtures.mjs'

const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : spawnSync('sh', ['-c', 'command -v xvfb-run']).status !== 0 ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`rename keeps input: skipped (${skip})`); process.exit(77) }

const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
const { emptyFamdPayload, parseFamd, serializeFamd } = require('../electron/famd.cjs')
const { ok, failed, count } = createReporter()
const profile = createProfile('rename-input-', process.env.SYNC ? { syncVaultEnabled: true } : {})
const inVault = (name) => path.join(profile.vault, name)
const there = (name) => fs.existsSync(inVault(name))
const put = (name, data) => { fs.mkdirSync(path.dirname(inVault(name)), { recursive: true }); fs.writeFileSync(inVault(name), data) }
const AT = '2026-12-01T08:00:00.000Z'
const stemOf = (name) => path.basename(name).replace(/\.[^.]+$/u, '')
/** Not the generated heading, so the text around the words never changes. */
const TEXT = (name) => `# Mein Titel\n\n${stemOf(name)} beginnt so.\n`
const LONG = (name) => `# Mein Titel\n\n${'Ein Absatz mit etwas Text, wie er in einer langen Mitschrift steht.\n\n'.repeat(1500)}${stemOf(name)} beginnt so.\n`
const stroke = (id, y) => ({ id, tool: 'pen', color: '#111111', width: 3, opacity: 1, points: Array.from({ length: 12 }, (_, at) => ({ x: 0.15 + at * 0.01, y, pressure: 0.5, time: at * 8 })) })
const ink = (...strokes) => ({ ...emptyFamdPayload(AT), ink: { schemaVersion: 1, title: 'Tinte', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes } })
const archive = async (name, payload, text = TEXT(name)) => (await store.core.writeFanote({
  kind: 'markdown', title: stemOf(name), created: AT, modified: AT, generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' },
  entries: { 'note.md': new TextEncoder().encode(text), ...(payload ? { 'note.famd': new TextEncoder().encode(serializeFamd(text, payload)) } : {}), 'preview.pdf': store.placeholderPreviewPdf() },
  preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
})).bytes

for (const name of ['Mathe.md', 'Latein.md', 'Musik.md', 'Fach/Physik.md', 'Paar.md', 'Partner.md', 'Frei.md', 'Skizze.md']) put(name, TEXT(name))
put('Lang.md', LONG('Lang'))
put('Haupt.md', TEXT('Haupt'))
put('Nebenan.md', TEXT('Nebenan'))
put('Kasten.md', '# Mein Titel\n\nDarunter steht ein Textfeld.\n')
put('Kasten.famd', serializeFamd('# Mein Titel\n\nDarunter steht ein Textfeld.\n', { ...emptyFamdPayload(AT), textFields: [{ id: 'tf-kasten', page: 1, x: 0.15, y: 0.3, width: 0.6, text: TEXT('Kasten').trimEnd() }] }))
put('Notiz.md', '# Notiz\n\nNotiz beginnt so.\n')
put('Archiv.fanote', await archive('Archiv'))
for (const folder of ['Sprachen', 'Ziel', 'Sammlung']) fs.mkdirSync(inVault(folder))
put('Skizze.famd', serializeFamd(TEXT('Skizze'), ink(stroke('alt', 0.2))))
put('Heft.fanote', await archive('Heft', ink(stroke('alt', 0.2))))
put('Regal/Band.md', TEXT('Band'))
put('Regal/Band.famd', serializeFamd(TEXT('Band'), ink(stroke('alt', 0.2))))
put('Tafel.famd', serializeFamd(TEXT('Tafel'), ink(stroke('alt', 0.2))))
for (const name of ['Leer', 'Blatt', 'Maus', 'Rand']) put(`${name}.pdf`, await plainPdf())
put('Blatt.famd', serializeFamd('', ink(stroke('alt', 0.2))))

const textOf = async (name) => {
  if (!there(name)) return ''
  if (!name.endsWith('.fanote')) return fs.readFileSync(inVault(name), 'utf8')
  return (await store.readFanoteFile(inVault(name))).archive.readText('note.md')
}
const inkFile = async (name) => {
  if (name.endsWith('.fanote')) return there(name) ? (await store.readFanoteFile(inVault(name))).archive.readText('note.famd') : ''
  const famd = name.replace(/\.[^.]+$/u, '.famd')
  return there(famd) ? fs.readFileSync(inVault(famd), 'utf8') : ''
}
const strokesIn = async (name) => parseFamd(await Promise.resolve(inkFile(name)).catch(() => '')).payload?.ink?.strokes?.length ?? 0
const boxText = (name) => (there(name) ? parseFamd(fs.readFileSync(inVault(name), 'utf8')).payload?.textFields?.[0]?.text ?? '' : '')
/** Strokes on the blank pages beside a PDF. */
const besideIn = (name) => { const file = path.join(profile.vault, '.fanotes', 'pdf-side', `${name}.famd`); return fs.existsSync(file) ? (parseFamd(fs.readFileSync(file, 'utf8')).payload?.ink?.ink ?? parseFamd(fs.readFileSync(file, 'utf8')).payload?.ink?.pages ?? []).reduce((sum, item) => sum + (item.ink?.strokes?.length ?? 0), 0) : 0 }
/** Every file whose name has this word, wherever it is. */
const files = (word) => fs.readdirSync(profile.vault, { recursive: true }).filter((name) => !name.startsWith('.') && path.basename(name).includes(word) && fs.statSync(inVault(name)).isFile()).sort()

const sign = (word) => `${profile.dialogs}.${word}`
let app = null
let browser = null
const serverFiles = process.env.SYNC ? fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'rename-input-server-')) : ''
const site = serverFiles ? await startSite(serverFiles) : null
const end = async () => {
  if (app) await stop(app, browser).catch(() => undefined)
  await site?.stop().catch(() => undefined)
  if (serverFiles) fs.rmSync(serverFiles, { recursive: true, force: true })
  profile.dispose()
}
setTimeout(async () => { console.error('rename keeps input: timed out'); await end(); process.exit(1) }, 280_000).unref()
try {
  app = launch(profile)
  let page
  ({ browser, page } = await connect(app))
  page.setDefaultTimeout(15_000)
  await dismissNotices(page)
  if (site) {
    await routeSyncTo(page, site)
    await page.keyboard.press('Control+,')
    await page.locator('.settings-nav nav button[aria-label="Konto & Sync"]').first().click()
    await page.locator('.sync-mode-switch button', { hasText: 'Konto erstellen' }).click()
    const form = page.locator('form.sync-form').first()
    await form.locator('input[type=text]').first().fill('rename.input')
    for (const field of [0, 1]) await form.locator('input[type=password]').nth(field).fill('correct horse battery staple')
    await form.locator('button[type=submit]').click()
    await page.locator('#settings-sync-account .sync-account-name').first().waitFor({ timeout: 90_000 })
    const toggle = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]').first()
    await toggle.waitFor()
    if ((await toggle.getAttribute('aria-checked')) !== 'true') await toggle.click()
    await page.waitForFunction(() => document.querySelector('button[aria-label="Notizen in der Cloud synchronisieren"]')?.getAttribute('aria-checked') === 'true')
    await page.locator('.settings-modal button[aria-label="Schließen"]').first().click()
    await page.locator('.settings-nav').waitFor({ state: 'detached' })
  }
  const row = (name) => page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(name)}]`).first()
  const open = async (name) => {
    const [stem, folder] = name.replace(/\.[^.]+$/u, '').split('/').reverse()
    await openFile(page, stem, folder)
    await page.locator('.note-tab.active').filter({ hasText: stem }).first().waitFor()
    if (name.endsWith('.pdf')) await waitPdfRendered(page)
    else await page.locator('.cm-content').first().waitFor()
  }
  const menu = async (name, label) => {
    await row(name).click({ button: 'right' })
    await page.locator('.file-tree__context-menu button', { hasText: label }).first().click()
  }
  const rename = async (name, to) => {
    await menu(name, 'Umbenennen')
    await page.locator('.file-tree__rename-input').fill(to)
    await page.locator('.file-tree__rename-input').press('Enter')
  }
  const chooseFolder = async (folder) => {
    const field = page.locator('.move-to-dialog__search input, input.move-to-dialog__search').first()
    await field.fill(folder)
    await page.locator('.move-to-dialog__list [role=option]', { hasText: folder }).first().waitFor()
    await field.press('Enter')
  }
  const move = async (name, folder) => { await menu(name, 'Verschieben nach'); await chooseFolder(folder) }
  const middle = async (name) => { const box = await row(name).boundingBox(); return [box.x + 30, box.y + box.height / 2] }
  const drag = async (name, folder) => {
    const [x, y] = await middle(name)
    await page.mouse.move(x, y)
    await page.mouse.down()
    let nudge = 0
    await until(async () => {
      nudge += 1
      const [toX, toY] = await middle(folder)
      await page.mouse.move(toX + nudge % 8, toY)
      return page.evaluate((wanted) => document.querySelector('.file-tree__row.is-drop-target [data-path]')?.dataset.path === wanted, folder)
    }, 'the drop target', 8000)
    await page.mouse.up()
  }
  /** Two are chosen in the list and moved in one go. */
  const several = async (names, folder) => {
    // The chosen ones stay chosen; the last click with the key held does not open anything.
    for (const name of names) await row(name).click({ modifiers: ['Control'] })
    await menu(names[0], /erschieben nach/u)
    await chooseFolder(folder)
  }
  const hold = (word) => { fs.rmSync(sign(`held-${word}`), { force: true }); fs.writeFileSync(sign(`hold-${word}`), '1') }
  const held = (word) => until(() => fs.existsSync(sign(`held-${word}`)), `${word} is held`, 12_000, 5)
  const go = (word) => fs.rmSync(sign(`held-${word}`))
  const follows = (name) => page.waitForFunction((title) => document.querySelector('.note-tab.active')?.title === title, name, { polling: 5 })
  /** The last line gets the keyboard, as a click behind its last word gives it. */
  const toEnd = (selector = '.cm-content') => page.evaluate((wanted) => {
    const editor = document.querySelector(wanted)
    editor.focus()
    document.getSelection().selectAllChildren(editor.lastElementChild)
    document.getSelection().collapseToEnd()
  }, selector)
  const mark = (selector) => page.evaluate((wanted) => { document.querySelector(wanted).__before = true }, selector)
  const same = (selector) => page.evaluate((wanted) => document.querySelector(wanted)?.__before === true, selector)

  const ALPHABET = 'abcdefghijklmnopqrstuvwxyz'
  const text = async (how, name, to, act, { base = TEXT(name), shownAs = to.replace(/\.fanote$/u, '.md'), editor = '.cm-content', begin = () => open(name), enter = () => toEnd(editor), read = () => textOf(to), followed: isFollowed = () => follows(shownAs) } = {}) => {
    await begin()
    if (base.length > 10_000) await page.keyboard.press('Control+End')
    if (editor.endsWith('.cm-content') && !editor.includes('field')) {
      await until(async () => (await page.locator(editor).first().innerText()).includes('beginnt so.'), `${name} is open`)
      await mark(editor)
    }
    hold('move')
    await act()
    await enter()
    if (editor.includes('field')) await mark(editor)
    // One word after the other without a pause; the next moment of the move is let go in the middle of one.
    const type = (word) => page.keyboard.type(word, { delay: 8 })
    await type(` 1${ALPHABET}`)
    await held('move')
    hold('gone')
    await type(` 2${ALPHABET}`)
    go('move')
    await type(` 3${ALPHABET}`)
    await held('gone')
    await type(` 4${ALPHABET}`)
    const followed = isFollowed()
    go('gone')
    await type(` 5${ALPHABET}${ALPHABET}${ALPHABET}`)
    await followed
    await type(` 6${ALPHABET}${ALPHABET}.`)
    const words = ` 1${ALPHABET} 2${ALPHABET} 3${ALPHABET} 4${ALPHABET} 5${ALPHABET}${ALPHABET}${ALPHABET} 6${ALPHABET}${ALPHABET}.`
    const wanted = `${base.trimEnd()}${words}`
    const right = await until(async () => (await read()).trimEnd() === wanted, 'the words in the file', 10_000).then(() => true, () => false)
    ok(`${how}: every letter is in the note, once and in its place`, right, right ? '' : JSON.stringify((await read()).slice(-260)))
    ok(`${how}: the page on the screen stayed`, await same(editor))
    ok(`${how}: nothing is at the old place`, files(stemOf(name)).every((file) => file.startsWith(to.replace(/\.[^.]+$/u, ''))), files(stemOf(name)).join(', '))
  }

  // ---- text ----------------------------------------------------------------------------------------------------------
  if (process.env.PART !== 'ink') {
    await text('renamed', 'Mathe.md', 'Algebra.md', () => rename('Mathe.md', 'Algebra'))
    await text('its heading takes the new name', 'Notiz.md', 'Titel.md', () => rename('Notiz.md', 'Titel'), { base: '# Titel\n\nNotiz beginnt so.\n' })
    await text('a .fanote renamed', 'Archiv.fanote', 'Ablage.fanote', () => rename('Archiv.md', 'Ablage'))
    await text('a long note renamed', 'Lang.md', 'Laenger.md', () => rename('Lang.md', 'Laenger'), { base: LONG('Lang') })
    await text('moved with the dialog', 'Latein.md', 'Sprachen/Latein.md', () => move('Latein.md', 'Sprachen'))
    await text('dragged into a folder', 'Musik.md', 'Ziel/Musik.md', () => drag('Musik.md', 'Ziel'))
    await text('the folder above renamed', 'Fach/Physik.md', 'Kurs/Physik.md', () => rename('Fach', 'Kurs'))
    await text('moved together with another one', 'Paar.md', 'Sammlung/Paar.md', () => several(['Paar.md', 'Partner.md'], 'Sammlung'))
    ok('and the other one is there as well', await until(() => there('Sammlung/Partner.md') && !there('Partner.md'), 'both moved', 8000).then(() => true, () => false))

    await text('typed in a text box on the page', 'Kasten.md', 'Schachtel.md', () => rename('Kasten.md', 'Schachtel'), {
      editor: '.note-text-field-editor .cm-content', base: TEXT('Kasten').trimEnd(), read: async () => boxText('Schachtel.famd'),
      enter: async () => {
        await page.locator('.note-text-field-render [data-md-from]', { hasText: 'beginnt so.' }).first().click()
        await page.waitForFunction(() => Boolean(document.activeElement?.closest('.note-text-field-editor')), undefined, { polling: 5 })
        await toEnd('.note-text-field-editor .cm-content')
      },
    })
    await page.keyboard.press('Escape')
    await text('typed in the second pane', 'Nebenan.md', 'Daneben.md', () => rename('Nebenan.md', 'Daneben'), {
      editor: '.split-pane .cm-content',
      begin: async () => {
        await open('Haupt.md')
        await row('Nebenan.md').click({ modifiers: ['Shift'] })
      },
      followed: () => page.waitForFunction(() => document.querySelector('.split-pane-head strong')?.title === 'Daneben.md', undefined, { polling: 5 }),
    })
    ok('and the note in the first pane has nothing of it', (await textOf('Haupt.md')) === TEXT('Haupt'))
    await page.locator('button[aria-label="Teilung schließen"]').first().click()

    // A new note under the freed name, while the renamed one is open in the next tab.
    await open('Frei.md')
    await rename('Frei.md', 'Umbenannt')
    await follows('Umbenannt.md')
    await toEnd()
    await page.keyboard.type(' Alt.', { delay: 8 })
    await until(async () => (await textOf('Umbenannt.md')).includes(' Alt.'), 'saved')
    put('Frei.md', '# Ganz neu\n\nDie andere beginnt so.\n')
    await row('Frei.md').waitFor()
    await row('Frei.md').dblclick()
    await until(async () => (await page.locator('.cm-content').first().innerText()).includes('Die andere'), 'the new note is open')
    await toEnd()
    await page.keyboard.type(' Neu.', { delay: 8 })
    await page.locator('.note-tab').filter({ hasText: 'Umbenannt' }).first().click()
    await until(async () => (await page.locator('.cm-content').first().innerText()).includes('Frei beginnt'), 'the renamed note is open')
    await toEnd()
    await page.keyboard.type(' Weiter.', { delay: 8 })
    await until(async () => (await textOf('Umbenannt.md')).includes(' Weiter.') && (await textOf('Frei.md')).includes(' Neu.'), 'both saved', 8000).catch(() => undefined)
    ok('a new note under the freed name has its own text, and the renamed one its own', (await textOf('Umbenannt.md')).trimEnd() === `${TEXT('Frei').trimEnd()} Alt. Weiter.` && (await textOf('Frei.md')).trimEnd() === '# Ganz neu\n\nDie andere beginnt so. Neu.', JSON.stringify([await textOf('Umbenannt.md'), await textOf('Frei.md')]))
  }

  // ---- ink -----------------------------------------------------------------------------------------------------------
  const cdp = await page.context().newCDPSession(page)
  const ACTIVE = '.lw-drawing-board.is-input-active'
  const draw = async (how, name, to, act, { pointerType = 'pen', shownAs = to.replace(/\.fanote$/u, '.md'), back = null, beside = false, after = null } = {}) => {
    if (process.env.CASE && !how.includes(process.env.CASE)) return
    const pointer = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType, force: type === 'mouseReleased' ? 0 : 0.4 })
    await open(name)
    if (beside) {
      await page.locator('button[aria-label="Leere Seiten daneben"]').first().click()
      await page.locator('[data-pdf-side-page]').first().waitFor()
    }
    if (!await page.locator(ACTIVE).count()) await page.locator('button[aria-label="Stift"]').first().click()
    await page.locator('button[data-ink-tool="write"]').first().click()
    await page.locator(ACTIVE).first().waitFor()
    // The board takes the pen once the sheet stands where it was left.
    await page.waitForFunction(() => {
      const surface = document.querySelector('.lw-drawing-board .lw-canvas-surface')
      return surface && getComputedStyle(surface).visibility === 'visible' && !document.querySelector('.paper-view[data-camera-restoring]')
    })
    const strokes = async (of) => await strokesIn(of) + (beside ? besideIn(of) : 0)
    const had = await strokes(name)
    const view = await page.locator('.paper-view').first().boundingBox()
    let line = 0
    /** A stroke across the page; `meanwhile` happens while the pen is down. */
    const strokeLine = async (meanwhile = null) => {
      const [x, y] = [view.x + (beside ? view.width * 0.6 : 220), view.y + 260 + 34 * (line += 1)]
      await pointer('mousePressed', x, y)
      for (let step = 1; step <= 24; step += 1) {
        await pointer('mouseMoved', x + step * 7, y + (step % 2 ? 6 : 0))
        await sleep(6)
        if (step === 8) await meanwhile?.()
      }
      await pointer('mouseReleased', x + 168, y)
    }
    await mark(ACTIVE)
    const drawnWhile = async (action, from, target) => {
      const first = line
      hold('move')
      await action()
      await strokeLine()
      await strokeLine(async () => { await held('move'); hold('gone'); go('move') })
      await strokeLine(() => held('gone'))
      // The pen is down while the window takes over the new name, and goes on writing.
      const followed = follows(target)
      await strokeLine(async () => { go('gone'); await followed })
      await strokeLine()
      return line - first
    }
    let drawn = await drawnWhile(act, name, shownAs)
    let at = to
    const besideNow = () => (beside ? besideIn(at) : 1)
    const arrives = async (label) => {
      const all = await until(async () => await strokes(at) === had + drawn, 'the strokes in the file', 12_000).then(() => true, () => false)
      ok(`${how}${label}: every stroke is in the note`, all, `${await strokes(at)} of ${had + drawn}`)
      ok(`${how}${label}: the board on the screen stayed`, await same(ACTIVE))
    }
    await arrives('')
    if (back) {
      drawn += await drawnWhile(() => back.act(), at, back.shownAs)
      at = back.to
      await arrives(', and back again')
    }
    if (beside) ok(`${how}: they are on the blank page beside it`, besideNow() === drawn, `${besideNow()} of ${drawn}`)
    // The first stroke of all was made before the window knew the new name: undo still takes them back, one after the other.
    for (let step = 0; step < drawn; step += 1) await page.keyboard.press('Control+z')
    const undone = await until(async () => await strokes(at) === had, 'the strokes are taken back', 12_000).then(() => true, () => false)
    ok(`${how}: undo takes back the strokes of before, and only those`, undone, `${await strokes(at)} of ${had}`)
    if (after) {
      // Moved once more; text is saved under the new name before the next stroke. The page on the board is still this note's.
      await after.act()
      at = after.to
      await follows(at.replace(/\.fanote$/u, '.md'))
      await page.locator('button[aria-label="Tastatur"]').first().click()
      await page.locator(ACTIVE).waitFor({ state: 'detached' })
      await toEnd()
      await page.keyboard.type(' Dazu.', { delay: 8 })
      const typed = await until(async () => (await textOf(at)).includes(' Dazu.'), 'the words are saved', 10_000).then(() => true, () => false)
      await page.locator('button[aria-label="Stift"]').first().click()
      await page.locator(ACTIVE).first().waitFor()
      await strokeLine()
      const more = await until(async () => await strokes(at) === had + 1, 'the stroke is saved', 12_000).then(() => true, () => false)
      ok(`${how}: moved again, typed on, then drawn on: both are in the note`, typed && more && (await textOf(at)).includes(' Dazu.'), `${typed}, ${await strokes(at)} of ${had + 1}`)
    }
    const others = files(stemOf(name)).filter((file) => at !== name && file.replace(/\.[^.]+$/u, '') === name.replace(/\.[^.]+$/u, ''))
    ok(`${how}: nothing is at the old place, and there is no second version`, others.length === 0 && files('Konflikt').length === 0, [...others, ...files('Konflikt')].join(', '))
    if (after) {
      // Another device erased a stroke of this note, and its file arrives while the pen is down. The page on the board is known as
      // a page of this file, whatever it was called: that stroke does not come back. (Two versions of a .fanote are both kept.)
      const inks = async (file) => parseFamd(await inkFile(file)).payload?.ink?.strokes?.map((item) => item.id ?? 'neu') ?? []
      const before = (await inks(at)).length
      await strokeLine(async () => {
        const { markdown, payload } = parseFamd(await inkFile(at))
        const erased = { ...payload, ink: { ...payload.ink, strokes: payload.ink.strokes.filter((item) => item.id !== 'alt') } }
        if (at.endsWith('.fanote')) put(at, await archive(at, erased, await textOf(at)))
        else put(at.replace(/\.[^.]+$/u, '.famd'), serializeFamd(markdown, erased))
      })
      let found = []
      const kept = await until(async () => {
        found = await Promise.all([at, ...(at.endsWith('.fanote') ? files('Konflikt') : [])].map(inks))
        return found.some((ids) => ids.length === before - 1 && !ids.includes('alt')) && found.some((ids) => ids.length === before + 1)
          || found[0].length === before && !found[0].includes('alt')
      }, 'both changes are there', 20_000).then(() => true, () => false)
      ok(`${how}: a stroke another device erased meanwhile does not come back, and the new one is there`, kept, JSON.stringify(found))
    }
  }
  if (process.env.PART !== 'text') {
    await draw('a PDF without ink renamed', 'Leer.pdf', 'Gefuellt.pdf', () => rename('Leer.pdf', 'Gefuellt'))
    await draw('a PDF with ink moved', 'Blatt.pdf', 'Ziel/Blatt.pdf', () => move('Blatt.pdf', 'Ziel'))
    await draw('a PDF renamed, with the mouse', 'Maus.pdf', 'Zeiger.pdf', () => rename('Maus.pdf', 'Zeiger'), { pointerType: 'mouse' })
    await draw('a PDF with blank pages beside it renamed', 'Rand.pdf', 'Spalte.pdf', () => rename('Rand.pdf', 'Spalte'), { beside: true })
    await draw('a typed note renamed', 'Skizze.md', 'Entwurf.md', () => rename('Skizze.md', 'Entwurf'), { back: { act: () => rename('Entwurf.md', 'Skizze'), to: 'Skizze.md', shownAs: 'Skizze.md' }, after: { act: () => rename('Skizze.md', 'Bild'), to: 'Bild.md' } })
    await draw('a .famd renamed', 'Tafel.famd', 'Brett.famd', () => rename('Tafel.famd', 'Brett'), { after: { act: () => rename('Brett.famd', 'Schild'), to: 'Schild.famd' } })
    await draw('the folder above a typed note renamed', 'Regal/Band.md', 'Schrank/Band.md', () => rename('Regal', 'Schrank'), { after: { act: () => rename('Schrank', 'Kiste'), to: 'Kiste/Band.md' } })
    await draw('a .fanote renamed', 'Heft.fanote', 'Mappe.fanote', () => rename('Heft.md', 'Mappe'), { after: { act: () => rename('Mappe.md', 'Album'), to: 'Album.fanote' } })
  }
} catch (error) {
  const [open] = browser?.contexts()[0]?.pages().filter((candidate) => candidate.url().includes('index.html') && !candidate.url().includes('#')) ?? []
  if (process.env.FANOTES_SHOTS) await open?.screenshot({ path: path.join(process.env.FANOTES_SHOTS, 'end.png') }).catch(() => undefined)
  ok('the check ran to its end', false, error instanceof Error ? error.stack : String(error))
}
await end()
if (failed()) { console.error(`rename keeps input: ${failed()} failed`); process.exit(1) }
console.log(`rename keeps input: ${count()} checks passed`)
process.exit(0)

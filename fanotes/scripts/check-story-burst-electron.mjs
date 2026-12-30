// Stories take every key, however fast they come: 40 to 2,000 keys without a pause, a held key on a slow computer,
// typing on while the window hangs for 1 and 5 seconds, and leaving right after the last key. Letters used to be lost
// after about 50 keys without a pause (React stopped the key's handler with "maximum update depth").
// The yardstick for order and place: the same keys typed slowly give the same files.
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, quit, sleep, stop, until } from './lib/desktop-flow.mjs'

const { ok, failed, count } = createReporter()
const profile = createProfile('story-burst-', { storiesEnabled: true })
fs.mkdirSync(path.join(profile.vault, 'Deutsch'))
fs.writeFileSync(path.join(profile.vault, 'Start.md'), '# Start\n')
const folderPath = path.join(profile.vault, 'Deutsch')
const stories = () => fs.readdirSync(folderPath).filter((name) => name.endsWith('.story'))
/** The scenes on disk, in the order of the story: their paragraphs as text. */
const onDisk = (story) => {
  const manifest = JSON.parse(fs.readFileSync(path.join(folderPath, story, 'story.json'), 'utf8'))
  const ids = []
  const walk = (nodes) => { for (const node of nodes) { if (node.kind === 'scene') ids.push(node.id); walk(node.children ?? []) } }
  walk(manifest.binder)
  return ids.map((id) => {
    const file = path.join(folderPath, story, 'scenes', `${id}.json`)
    if (!fs.existsSync(file)) return []
    const { paragraphs } = JSON.parse(fs.readFileSync(file, 'utf8'))
    return paragraphs.filter((entry) => !entry.deleted).sort((left, right) => (left.order < right.order ? -1 : left.order > right.order ? 1 : 0)).map((entry) => (entry.runs ?? []).map((run) => run.text ?? '').join(''))
  })
}
const text = (story) => { try { return JSON.stringify(onDisk(story)) } catch { return 'unreadable' } }
/** The files once nothing more is written: the same for 1.5 s, or as wanted (at most 12 s). */
const saved = async (story, wanted = null) => {
  let last = text(story)
  let since = Date.now()
  const began = Date.now()
  while (last !== wanted && Date.now() - began < 12_000 && Date.now() - since < (wanted === null ? 1_500 : 4_000)) {
    await sleep(100)
    const now = text(story)
    if (now !== last) { last = now; since = Date.now() }
  }
  return last
}
/** Numbers in a row: a missing, doubled or misplaced key shows. */
const numbers = (keys, start = 0) => Array.from({ length: Math.ceil(keys / 5) }, (_, index) => `${String(1000 + start + index)} `).join('').slice(0, keys)
const firstDifference = (got, wanted) => { let at = 0; while (at < got.length && got[at] === wanted[at]) at += 1; return `${got.length} of ${wanted.length} characters, first difference at ${at}: "${got.slice(at, at + 24)}" instead of "${wanted.slice(at, at + 24)}"` }
const compare = (name, got, wanted) => ok(name, got === wanted, got === wanted ? '' : firstDifference(got, wanted))

const app = launch(profile)
let browser
try {
  const opened = await connect(app)
  browser = opened.browser
  const { page } = opened
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error).slice(0, 120)))
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  const autocorrect = (enabled) => page.evaluate((value) => localStorage.setItem('fanotes.writing.autocorrect.v1', JSON.stringify({ enabled: value })), enabled)
  await autocorrect(false)

  const CODES = { Enter: 13, Backspace: 8, Delete: 46, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35 }
  /** One key down and up, sent without waiting. `Shift+`, `Control+` in front as in Playwright; `ime:` and `dead:` stand for text the input method puts in. */
  const send = (token, held = false) => {
    if (token.startsWith('dead:')) return [cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Dead', code: 'Equal', windowsVirtualKeyCode: 221 }), cdp.send('Input.insertText', { text: token.slice(5) })]
    if (token.startsWith('ime:')) {
      const word = token.slice(4)
      return [...[...word].map((_, index) => cdp.send('Input.imeSetComposition', { text: word.slice(0, index + 1), selectionStart: index + 1, selectionEnd: index + 1 })), cdp.send('Input.insertText', { text: word })]
    }
    const parts = token.length > 1 ? token.split('+') : [token]
    const key = parts.pop()
    const control = parts.includes('Control')
    const modifiers = (control ? 2 : 0) | (parts.includes('Shift') ? 8 : 0)
    const letter = key.length === 1
    const base = { key, modifiers, code: letter ? (/[a-z]/iu.test(key) ? `Key${key.toUpperCase()}` : key === ' ' ? 'Space' : /\d/u.test(key) ? `Digit${key}` : '') : key, windowsVirtualKeyCode: CODES[key] ?? ({ '.': 190, ',': 188, '-': 189, '"': 222 }[key] ?? key.toUpperCase().charCodeAt(0)) }
    const typed = control ? undefined : letter ? key : key === 'Enter' ? '\r' : undefined
    return [
      cdp.send('Input.dispatchKeyEvent', { type: typed ? 'keyDown' : 'rawKeyDown', ...base, ...(typed ? { text: typed } : {}), ...(control && key === 'v' ? { commands: ['paste'] } : control && key === 'c' ? { commands: ['copy'] } : control && key === 'a' ? { commands: ['selectAll'] } : {}), autoRepeat: held }),
      ...(held ? [] : [cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...base })]),
    ]
  }
  const burst = (tokens) => Promise.all([...tokens].flatMap((token) => send(token)))
  const frames = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))
  const slowly = async (tokens) => { for (const token of tokens) { await Promise.all(send(token)); await frames() } }

  const intoText = async () => { await page.locator('.wm-page').first().click({ position: { x: 200, y: 320 } }); await until(() => page.evaluate(() => document.activeElement?.classList.contains('wm-input')), 'the text has the keys') }
  const newStory = async () => {
    const before = stories()
    const folder = page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Deutsch' }).first()
    await folder.hover()
    await folder.locator('button[aria-haspopup="menu"]').click({ force: true })
    await page.locator('.file-tree__context-menu button', { hasText: 'Neue Geschichte' }).click()
    await page.locator('.wm-page').first().waitFor({ timeout: 60_000 })
    await until(() => page.evaluate(() => window.__fanotesWriting?.settled), 'the story is laid out')
    await intoText()
    return stories().find((name) => !before.includes(name))
  }
  const leave = async () => { await page.locator('.wm-toolbar button').first().click(); await page.locator('.wm-root').waitFor({ state: 'detached' }) }

  // ── Without a pause ───────────────────────────────────────────────────
  let story = await newStory()
  const written = []
  const wanted = () => JSON.stringify([written])
  /** After a failed step the next one starts from what is there. */
  const step = async (name) => {
    const got = await saved(story, wanted())
    compare(name, got, wanted())
    if (got !== wanted()) written.splice(0, Infinity, ...onDisk(story)[0])
  }
  for (const keys of [40, 120, 300, 2000]) {
    if (written.length) await burst(['Enter'])
    written.push(numbers(keys, written.length * 1000))
    await burst(written.at(-1))
    await step(`${keys} keys without a pause are all in the file, in order`)
  }
  ok('the window shows the last of them', await page.evaluate((end) => document.querySelector('.wm-pages').textContent.replace(/\s+/gu, '').includes(end), written.at(-1).slice(-40).replace(/\s+/gu, '')))

  // ── A held key on a slow computer ─────────────────────────────────────
  await burst(['Enter'])
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 12 })
  const held = []
  for (let index = 0; index < 120; index += 1) { held.push(...send('m', true)); await sleep(33) }
  await Promise.all([...held, cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'm', code: 'KeyM', windowsVirtualKeyCode: 77 })])
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
  written.push('m'.repeat(120))
  await step('a key held for 4 seconds on a slow computer: every repeat is there')

  // ── The window hangs while the typing goes on ─────────────────────────
  for (const seconds of [1, 5]) {
    await burst(['Enter'])
    await page.evaluate((ms) => { setTimeout(() => { const end = performance.now() + ms; while (performance.now() < end) { /* hangs */ } }, 50) }, seconds * 1000)
    await sleep(100)
    const line = numbers(seconds * 60, 3000 + seconds * 100)
    const sent = []
    for (const key of line) { sent.push(...send(key)); await sleep(14) }
    await Promise.all(sent)
    written.push(line)
    await step(`typed on while the window hangs for ${seconds} s: everything arrives`)
  }
  // Copied before: the system's clipboard takes a moment, a paste a few keys after its copy may still find it empty.
  await burst(['Enter'])
  await slowly([...'kopiert', 'Shift+Home', 'Control+c', 'End'])
  await saved(story)
  await leave()

  // ── Fast and slow give the same ───────────────────────────────────────
  const script = [
    ...'Der erste Satz ist lang genug, dass er sicher über mehr als eine Zeile der Seite geht und umbricht.', 'Enter',
    ...'Zweiter Absatz', 'Backspace', 'Backspace', ...'xy', 'ArrowUp', 'Home', ...'A ', 'End', ...' Z', 'ArrowDown', 'End', 'Enter',
    ...'weg damit', 'Shift+Home', ...'ersetzt', 'Control+z', ...' neu', 'Control+v', ...' danach', 'dead:ê', 'ime:にほん', ...' weiter', 'Enter', 'Enter',
    ...'viertens', 'Control+ArrowLeft', ...'vor ', 'Shift+ArrowUp', ...'Q', 'Control+End', ...'Ende',
  ]
  // A long mixture nobody would think of, always the same one.
  const mixture = []
  let seed = 4711
  const random = (most) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % most }
  const others = ['Enter', 'Backspace', 'Backspace', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'Shift+ArrowLeft', 'Shift+ArrowUp', 'Control+ArrowLeft', 'Control+z', 'Control+y', 'Control+v']
  for (let index = 0; index < 400; index += 1) mixture.push(random(4) ? 'abcdefghijklmnopqrstuvwxyz '[random(27)] : others[random(others.length)])
  const both = async (tokens) => {
    const results = []
    for (const type of [slowly, burst]) {
      const name = await newStory()
      await type(tokens)
      results.push(await saved(name, results[0] ?? null))
      await leave()
    }
    return results
  }
  const [slow, fast] = await both(script)
  ok('the slow text has the pasted, the composed and the replaced part', ['neukopiert danach', 'にほん', 'ê'].every((part) => slow.includes(part)), slow.slice(0, 260))
  compare('letters, Enter, Backspace, arrows, replaced selections, undo, paste and an input method: fast gives the same as slow', fast, slow)
  const [slowMixture, fastMixture] = await both(mixture)
  compare('400 keys and commands in a wild order: fast gives the same as slow', fastMixture, slowMixture)
  await autocorrect(true)
  const sentences = [...'das ist der erste satz. er hat "worte" in anführung - und drei punkte... dann kommt ein fehlr und noch ein satz. so geht es weiter. ']
  const [slowCorrected, fastCorrected] = await both([...sentences, ...sentences])
  ok('the slow text is corrected', slowCorrected.includes('Das ist') && slowCorrected.includes('Er hat'), slowCorrected.slice(0, 200))
  compare('with autocorrect: fast gives the same as slow', fastCorrected, slowCorrected)
  await autocorrect(false)

  // ── Leaving right after the last key ──────────────────────────────────
  const press = async (locator) => {
    const box = await locator.boundingBox()
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2, button: 'left', clickCount: 1 }
    return () => [cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at }), cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at })]
  }
  story = await newStory()
  await slowly([...'eins'])
  await slowly(['Control+Shift+Enter', ...'zwei'])
  await until(async () => (await page.locator('.wm-binder-row.is-scene').count()) === 2, 'the second scene is in the list')
  const [first, second] = [numbers(200), numbers(200, 500)]
  const toFirst = await press(page.locator('.wm-binder-row.is-scene .wm-binder-title').first())
  const back = await press(page.locator('.wm-toolbar button').first())
  await Promise.all([...[...first].flatMap((key) => send(key)), ...toFirst()])
  await sleep(600)
  // The other scene opens with the caret at its start.
  await Promise.all([...[...second].flatMap((key) => send(key)), ...back()])
  await page.locator('.wm-root').waitFor({ state: 'detached' })
  const scenes = JSON.stringify([[`${second}eins`], [`zwei${first}`]])
  compare('another scene, then out of the story right after the last key: everything is in its own scene', await saved(story, scenes), scenes)

  // ── The fields beside the text ────────────────────────────────────────
  const inFields = await newStory()
  await page.locator('.wm-toolbar button[title="Seite, Formate und Notizen"]').click()
  await page.locator('.wm-inspector button', { hasText: 'Szene' }).first().click()
  const synopsis = page.locator('.wm-inspector textarea.wm-input-text').first()
  await synopsis.click()
  await burst(numbers(300))
  await page.locator('.wm-inspector input.wm-input-text').first().fill('Abreise')
  await until(() => page.evaluate(() => [...document.querySelectorAll('.wm-binder-title')].some((node) => node.textContent === 'Abreise')), 'the new title is in the list')
  compare('the field for the synopsis keeps every key', await synopsis.inputValue(), numbers(300))
  await synopsis.click()
  await burst(['Control+End'])
  await Promise.all([...[...numbers(300, 500)].flatMap((key) => send(key)), ...back()])
  await page.locator('.wm-root').waitFor({ state: 'detached' })
  const sceneNode = () => { const found = []; const walk = (nodes) => { for (const node of nodes) { if (node.kind === 'scene') found.push(node); walk(node.children ?? []) } }; walk(JSON.parse(fs.readFileSync(path.join(folderPath, inFields, 'story.json'), 'utf8')).binder); return found[0] }
  compare('and all of it is in the file when the story is left right after the last key', JSON.stringify([sceneNode().title, sceneNode().synopsis]), JSON.stringify(['Abreise', numbers(300) + numbers(300, 500)]))

  // ── Search and replace right behind the typing ────────────────────────
  const searched = await newStory()
  await burst([...'Hund und Hund ', ...numbers(200), 'Enter', ...'der Hund', 'Home', 'Control+f', ...'Hund'])
  const field = page.locator('.wm-find input').first()
  compare('typed on into the search: every letter is in its field', await field.inputValue(), 'Hund')
  await burst(['Control+h'])
  await page.locator('.wm-find input[placeholder="Ersetzen durch"]').fill('Kater')
  await page.locator('.wm-find button', { hasText: /^Ersetzen$/u }).click()
  const replaced = JSON.stringify([[`Hund und Hund ${numbers(200)}`, 'der Kater']])
  compare('"Ersetzen" changes the one at the cursor', await saved(searched, replaced), replaced)
  await page.keyboard.press('Escape')
  await leave()

  const sheets = await newStory()
  await page.locator('.wm-toolbar button[title="Seite, Formate und Notizen"]').click()
  const manifestOf = () => JSON.parse(fs.readFileSync(path.join(folderPath, sheets, 'story.json'), 'utf8'))
  for (const [name, field, inFile] of [
    ['header', page.locator('.wm-hf-fields input').first(), () => manifestOf().page.header.left],
    ['scene break', page.locator('.wm-inspector label', { hasText: 'Szenenwechsel' }).locator('input'), () => manifestOf().page.sceneBreak],
  ]) {
    await field.click()
    await burst(['Control+a', ...numbers(300)])
    await until(() => inFile() === numbers(300), 'saved', 4_000).catch(() => {})
    compare(`the field for the ${name} keeps every key`, inFile(), numbers(300))
  }
  await page.locator('.wm-toolbar button[aria-label="Figuren"]').click()
  const people = path.join(folderPath, sheets, 'bible', 'characters')
  const person = (name) => fs.existsSync(people) ? fs.readdirSync(people).map((file) => JSON.parse(fs.readFileSync(path.join(people, file), 'utf8'))).find((entry) => entry.name === name) : undefined
  for (const name of ['Berta', 'Anna']) {
    await page.locator('.wm-bible aside > button').click()
    await page.locator('.wm-sheet-name').fill(name)
    await until(() => person(name), `${name} is saved`)
  }
  const other = page.locator('.wm-bible aside li button', { hasText: 'Berta' })
  await other.waitFor()
  const aliases = Array.from({ length: 60 }, (_, index) => String(1000 + index))
  await page.locator('.wm-sheet-row input').nth(1).click()
  await burst(aliases.join(','))
  await page.locator('.wm-sheet-notes textarea').click()
  await until(() => person('Anna').aliases?.length === aliases.length, 'saved', 4_000).catch(() => {})
  compare('"Auch genannt" keeps every key, the commas too', JSON.stringify(person('Anna').aliases), JSON.stringify(aliases))
  await burst(numbers(300))
  // In one go, before the next frame and with the keyboard still in the notes: a last word, then the other figure.
  await page.evaluate(() => {
    document.execCommand('insertText', false, 'Ende')
    const row = [...document.querySelectorAll('.wm-bible aside li button')].find((node) => node.textContent.includes('Berta'))
    row.click()
  })
  await until(async () => await page.locator('.wm-sheet-name').inputValue() === 'Berta', 'the other figure is shown')
  await until(() => person('Anna').notes === `${numbers(300)}Ende`, 'saved', 4_000).catch(() => {})
  await sleep(800)
  compare('another figure chosen in the same moment: the notes are with the first one', person('Anna').notes, `${numbers(300)}Ende`)
  compare('and not with the other', String([person('Berta').notes ?? '', await page.locator('.wm-sheet-notes textarea').inputValue()]), ',')
  await page.locator('.wm-toolbar button[aria-label="Manuskript"]').click()
  await leave()

  const last = await newStory()
  const line = numbers(300)
  const closing = Promise.allSettled([...line].flatMap((key) => send(key)))
  await quit(app, page)
  await closing
  compare('the window closed right after the last key: everything is in the file', text(last), JSON.stringify([[line]]))
  compare('and the story left before is as it was', text(story), scenes)
  ok('no error in the window', errors.length === 0, `${errors.length}: ${errors[0] ?? ''}`)
} catch (error) {
  ok('the check ran to its end', false, error.stack)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `story keys: ${failed()} of ${count()} failed` : `story keys: ${count()} checks passed`)
process.exit(failed() ? 1 : 0)

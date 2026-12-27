// The live co-editing binding in real Chromium: three MarkdownEditors (two writers, one read-only reader) on one shared
// note through an in-page relay. Concurrent typing, remote cursors with names, per-user undo, the editor reporting merged
// text for autosave, external (file watcher) content updates without loops or duplicates, and read-only receiving.
// Skipped with FANOTES_SKIP_BROWSER=1 or without a browser.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'

const chromium = process.env.FANOTES_CHROMIUM ?? '/usr/bin/chromium'
const playwrightEntry = process.env.PLAYWRIGHT_CORE ?? '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core/index.mjs'
if (process.env.FANOTES_SKIP_BROWSER === '1' || !existsSync(chromium) || !existsSync(playwrightEntry)) {
  console.log('live collaboration editor check skipped (no chromium / playwright-core)')
  process.exit(77)
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({
  root,
  appType: 'spa',
  logLevel: 'error',
  cacheDir: mkdtempSync(join(tmpdir(), 'fanotes-live-vite-')),
  server: { host: '127.0.0.1', port: 0, fs: { strict: false } },
})
await server.listen()
const { chromium: browserType } = await import(pathToFileURL(playwrightEntry).href)
const browser = await browserType.launch({ executablePath: chromium, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] })
const errors = []
const failures = []
try {
  const context = await browser.newContext({ viewport: { width: 1500, height: 700 }, locale: 'en-US' })
  const page = await context.newPage()
  page.on('pageerror', (error) => errors.push(String(error)))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/scripts/live-collab-harness/index.html`, { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => window.__ready === true && document.querySelectorAll('.cm-editor').length === 3, null, { timeout: 30_000 })
  // The live extension is added after a dynamic import; wait until the first editor reports the shared text and is bound.
  const focusEditor = (name) => page.evaluate((who) => { const index = window.__peers.findIndex((peer) => peer.name === who); window.__views()[index].focus() }, name)
  const text = (index) => page.evaluate((i) => window.__text(i), index)
  const same = async (what) => {
    await page.waitForFunction(() => { const [a, b, c] = [0, 1, 2].map((i) => window.__text(i)); return a === b && b === c }, null, { timeout: 5000 }).catch(() => undefined)
    const [a, b, c] = [await text(0), await text(1), await text(2)]
    assert.equal(b, a, `${what}: Ben matches Anna`)
    assert.equal(c, a, `${what}: the reader matches too`)
    return a
  }
  await page.waitForTimeout(800)
  assert.equal(await same('joined'), 'Titel\n\nErster Absatz.\n')

  // Typing in one editor appears in the others (real keyboard events).
  await focusEditor('Anna_F')
  await page.keyboard.press('Control+End')
  await page.keyboard.type('Anna tippt. ')
  await page.waitForFunction(() => window.__text(1).includes('Anna tippt. ') && window.__text(2).includes('Anna tippt. '), null, { timeout: 3000 })
  const arrived = await page.evaluate(() => { const start = performance.now(); return start })
  void arrived

  // Concurrent edits in the same tick from both writers merge without loss.
  await page.evaluate(() => {
    const [a, b] = window.__views()
    a.dispatch({ changes: { from: 0, insert: 'AAA ' }, userEvent: 'input.type' })
    b.dispatch({ changes: { from: b.state.doc.length, insert: ' BBB' }, userEvent: 'input.type' })
  })
  const merged = await same('concurrent')
  assert.ok(merged.startsWith('AAA Titel'), merged)
  assert.ok(merged.endsWith(' BBB'), merged)
  assert.equal(merged.split('AAA').length - 1, 1)
  assert.equal(merged.split('BBB').length - 1, 1)

  // The editor reports merged text to the app (autosave) exactly as for local typing.
  await page.waitForTimeout(300)
  const bChanges = await page.evaluate(() => window.__changes(1))
  assert.ok(bChanges.some((value) => value.startsWith('AAA Titel')), 'Ben\'s editor reported Anna\'s edit to the app')

  // Remote cursor with a name appears in the other editor.
  await focusEditor('Ben_K')
  await page.keyboard.press('Control+Home')
  await page.waitForSelector('[data-peer="Anna_F"] .cm-ySelectionCaret', { timeout: 3000 })
  const label = await page.textContent('[data-peer="Anna_F"] .cm-ySelectionCaret .cm-ySelectionInfo')
  assert.equal(label?.trim(), 'Ben_K', 'the other person\'s caret carries their username')
  await page.waitForSelector('[data-peer="Cleo_R"] .cm-ySelectionCaret', { timeout: 3000 })

  // Undo is per user: Anna's undo removes only Anna's last edit.
  await page.evaluate(() => {
    const [a, b] = window.__views()
    a.dispatch({ changes: { from: a.state.doc.length, insert: ' ANNA-LAST' }, userEvent: 'input.type' })
    b.dispatch({ changes: { from: 0, insert: 'BEN-LAST ' }, userEvent: 'input.type' })
  })
  await same('before undo')
  await focusEditor('Anna_F')
  await page.keyboard.press('Control+z')
  await page.waitForTimeout(400)
  const afterUndo = await same('after undo')
  assert.ok(!afterUndo.includes('ANNA-LAST'), 'Anna\'s own edit was undone')
  assert.ok(afterUndo.includes('BEN-LAST'), 'Ben\'s edit survived Anna\'s undo')

  // The reader receives live text but cannot change anything.
  assert.equal(await page.getAttribute('[data-peer="Cleo_R"] .cm-content', 'contenteditable'), 'false', 'a read-only editor is not editable')
  assert.equal(await page.getAttribute('[data-peer="Ben_K"] .cm-content', 'contenteditable'), 'true')
  // Even a programmatic edit on a reader never leaves the device.
  await page.evaluate(() => { const view = window.__views()[2]; view.dispatch({ changes: { from: 0, insert: 'READER-ATTEMPT' } }) })
  await page.waitForTimeout(400)
  assert.ok(!(await text(0)).includes('READER-ATTEMPT') && !(await text(1)).includes('READER-ATTEMPT'), 'a read-only edit is never sent')
  await page.evaluate(() => { const view = window.__views()[2]; view.dispatch({ changes: { from: 0, to: 'READER-ATTEMPT'.length, insert: '' } }) })

  // A file-watcher style update of the content prop that equals the live text changes nothing (no loop, no duplicate).
  const posts = await page.evaluate(() => window.__posts())
  await page.evaluate(() => window.__setContent(1, window.__text(1)))
  await page.waitForTimeout(400)
  assert.equal(await text(1), afterUndo)
  assert.equal(await page.evaluate(() => window.__posts()), posts, 'echoing the editor\'s own text back sends nothing')
  // An external change (a pulled file) becomes one ordinary edit that reaches the others exactly once.
  await page.evaluate(() => window.__setContent(1, `${window.__text(1)}\nVon der Datei.`))
  await page.waitForFunction(() => window.__text(0).endsWith('Von der Datei.'), null, { timeout: 3000 })
  const final = await same('file update')
  assert.equal(final.split('Von der Datei.').length - 1, 1)

  // Idle: nothing is sent while nobody types.
  const idle = await page.evaluate(() => window.__posts())
  await page.waitForTimeout(1500)
  assert.equal(await page.evaluate(() => window.__posts()), idle, 'no traffic while idle')

  // ---- typing while the note is being joined (the editor is locked) ----
  const locked = async () => {
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/scripts/live-collab-harness/index.html?join`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => window.__ready === true && document.querySelectorAll('.cm-editor').length === 1, null, { timeout: 30_000 })
    assert.equal(await page.getAttribute('.cm-content', 'contenteditable'), 'false', 'the editor is locked during the join')
  }
  const focused = () => page.evaluate(() => document.activeElement?.className.includes('cm-content') ?? false)
  const until = (expected, what) => page.waitForFunction((value) => window.__text(0) === value, expected, { timeout: 3000 }).catch(() => undefined)
    .then(async () => assert.equal(await text(0), expected, what))
  const LOCAL = 'Titel\n\nErster Absatz.\n'

  // Typed at a click in the middle, corrected, moved and typed at a second place; the join brings other lines.
  await locked()
  await page.locator('.cm-line').first().click()
  await page.keyboard.press('End')
  await page.keyboard.type(' einz')
  await page.keyboard.press('Backspace')
  await page.keyboard.type('s')
  await page.keyboard.press('ArrowLeft')
  await page.keyboard.type('-')
  await page.locator('.cm-line').nth(2).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' zwei')
  await page.keyboard.press('Enter')
  await page.keyboard.type('drei')
  assert.equal(await text(0), LOCAL, 'nothing goes into the note before the join')
  await page.evaluate(() => window.__joined('Neu von Ben\nTitel\n\nErster Absatz.\nEnde von Ben\n'))
  await until('Neu von Ben\nTitel ein-s\n\nErster Absatz. zwei\ndrei\nEnde von Ben\n', 'typed once, each at its place, beside the shared text')
  assert.ok(await focused(), 'the editor still has the focus')
  await page.keyboard.type(' vier')
  await until('Neu von Ben\nTitel ein-s\n\nErster Absatz. zwei\ndrei vier\nEnde von Ben\n', 'typing goes on at the caret without a click')
  assert.equal(await page.evaluate(() => window.__shared()), await text(0), 'the session has the same text')

  // Clicked, then somewhere else: the text goes in, the focus stays where the person is.
  await locked()
  await page.locator('.cm-line').first().click()
  await page.keyboard.press('End')
  await page.keyboard.type('X')
  await page.locator('#elsewhere').click()
  await page.evaluate(() => window.__joined('Titel\n\nErster Absatz.\n'))
  await until('TitelX\n\nErster Absatz.\n', 'typed text arrives')
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'elsewhere', 'the focus is not taken back')

  // The join fails: the note is an ordinary one again.
  await locked()
  await page.locator('.cm-line').first().click()
  await page.keyboard.press('End')
  await page.keyboard.type('Y')
  await page.evaluate(() => window.__joinState({ joining: false }))
  await until('TitelY\n\nErster Absatz.\n', 'typed text stays without a session')
  await page.keyboard.type('Z')
  await until('TitelYZ\n\nErster Absatz.\n', 'and typing goes on')

  // Left before the join is done: the app gets the text.
  await locked()
  await page.locator('.cm-line').first().click()
  await page.keyboard.press('End')
  await page.keyboard.type('W')
  await page.evaluate(() => window.__joinState({ shown: false }))
  await page.waitForFunction(() => window.__appText() === 'TitelW\n\nErster Absatz.\n', null, { timeout: 3000 })

  const typeAtFirstLine = async (what) => {
    await locked()
    await page.locator('.cm-line').first().click()
    await page.keyboard.press('End')
    await page.keyboard.type(what)
  }
  const asides = () => page.evaluate(() => window.__asides)
  const appText = () => page.evaluate(() => window.__appText())
  const scene = async (name, run) => { try { await run() } catch (error) { failures.push(`${name}: ${error.message.split('\n').slice(0, 12).join(' | ')}`) } }

  await scene('the join ends read-only', async () => {
    await typeAtFirstLine('R')
    await page.evaluate(() => window.__joined('Titel\n\nErster Absatz.\n', false))
    await page.waitForFunction(() => window.__asides.length > 0, null, { timeout: 3000 }).catch(() => undefined)
    assert.deepEqual(await asides(), ['TitelR\n\nErster Absatz.\n'], 'what was typed is set aside as soon as the note is bound')
    await page.evaluate(() => window.__joinState({ shown: false }))
    await page.waitForTimeout(200)
    assert.equal(await appText(), LOCAL, 'the note of a reader stays as it is')
    assert.equal(await page.evaluate(() => window.__shared()), LOCAL, 'and so does the session')
    assert.equal((await asides()).length, 1, 'one copy')
  })
  await scene('the right to write is lost during the join', async () => {
    await typeAtFirstLine('S')
    await page.evaluate(() => window.__joinState({ joining: false, locked: true, mayWrite: false }))
    await page.waitForTimeout(200)
    await page.evaluate(() => window.__joinState({ shown: false }))
    await page.waitForTimeout(200)
    assert.deepEqual(await asides(), ['TitelS\n\nErster Absatz.\n'])
    assert.equal(await appText(), LOCAL)
  })
  await scene('saved in the middle of the join', async () => {
    await typeAtFirstLine('A')
    // What the editor reported in the very call: the page itself is drawn a moment later.
    assert.equal(await page.evaluate(() => { window.__editor.current.settleHeldTyping(); return window.__reported }), 'TitelA\n\nErster Absatz.\n', 'the app has the text at once')
    assert.equal(await page.getAttribute('.cm-content', 'contenteditable'), 'false', 'the join goes on')
    await page.keyboard.type('B')
    await page.evaluate(() => window.__joined('Titel\n\nErster Absatz.\nBen\n'))
    await until('TitelAB\n\nErster Absatz.\nBen\n', 'both parts once, beside the other text')
    assert.ok(await focused(), 'the focus stays')
  })
  await scene('ordinary typing is booked by the same call', async () => {
    await locked()
    await page.evaluate(() => window.__joinState({ joining: false }))
    await page.waitForFunction(() => document.querySelector('.cm-content').getAttribute('contenteditable') === 'true')
    // In one task: the editor's own report comes later and is not what is seen here.
    const booked = await page.evaluate(() => {
      const view = window.__views()[0]
      view.dispatch({ changes: { from: 5, insert: 'O' }, userEvent: 'input.type' })
      const before = window.__reported
      window.__editor.current.settleHeldTyping()
      return [before ?? null, window.__reported ?? null]
    })
    assert.deepEqual(booked, [null, 'TitelO\n\nErster Absatz.\n'])
  })
  await scene('typed over a selection the join changed', async () => {
    for (const key of ['n', 'Backspace']) {
      await locked()
      await page.locator('.cm-line').first().click()
      await page.keyboard.press('Control+a')
      await page.keyboard.press(key)
      await page.keyboard.type('eu')
      await page.evaluate(() => window.__joined('Titel\n\nBens Absatz.\n\nErster Absatz.\n'))
      await until(`Titel\n\nBens Absatz.\n\nErster Absatz.\n${key === 'n' ? 'neu' : 'eu'}`, `${key}: nothing of the other person goes`)
    }
    await locked()
    await page.locator('.cm-line').first().click()
    await page.keyboard.press('Control+a')
    await page.keyboard.type('neu')
    await page.evaluate(() => window.__joined('Titel\n\nErster Absatz.\n'))
    await until('neu', 'an unchanged selection is replaced')
  })
  await scene('paste and Tab', async () => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'])
    await typeAtFirstLine('1')
    await page.evaluate(() => navigator.clipboard.writeText('zwei\r\ndrei'))
    await page.keyboard.press('Control+v')
    await page.keyboard.press('Tab')
    assert.ok(await focused(), 'Tab stays in the note while keys wait')
    await page.keyboard.type('4')
    await page.evaluate(() => window.__joined('Titel\n\nErster Absatz.\n'))
    await page.waitForFunction(() => /4/u.test(window.__text(0)), null, { timeout: 3000 }).catch(() => undefined)
    assert.match(await text(0), /^Titel1zwei\n\s*drei\s*4\n\nErster Absatz\.\n$/u)
  })
  // Typed while the note was still being opened (lib/editorHandoff): the editor that mounts may be locked for the join or for good.
  const typedBefore = async (path, state) => {
    await locked()
    await page.evaluate(() => { window.__lost.length = 0; window.__reported = undefined })
    await page.locator('.cm-line').first().click()
    await page.evaluate((chosen) => { window.__choose(chosen, true); window.__joinState({ shown: false }) }, path)
    await page.waitForFunction(() => !document.querySelector('.cm-content'))
    await page.keyboard.type('abx')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Enter')
    await page.keyboard.type('c')
    await page.evaluate((next) => window.__joinState({ shown: true, ...next }), { path, ...state })
    await page.waitForSelector('.cm-content')
    await page.waitForTimeout(200)
  }
  await scene('typed before the note of a friend is there', async () => {
    await typedBefore('Friend.md', { joining: true })
    assert.equal(await text(0), LOCAL, 'nothing goes into the note before the join')
    await page.keyboard.type('d')
    await page.evaluate(() => window.__joined('Titel\n\nErster Absatz.\nBen\n'))
    await until('ab\ncdTitel\n\nErster Absatz.\nBen\n', 'typed once, in order, beside the shared text')
    assert.equal(await page.evaluate(() => window.__shared()), await text(0), 'the session has the same text')
    assert.deepEqual(await page.evaluate(() => window.__lost), [])
  })
  await scene('typed before a note that may not be written is there', async () => {
    await typedBefore('Reader.md', { joining: false, locked: true, mayWrite: false })
    assert.equal(await text(0), LOCAL, 'the note stays as it is')
    assert.equal(await page.evaluate(() => window.__reported ?? null), null, 'nothing is written')
    assert.deepEqual(await page.evaluate(() => window.__lost), ['ab c'], 'what was not taken is named')
  })
  await scene('undo that waited reaches behind the note\'s earlier history', async () => {
    // Three steps typed in the note, which is then left: it comes back with its history.
    await locked()
    await page.evaluate(() => window.__joinState({ joining: false, path: 'History.md' }))
    await page.waitForFunction(() => document.querySelector('.cm-content')?.getAttribute('contenteditable') === 'true')
    await page.evaluate(() => { window.__joinState({ shown: false }) })
    await page.waitForFunction(() => !document.querySelector('.cm-content'))
    await page.evaluate(() => { window.__joinState({ shown: true }) })
    await page.waitForSelector('.cm-content')
    await page.locator('.cm-line').first().click()
    await page.keyboard.press('End')
    for (const step of ['1', '2', '3']) { await page.keyboard.type(step); await page.waitForTimeout(650) }
    assert.equal(await text(0), 'Titel123\n\nErster Absatz.\n')
    await page.evaluate(() => { window.__choose('History.md', true); window.__joinState({ shown: false }) })
    await page.waitForFunction(() => !document.querySelector('.cm-content'))
    await page.keyboard.type('a')
    for (const key of ['Control+z', 'Control+z', 'b', 'Enter', 'c']) await page.keyboard.press(key)
    await page.evaluate(() => window.__joinState({ shown: true }))
    await page.waitForSelector('.cm-content')
    await until('Titel12b\nc\n\nErster Absatz.\n', 'a and 3 are undone, everything typed after that is there')
  })
  await scene('a change in no history when Enter waited', async () => {
    assert.equal(await page.evaluate(() => window.__typeUnrecorded()), '>a\nbalt')
  })
  await page.evaluate(() => window.__joinState({ path: undefined }))
  await scene('two thousand keys', async () => {
    await typeAtFirstLine('')
    await page.evaluate(() => { const target = document.querySelector('.cm-content'); for (let index = 0; index < 2000; index += 1) target.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true })) })
    const started = Date.now()
    await page.evaluate(() => window.__joined('Titel\n\nErster Absatz.\n'))
    await page.waitForFunction(() => window.__text(0).startsWith(`Titel${'x'.repeat(2000)}\n`), null, { timeout: 30_000 })
    assert.ok(Date.now() - started < 2_000, `in ${Date.now() - started} ms`)
  })
  await scene('the live part cannot be loaded', async () => {
    await page.route('**/collab/liveEditor*', (route) => route.abort())
    await typeAtFirstLine('F')
    await page.evaluate(() => window.__joined('Titel\n\nErster Absatz.\n'))
    await until('TitelF\n\nErster Absatz.\n', 'typed all the same')
    await page.keyboard.type('G')
    await until('TitelFG\n\nErster Absatz.\n', 'and typing goes on')
    await page.unroute('**/collab/liveEditor*')
  })
  assert.deepEqual(failures, [], 'scenes')
  assert.deepEqual(errors, [], 'no page errors')
  console.log('live collaboration editor checks passed')
} finally {
  await browser.close()
  await server.close()
  setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref()
}

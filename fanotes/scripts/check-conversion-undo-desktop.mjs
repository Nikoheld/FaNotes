// "Als Text einfügen" from the conversion card, in the real app with real mouse, key and pen-button events:
//   clear    "Zeichnung nach Einfügen behalten" off: the ink leaves the page AND the file, never before its text is in the
//            file; a restart does not bring it back; a drawing beside the words stays
//   undo     pen mode, Ctrl+Z: text gone and ink back, then stroke by stroke; Ctrl+Y the other way (setting off)
//   drawnon  a stroke, and a stroke with one more Ctrl+Z, while the undone text waits for its ink to be saved
//   second   the page is converted and inserted again while the first text still waits
//   keep     the same with the setting on, and Ctrl+Z / Ctrl+Y with the keyboard in the text
//   typed    text typed after the insertion survives the undo; an inserted text that was edited stays, its ink comes back
//   fails    the note cannot be written: the ink stays on the page and in the file
//   fanote   clear + undo in a `.fanote` archive
//   arrives  another device's stroke comes in during the insertion and during its undo
//   reopened undo and redo in a note that was left or closed in between: the ink or its text is always there
//   gap      ink writes are slow: the files hold the ink or the text at every moment, and after a kill as well
//   inkfails ink cannot be written: the text stays in the file and the user is told
//   CONVERSION_UNDO_ONLY=clear,undo   runs only these parts (all run side by side, each in its own app)
// Real Electron under Xvfb, temp profiles, made-up notes. Needs `vite build` (dist/), xvfb-run, playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, openFile, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'
import { convertFixtureVault } from './lib/fanote-fixture.mjs'
import { buildConvertPage } from './lib/convert-page-fixture.mjs'
import { Page } from './lib/recognition-bench-pages.mjs'

const has = (command) => Boolean(spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim())
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : ''
if (skip) { console.log(`conversion undo: skipped (${skip})`); process.exit(77) }

const require = createRequire(import.meta.url)
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')
const { ok, failed, count } = createReporter()
process.env.FANOTES_TEST_INK_WRITES = '1'
process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --require=${path.join(root, 'scripts', 'lib', 'slow-ink-writes.cjs')}`
const AT = '2026-12-01T00:00:00.000Z'
const WRITERS = JSON.parse(fs.readFileSync(path.join(root, 'scripts/fixtures/recognition-bench-ink.json'), 'utf8')).writers
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version
const template = buildConvertPage(60).strokes[0]
const LINE = 'Schmetterling im Garten'
const WORD = /Schmetterling/u

/** A handwritten line, and with `drawing` a stroke of the drawing mode beside it. */
const notePage = (drawing) => {
  const sheet = new Page(3)
  sheet.write(WRITERS.tst_UPV_W18, LINE, { x: 100, y: 200, size: 16 })
  const page = sheet.done('a', 'text', 'de')
  const strokes = page.strokes.map((stroke, index) => ({ ...template, ...stroke, id: `s${index}`, points: stroke.points.map((point) => ({ ...template.points[0], ...point })) }))
  if (drawing) strokes.push({ ...strokes[0], id: 'art', purpose: 'art', brush: 'fineliner', points: Array.from({ length: 30 }, (_, k) => ({ ...template.points[0], x: 0.6 + 0.05 * Math.cos(k / 4), y: 0.5 + 0.03 * Math.sin(k / 4), t: k * 8 })) })
  return { strokes, ink: { schemaVersion: 1, title: 'x', paperStyle: 'plain', sourceWidth: page.width, sourceHeight: page.height, createdAt: AT, updatedAt: AT, strokes } }
}

const scene = async (name, { keep, drawing = false, fanote = false, md = false }, run) => {
  const profile = createProfile(`conversion-undo-${name}-`, {
    diagnosticsNoticeSeen: true, experimentalHandwritingToText: true, experimentalHandwritingToTextSeenVersion: version, recognitionLanguage: 'de', recognitionMode: 'text',
    keepDrawingAfterInsert: keep, experimentalFanoteFormat: fanote,
  })
  const file = path.join(profile.vault, fanote ? 'Heft.fanote' : 'Heft.famd')
  const { ink, strokes } = notePage(drawing)
  const source = serializeFamd('# Heft\n\nAnfang\n', { ...emptyFamdPayload(AT), paperStyle: 'plain', textFields: [], ink })
  fs.writeFileSync(path.join(profile.vault, 'Start.md'), '# Start\n')
  fs.writeFileSync(path.join(profile.vault, 'Heft.famd'), source)
  if (md) fs.writeFileSync(path.join(profile.vault, 'Heft.md'), '# Heft\n\nAnfang\n')
  if (fanote) await convertFixtureVault(profile.vault)

  let app = null
  let browser = null
  let page = null
  const h = {
    file, profile, own: strokes.length,
    get page() { return page },
    ok: (label, pass, detail) => ok(`${name}: ${label}`, pass, detail),
    disk: async () => {
      const text = fanote ? Buffer.from(await (await store.readFanoteFile(file)).archive.read('note.famd')).toString('utf8') : fs.readFileSync(file, 'utf8')
      const { markdown, payload } = parseFamd(text)
      return { text: md ? fs.readFileSync(path.join(profile.vault, 'Heft.md'), 'utf8') : markdown, ink: payload?.ink?.strokes?.length ?? 0 }
    },
    board: () => page.evaluate(() => (window.__beautifyStrokes?.() ?? []).length),
    shown: () => page.evaluate(() => [...document.querySelectorAll('.unified-paper .cm-content .cm-line')].map((line) => line.textContent).join('\n')),
    start: async () => {
      app = launch(profile)
      ;({ browser, page } = await connect(app))
      await dismissNotices(page)
      await page.evaluate(() => { window.__beautifyTest = true; document.hasFocus = () => true })
      await openFile(page, 'Heft')
      await page.locator('.unified-paper .cm-content').first().waitFor({ state: 'visible', timeout: 30_000 })
      await sleep(1500)
    },
    /** How the app's ink writes behave from now on: `{ delay }`, `{ fail }`, null for normal. */
    inkHeld: () => fs.existsSync(path.join(profile.configHome, 'ink-held.log')),
    inkWrites: (order) => { const at = path.join(profile.configHome, 'ink-writes.json'); if (order) fs.writeFileSync(at, JSON.stringify(order)); else fs.rmSync(at, { force: true }) },
    /** The power goes. */
    kill: async () => {
      app.ending = true
      process.kill(-app.child.pid, 'SIGKILL')
      await until(() => app.exit !== null, 'the app was killed'); await sleep(500)
      await browser.close().catch(() => {})
    },
    /** Every state of the file from now until the returned function is called. */
    watch: () => {
      const seen = []
      let on = true
      const loop = (async () => { while (on) { const disk = await h.disk().catch(() => null); if (disk) seen.push(disk); await sleep(8) } })()
      return async () => { on = false; await loop; return seen }
    },
    /** The ink or its text is on the page and in the file. */
    either: async (label) => {
      await sleep(2500)
      const disk = await h.disk()
      const [board, shown] = [await h.board(), WORD.test(await h.shown())]
      return h.ok(label, (board >= strokes.length || shown) && (disk.ink >= strokes.length || WORD.test(disk.text)), `board ${board}/${shown}, file ${disk.ink}/${WORD.test(disk.text)}`)
    },
    end: async () => { await quit(app, page); await stop(app, browser) },
    penOn: () => page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'))),
    pen: async (on) => {
      for (let tries = 0; tries < 4 && await h.penOn() !== on; tries += 1) { await page.keyboard.press('Control+d'); await sleep(900) }
      if (await h.penOn() !== on) throw new Error(`pen mode ${on}`)
    },
    /** Two short lines with the mouse, far below the writing. */
    draw: async (lines = 2) => {
      // The flag that shows the strokes also tidies new handwriting, which is an undo step of its own: off while drawing.
      await page.evaluate(() => { window.__beautifyTest = false })
      const box = await page.locator('.unified-note-view').first().boundingBox()
      for (const row of [0, 1].slice(0, lines)) {
        const x = box.x + 330
        const y = box.y + box.height - 150 + row * 40
        // The pen layer has to be what the mouse meets there: a message or a page still being laid out may lie over it.
        const met = () => page.evaluate(([left, top]) => { const node = document.elementFromPoint(left, top); return node?.closest('.lw-canvas-surface.tool-pen') ? '' : `${node?.tagName}.${node?.getAttribute('class')}` }, [x, y])
        for (let tries = 0; tries < 60 && await met(); tries += 1) await sleep(250)
        const over = await met()
        if (over) throw new Error(`nothing can be drawn at ${x}/${y}, there is ${over}`)
        await page.mouse.move(x, y); await page.mouse.down()
        for (let step = 1; step <= 12; step += 1) await page.mouse.move(x + step * 6, y + Math.sin(step) * 5)
        await page.mouse.up(); await sleep(lines > 1 ? 900 : 100)
      }
      await page.evaluate(() => { window.__beautifyTest = true })
    },
    convert: async () => {
      await page.locator('button[aria-label="Mehr Werkzeuge"]').first().click()
      await page.locator('[role="menuitem"]:has-text("Seite konvertieren"), button:has-text("Seite konvertieren")').first().click({ timeout: 20_000 })
      await page.waitForFunction(() => document.querySelector('.lw-conversion-panel textarea')?.value && !document.querySelector('[data-testid="conversion-progress"]'), null, { timeout: 240_000 })
    },
    insert: () => page.locator('.lw-conversion-panel .lw-primary-action').click(),
    key: async (key) => { await page.keyboard.press(key); await sleep(700) },
    /** Board and file agree with what is expected, within the autosave. */
    reaches: async (label, inkCount, text) => {
      const good = async () => { const disk = await h.disk().catch(() => null); return disk && disk.ink === inkCount && WORD.test(disk.text) === text && await h.board() === inkCount && WORD.test(await h.shown()) === text }
      const pass = await until(good, label, 15_000, 250).then(() => true, () => false)
      const disk = await h.disk()
      return h.ok(label, pass, `want ${inkCount}/${text}; file ${disk.ink}/${WORD.test(disk.text)}, board ${await h.board()}/${WORD.test(await h.shown())}`)
    },
  }
  try {
    await h.start()
    await run(h)
  } catch (error) {
    h.ok('runs to its end', false, String(error?.stack ?? error).slice(0, 280))
  } finally {
    if (process.env.FANOTES_SHOT_DIR) await page?.screenshot({ path: path.join(process.env.FANOTES_SHOT_DIR, `conversion-undo-${name}.png`) }).catch(() => {})
    await h.end().catch(() => {})
    profile.dispose()
  }
}

/** Pen mode: back through the conversion and the drawn strokes, and forward again. `left`: the ink that stays after the insertion. */
const undoAndRedo = async (h, total, left) => {
  await h.key('Control+z'); await h.reaches('Ctrl+Z takes the text out and the ink is there', total, false)
  await h.key('Control+z'); await h.reaches('the next Ctrl+Z takes back the last stroke', total - 1, false)
  await h.key('Control+z'); await h.reaches('and the next the one before', total - 2, false)
  await h.key('Control+y'); await h.key('Control+Shift+z'); await h.reaches('redo brings both strokes back', total, false)
  await h.key('Control+y'); await h.reaches('and then the text', left, true)
}

const scenes = {
  clear: () => scene('clear', { keep: false, drawing: true }, async (h) => {
    await h.pen(true); await h.convert()
    // Every state of the file while the insertion is saved.
    const watched = h.watch()
    await h.insert()
    await h.reaches('the ink leaves the page and the file, the drawing stays', 1, true)
    const seen = await watched()
    h.ok('the file never lacks both the ink and the text', seen.length > 5 && seen.every((disk) => disk.ink === h.own || WORD.test(disk.text)), `${seen.length} looks`)
    await h.end(); await h.start(); await h.pen(true)
    await h.reaches('after a restart the ink does not lie over the text', 1, true)
  }),
  undo: () => scene('undo', { keep: false }, async (h) => {
    await h.pen(true); await h.draw(); await h.reaches('two strokes drawn', h.own + 2, false)
    await h.convert(); await h.insert(); await h.reaches('inserted', 0, true)
    await undoAndRedo(h, h.own + 2, 0)
    // The reading for the search runs once the window is left (4 s without input) and saves the page.
    await h.key('Control+z'); await h.reaches('undone again', h.own + 2, false)
    await h.page.evaluate(() => { document.hasFocus = () => false; window.dispatchEvent(new Event('blur')) })
    const readings = path.join(h.profile.userData, 'ink-readings')
    await until(() => fs.existsSync(readings) && fs.readdirSync(readings).some((entry) => entry.endsWith('.txt')), 'a background reading', 40_000).catch(() => h.ok('a background reading ended', false))
    await h.page.evaluate(() => { document.hasFocus = () => true; window.dispatchEvent(new Event('focus')) })
    await h.key('Control+y'); await h.reaches('redo after a background reading', 0, true)
    await undoAndRedo(h, h.own + 2, 0)
  }),
  keep: () => scene('keep', { keep: true }, async (h) => {
    const total = h.own + 2
    await h.pen(true); await h.draw(); await h.reaches('two strokes drawn', total, false)
    await h.convert(); await h.insert(); await h.reaches('inserted, the ink stays', total, true)
    // A click into nothing: no element has the focus any more.
    await h.page.evaluate(() => document.activeElement?.blur())
    await undoAndRedo(h, total, total)
    await h.pen(false); await h.page.locator('.unified-paper .cm-line', { hasText: 'Anfang' }).first().click()
    await h.key('Control+z'); await h.reaches('keyboard in the text: Ctrl+Z takes the text out', total, false)
    await h.key('Control+y'); await h.reaches('and Ctrl+Y brings it back', total, true)
  }),
  // Another device adds a stroke to the page at the moment of the insertion, and again at the moment of its undo.
  arrives: () => scene('arrives', { keep: false }, async (h) => {
    const arrive = (id, y) => {
      const { markdown, payload } = parseFamd(fs.readFileSync(h.file, 'utf8'))
      const first = notePage(false).strokes[0]
      const stroke = { ...first, id, points: first.points.map((point, index) => ({ ...point, x: 0.2 + index * 0.004, y })) }
      fs.writeFileSync(`${h.file}.new`, serializeFamd(markdown, { ...payload, ink: { ...payload.ink, updatedAt: new Date().toISOString(), strokes: [...payload.ink.strokes, stroke] } }))
      fs.renameSync(`${h.file}.new`, h.file)
    }
    await h.pen(true); await h.convert()
    const clicked = h.insert(); arrive('other-1', 0.6); await clicked
    await h.reaches('a stroke of another device comes in while the text is saved: only that stroke is left', 1, true)
    const pressed = h.page.keyboard.press('Control+z'); arrive('other-2', 0.65); await pressed
    await h.reaches('one more comes in with the undo: the ink is back, both strokes stay', h.own + 2, false)
    await h.key('Control+y'); await h.reaches('redo leaves the two strokes', 2, true)
    await h.end(); await h.start(); await h.pen(true)
    await h.reaches('and so it is after a restart', 2, true)
  }),
  typed: () => scene('typed', { keep: false }, async (h) => {
    await h.pen(true); await h.convert(); await h.insert(); await h.reaches('inserted', 0, true)
    await h.pen(false); await h.page.locator('.unified-paper .cm-line', { hasText: 'Schmetterling' }).first().click()
    await h.page.keyboard.press('Control+End'); await h.page.keyboard.type('Nachtrag'); await sleep(300)
    await h.pen(true); await h.key('Control+z')
    await h.reaches('undo with text typed since: the inserted text goes, the ink is back', h.own, false)
    h.ok('the typed text stays', /Anfang\n[\s\S]*^Nachtrag$/mu.test((await h.disk()).text), JSON.stringify((await h.disk()).text))
    await h.key('Control+y'); await h.reaches('redo', 0, true)
    h.ok('with the typed text', /^Nachtrag$/mu.test((await h.disk()).text), JSON.stringify((await h.disk()).text))
    await h.pen(false); await h.page.locator('.unified-paper .cm-line', { hasText: 'Schmetterling' }).first().click()
    await h.page.keyboard.press('End'); await h.page.keyboard.type(' und Wiese'); await sleep(300)
    await h.pen(true); await h.key('Control+z')
    await h.reaches('an inserted text that was edited stays, the ink is back', h.own, true)
    h.ok('with its edit', /und Wiese/u.test((await h.disk()).text), JSON.stringify((await h.disk()).text))
  }),
  fails: () => scene('fails', { keep: false }, async (h) => {
    await h.pen(true); await h.convert()
    fs.chmodSync(h.profile.vault, 0o500)
    await h.insert(); await sleep(3500)
    const disk = await h.disk()
    h.ok('a note that cannot be written keeps its ink', await h.board() === h.own && disk.ink === h.own && !WORD.test(disk.text), `board ${await h.board()}, file ${disk.ink}/${WORD.test(disk.text)}`)
    fs.chmodSync(h.profile.vault, 0o700)
    await h.reaches('writable again: the text is saved, the ink stays', h.own, true)
  }),
  fanote: () => scene('fanote', { keep: false, fanote: true }, async (h) => {
    await h.pen(true); await h.convert(); await h.insert(); await h.reaches('inserted', 0, true)
    await h.key('Control+z'); await h.reaches('Ctrl+Z', h.own, false)
    await h.key('Control+y'); await h.reaches('Ctrl+Y', 0, true)
    await h.end(); await h.start(); await h.pen(true); await h.reaches('after a restart', 0, true)
  }),
  reopened: () => scene('reopened', { keep: false }, async (h) => {
    // Reopened, the note's text has the keyboard; the keys are meant for the page.
    const penOn = async () => { await h.pen(true); await h.page.evaluate(() => document.activeElement?.blur()); await sleep(300) }
    await h.pen(true); await h.convert(); await h.insert(); await h.reaches('inserted', 0, true)
    await h.key('Control+z'); await h.reaches('undone', h.own, false)
    await openFile(h.page, 'Start'); await sleep(1500); await openFile(h.page, 'Heft'); await sleep(1500)
    await penOn(); await h.key('Control+y'); await h.either('undone, another note and back, Ctrl+Y')
    await h.end(); await h.start(); await penOn()
    await h.key('Control+y'); await h.either('undone, a restart, Ctrl+Y')
    await h.convert(); await h.insert(); await h.reaches('inserted again', 0, true)
    await h.end(); await h.start(); await penOn()
    await h.key('Control+z'); await h.reaches('inserted, a restart, Ctrl+Z: the ink is back beside its text', h.own, true)
    await h.key('Control+y'); await h.either('and Ctrl+Y')
    await h.end(); await h.start(); await penOn()
    await h.key('Control+z'); await h.either('one more restart, Ctrl+Z')
    await h.key('Control+y'); await h.either('Ctrl+Y')
  }),
  gap: () => scene('gap', { keep: false, md: true }, async (h) => {
    const never = (label, seen) => h.ok(label, seen.length > 5 && seen.every((disk) => disk.ink === h.own || WORD.test(disk.text)), `${seen.length} looks, ${seen.filter((disk) => disk.ink !== h.own && !WORD.test(disk.text)).length} with neither`)
    await h.pen(true); await h.convert(); await h.insert(); await h.reaches('inserted', 0, true)
    h.inkWrites({ delay: 1500 })
    let watched = h.watch()
    await h.key('Control+z'); await h.reaches('undone while ink is written slowly', h.own, false)
    h.ok('that ink was really written slowly', h.inkHeld())
    await h.key('Control+y'); await h.reaches('redone', 0, true)
    for (const key of ['Control+z', 'Control+y', 'Control+z', 'Control+y', 'Control+z']) { await h.page.keyboard.press(key); await sleep(250) }
    await h.reaches('back and forth faster than the writes', h.own, false)
    await h.key('Control+y'); await h.reaches('and in again', 0, true)
    never('the files hold the ink or the text at every moment', await watched())
    watched = h.watch()
    await h.page.keyboard.press('Control+z'); await sleep(1400); await h.kill()
    never('also until the app is killed in the middle of an undo', await watched())
    h.inkWrites(null)
    await h.start(); await h.pen(true); await h.either('after the kill and a restart')
  }),
  inkfails: () => scene('inkfails', { keep: false, md: true }, async (h) => {
    await h.pen(true); await h.convert(); await h.insert(); await h.reaches('inserted', 0, true)
    h.inkWrites({ fail: true })
    const told = h.page.waitForFunction(() => /Handschrift konnte nicht automatisch gespeichert werden/u.test(document.body.textContent), null, { timeout: 10_000 }).then(() => true, () => false)
    await h.key('Control+z'); h.ok('the user is told', await told)
    await sleep(2500)
    const disk = await h.disk()
    h.ok('undone, but the ink cannot be written: the text stays in the file', disk.ink === 0 && WORD.test(disk.text), `file ${disk.ink}/${WORD.test(disk.text)}`)
    h.inkWrites(null); await h.reaches('once it can, the ink is back and the text goes', h.own, false)
  }),
  // While the text of an undone conversion waits for its ink to be saved, the user goes on.
  drawnon: () => scene('drawnon', { keep: false, md: true }, async (h) => {
    const slowly = async (order) => { h.inkWrites(order); await h.page.keyboard.press('Control+z'); await sleep(150) }
    const again = async (label, left) => { await h.convert(); await h.insert(); return h.reaches(label, left, true) }
    await h.pen(true); await again('inserted', 0)
    await slowly({ delay: 1500 }); await h.draw(1); h.inkWrites(null)
    await h.reaches('a stroke right after Ctrl+Z: ink and stroke are there, the text is out', h.own + 1, false)
    await h.key('Control+z'); await h.reaches('Ctrl+Z takes the stroke back', h.own, false)
    await again('inserted again', 0)
    await slowly({ delay: 1500 }); await h.draw(1); await h.page.keyboard.press('Control+z'); h.inkWrites(null)
    await h.reaches('a stroke and Ctrl+Z again while the text waits', h.own, false)
    await again('inserted a third time', 0)
    await slowly({ fail: true }); await h.draw(1); await sleep(2000)
    const disk = await h.disk()
    h.ok('the ink cannot be written: the text stays in the file', disk.ink === 0 && WORD.test(disk.text), `file ${disk.ink}/${WORD.test(disk.text)}`)
    h.inkWrites(null); await h.reaches('once it can, ink and stroke are there and the text is out', h.own + 1, false)
    await h.key('Control+z'); await h.reaches('and Ctrl+Z takes that stroke back', h.own, false)
  }),
  second: () => scene('second', { keep: false, md: true }, async (h) => {
    const times = async () => (await h.disk()).text.split('Schmetterling').length - 1
    await h.pen(true); await h.convert(); await h.insert(); await h.reaches('inserted', 0, true)
    // The page is read while its ink cannot be written, then the ink writes are slow when the second text goes in.
    h.inkWrites({ fail: true }); await h.page.keyboard.press('Control+z'); await h.convert()
    await h.insert(); await sleep(1500)
    h.ok('nothing is inserted a second time while the ink cannot be saved', await times() === 1, `${await times()} times`)
    h.inkWrites({ delay: 1200 }); await h.insert().catch(() => {})
    await h.reaches('the second conversion is inserted', 0, true)
    h.ok('its words stand there once', await times() === 1, `${await times()} times`)
    h.inkWrites(null)
    await h.key('Control+z'); await h.reaches('Ctrl+Z takes the second one out and the ink is back', h.own, false)
    await h.key('Control+y'); await h.reaches('Ctrl+Y brings it back', 0, true)
  }),
}

const only = process.env.CONVERSION_UNDO_ONLY?.split(',')
const names = Object.keys(scenes).filter((name) => !only || only.includes(name))
// Two apps at a time: each reads handwriting, more of them only wait for the processor.
const waiting = [...names]
await Promise.all([0, 1].map(async () => { while (waiting.length) await scenes[waiting.shift()]() }))
console.log(`conversion undo: ${count() - failed()}/${count()} passed`)
process.exit(failed() || !count() ? 1 : 0)

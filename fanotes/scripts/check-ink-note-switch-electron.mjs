// Writing on while a note switch is under way loses no stroke and puts none into the wrong note (audit section 10, "Strokes
// missing right after a note switch"). The note that leaves stays on the screen while the next one is read.
//   1. strokes one after the other from the click on: every one is in one of the two files afterwards, none twice. At most one a
//      round waits for the note that was still on the screen (it is said), and is there as soon as that is opened again
//   2. the pen is on the sheet when the switch would happen: the stroke is whole
//   3. a stroke that takes longer than any wait of the app (12 s): the note changes only after it, and it is whole
//   4. the way back, where the picture of the note is shown before its board: a stroke made on that picture is that note's
//   7. a stroke on that picture, and then the note does not open after all (the other one is clicked again), or is left before it
//      has its board: the message says that the stroke waits, and it is on its note, once, as soon as that is opened
//   5. the old order, forced: the waiting for the leaving note is taken out, its board goes with the pen down and strokes unsaved
//      while the next note is open already. Every save still writes the note its board was made for (`inkSaveNote`)
//   6. strokes made while a PDF note opens are in one of the two notes afterwards, and stay on the sheet
// Rounds 3 and 4 and parts 4 to 6 run in a slowed-down window (CPU throttling), as on a busy machine.
// Real Electron under Xvfb, temp profile. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { plainPdf } from './lib/pdf-mark-fixtures.mjs'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, quit, root, sleep, stop } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`ink-note-switch-electron: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }

const { parseFamd, serializeFamd, emptyFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok, failed } = createReporter()
const profile = createProfile('ink-switch-', { experimentalFanoteFormat: false, shapeSnapSensitivity: 0 })
const AT = '2026-11-01T08:00:00.000Z'
// Enough saved ink that reading and painting a note takes a moment. It lies below the place the check writes on.
const saved = (seed) => Array.from({ length: 900 }, (_, n) => ({
  id: `s${seed}-${n}`, color: '#1d3557', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 40 }, (_, k) => ({ x: 0.06 + (n % 20) * 0.045 + k * 0.0007, y: 0.55 + Math.floor(n / 20) * 0.009 + Math.sin(k / 3 + seed) * 0.002, t: k * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })),
}))
const NOTES = ['Links', 'Rechts']
/** Never opened before part 5: no picture of them catches the strokes, they go onto the board of the note that leaves. */
const FRESH = ['Neu1', 'Neu2', 'Neu3', 'Neu4']
const ALL = [...NOTES, ...FRESH]
ALL.forEach((name, seed) => {
  const ink = { schemaVersion: 1, title: name, paperStyle: 'lines', sourceWidth: 900, sourceHeight: 2400, createdAt: AT, updatedAt: AT, strokes: saved(seed) }
  fs.writeFileSync(path.join(profile.vault, `${name}.famd`), serializeFamd(`# ${name}\n`, { ...emptyFamdPayload(), updatedAt: AT, ink, paperStyle: 'lines' }))
})
/** The strokes this check has drawn, as the file holds them. */
const own = (name) => (parseFamd(fs.readFileSync(path.join(profile.vault, `${name}.famd`), 'utf8')).payload?.ink?.strokes ?? []).filter((stroke) => !/^s\d+-/u.test(stroke.id ?? ''))
/** The strokes a note had before: all of its own, none of the other's. A save that goes to the wrong note shows here. */
fs.writeFileSync(path.join(profile.vault, 'Blatt.pdf'), await plainPdf())
const strangers = () => ALL.map((name, seed) => {
  const ids = (parseFamd(fs.readFileSync(path.join(profile.vault, `${name}.famd`), 'utf8')).payload?.ink?.strokes ?? []).map((stroke) => stroke.id ?? '')
  return [ids.filter((id) => id.startsWith(`s${seed}-`)).length, ids.filter((id) => /^s\d+-/u.test(id) && !id.startsWith(`s${seed}-`)).length].join('+')
}).join(' ')
const UNTOUCHED = ALL.map(() => '900+0').join(' ')
const counts = () => NOTES.map((name) => own(name).length)
const sum = (list) => list.reduce((total, count) => total + count, 0)
const spanOf = (stroke) => Math.max(...stroke.points.map(({ x }) => x)) - Math.min(...stroke.points.map(({ x }) => x))

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  // Every note was left in pen mode the last time: a note has a mode of its own, the one in use is not carried over.
  await page.evaluate((paths) => localStorage.setItem('fanotes.docInputMode.v1', JSON.stringify(Object.fromEntries(paths.map((path) => [path, true])))), [...ALL.map((name) => `${name}.famd`), 'Blatt.pdf'])
  for (const name of NOTES) {
    await openFile(page, name)
    await page.locator('button[aria-label="Stift"]').first().waitFor({ timeout: 30_000 })
    await sleep(1200)
    if (!await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Stift"]').first().click()
    await page.locator('button[data-ink-tool="write"]').first().click()
    await sleep(2500)
  }
  const already = sum(counts())
  ok('the notes start without ink of this check', already === 0, already)
  const cdp = await page.context().newCDPSession(page)
  const throttle = (rate) => cdp.send('Emulation.setCPUThrottlingRate', { rate })
  const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: type === 'mouseReleased' ? 0 : 0.4 })
  const box = await page.locator('.lw-drawing-board canvas').first().boundingBox()
  let lane = 0
  let made = 0
  const spot = () => {
    const at = [Math.max(box.x, 0) + 90 + (lane % 6) * 125, 200 + (Math.floor(lane / 6) % 9) * 34]
    lane += 1
    made += 1
    return at
  }
  const stroke = async (moves = 10, wait = 6) => {
    const [x, y] = spot()
    await pen('mousePressed', x, y)
    for (let i = 1; i <= moves; i += 1) { await pen('mouseMoved', x + i * (90 / moves), y + (i % 2 ? 9 : 0)); await sleep(wait) }
    await pen('mouseReleased', x + 90, y)
  }
  /** Clicks the note in the tree from inside the page, so the click itself takes no time. */
  const go = (name) => page.evaluate((title) => { [...document.querySelectorAll('.file-tree__name')].find((node) => node.textContent === title).click() }, name)
  const openNow = () => page.evaluate(() => document.querySelector('.file-tree__item.is-active .file-tree__name')?.textContent ?? '')
  /** `arrived`: what must be on disk. An autosave waits for a pause and then for an idle moment (up to 2.5 s), so a busy machine gets more time. */
  const settle = async (arrived = () => true) => { await throttle(1); await sleep(3500); for (let n = 0; n < 40 && !arrived(); n += 1) await sleep(250) }

  await page.evaluate(() => {
    window.__told = new Set()
    new MutationObserver(() => { for (const node of document.querySelectorAll('.toast')) window.__told.add(node.textContent) }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
  const waitsFor = (note) => page.evaluate((left) => [...window.__told].some((text) => text.includes('noch nicht gespeichert') && text.includes(`„${left}“`)), note)
  // ---- 1. writing on through the switch, there and back ------------------------------------------------------
  for (const [round, target] of ['Links', 'Rechts', 'Links', 'Rechts'].entries()) {
    await throttle(round < 2 ? 1 : 4)
    await go(target)
    for (let n = 0; n < 6; n += 1) { await stroke(); await sleep(25) }
    const waits = () => waitsFor(NOTES.find((name) => name !== target))
    // Written after the note that leaves had given up its board, while it was still on the screen: that one waits for its note, and it is said.
    await settle(() => sum(counts()) >= made)
    const [saved, told] = [sum(counts()), await waits()]
    ok(`round ${round + 1}: every stroke written during the switch is saved once, or it is said that it waits for its note`, saved === made || (saved === made - 1 && told), `${counts()} of ${made}${told ? ', one waits' : ''}`)
    await page.evaluate(() => window.__told.clear())
  }
  for (const target of ['Links', 'Rechts']) { await throttle(1); await go(target); await settle() }
  await settle(() => sum(counts()) >= made)
  ok('both notes opened again: every stroke is saved, each once', sum(counts()) === made, `${counts()} of ${made}`)

  // ---- 2. the pen is down when the switch would happen ---------------------------------------------------------
  {
    const before = counts()
    const under = stroke(60, 20)
    await sleep(150)
    await go('Links')
    await under
    await settle(() => sum(counts()) >= sum(before) + 1)
    const [left, right] = NOTES.map(own)
    ok('a stroke under way during the switch is whole and stays in its note', right.length === before[1] + 1 && left.length === before[0] && right.length > 1 && spanOf(right.at(-1)) > 0.97 * spanOf(right[0]), `${before} -> ${left.length},${right.length}, width ${right.length ? spanOf(right.at(-1)).toFixed(4) : '-'} of ${right.length ? spanOf(right[0]).toFixed(4) : '-'}, points ${right.at(-1)?.points.length}`)
    ok('the switch still happens', await openNow() === 'Links')
    made = sum(counts())
  }

  await page.evaluate(() => {
    window.__inkDropTrace = Object.assign([], { push: (why) => (window.__pen ??= []).push(`${Math.round(performance.now())} ${why}`) })
    for (const type of ['pointerdown', 'pointerup', 'pointercancel']) window.addEventListener(type, () => (window.__pen ??= []).push(`${Math.round(performance.now())} ${type} ${document.querySelector('.note-tab.active')?.textContent} ${document.querySelector('.tab-snapshot') ? 'picture' : ''}`), true)
  })
  // ---- 3. a stroke longer than the app waits -----------------------------------------------------------------------
  {
    const before = counts()
    await go('Rechts')
    await page.evaluate(() => { window.__pen = [] })
    await stroke()
    await stroke(60, 200)
    await settle(() => sum(counts()) >= sum(before) + 2)
    const [left, right] = NOTES.map(own)
    if (left.length + right.length !== sum(before) + 2) console.log('contacts', JSON.stringify(await page.evaluate(() => window.__pen)), [left, right].map((list) => list.slice(-3).map((entry) => entry.points.length)).join(' | '))
    ok('a stroke of 12 s is whole and no stroke is in both notes', left.length + right.length === sum(before) + 2 && spanOf((left.length > before[0] ? left : right).at(-1)) > 0.97 * spanOf(right[0]), `${before} -> ${left.length},${right.length}`)
    ok('the switch happens after it', await openNow() === 'Rechts')
    made = sum(counts())
  }

  // ---- 4. a stroke on the picture of the next note ---------------------------------------------------------------
  {
    let hit = false
    // The app takes the picture of a note once it has been quiet for a while: both notes need one.
    const pictures = (count) => page.waitForFunction((n) => Number(document.documentElement.dataset.tabSnapshots) >= n, count, { timeout: 12_000 }).then(() => true, () => false)
    await pictures(2)
    for (let attempt = 0; attempt < 4 && !hit; attempt += 1) {
      const target = await openNow() === 'Links' ? 'Rechts' : 'Links'
      const at = NOTES.indexOf(target)
      await pictures(2)
      const before = counts()
      await throttle(4)
      await go(target)
      hit = await page.waitForFunction(() => Boolean(document.querySelector('.tab-snapshot')), null, { timeout: 1500, polling: 'raf' }).then(() => true, () => false)
      if (hit) await stroke()
      await settle(() => !hit || sum(counts()) > sum(before))
      if (hit) ok('a stroke on the picture of the next note is in that note', counts()[at] === before[at] + 1 && counts()[1 - at] === before[1 - at], `${target}: ${before} -> ${counts()}`)
    }
    ok('the picture of the next note was seen', hit)
  }

  // ---- 5. the old order: the note goes while its board still has the pen and unsaved strokes -----------------------
  {
    await page.evaluate(() => { window.__inkSwitchWithoutWait = true; window.__inkSaveTrace = [] })
    for (const target of FRESH) {
      await throttle(8)
      await go(target)
      await stroke()
      await stroke(40, 100)
      await settle()
    }
    const saves = await page.evaluate(() => { window.__inkSwitchWithoutWait = false; return window.__inkSaveTrace })
    if (process.env.INK_TRACE) console.log(JSON.stringify(saves))
    ok('forced: a board saved after its note was left', saves.some(({ board, open }) => board && board !== open), `${saves.length} saves`)
    ok('forced: every save writes the note its board was made for', saves.length > 0 && saves.every(({ board, writes }) => board && board === writes), JSON.stringify(saves.filter(({ board, writes }) => board !== writes).slice(0, 3)))
    ok('forced: every note has its own page and nothing of another one', strangers() === UNTOUCHED, strangers())
    await go('Links')
    await settle()
    made = sum(counts())
  }

  // ---- 6. a PDF note opens ------------------------------------------------------------------------------------------
  {
    const onPdf = () => { const file = path.join(profile.vault, 'Blatt.famd'); return fs.existsSync(file) ? (parseFamd(fs.readFileSync(file, 'utf8')).payload?.ink?.strokes ?? []).length : 0 }
    // A page with 900 strokes is saved in the pause between two strokes, so the note changes in the first pause that is long enough.
    for (const [round, rate, pause] of [[1, 1, 600], [2, 4, 1500]]) {
      if (await openNow() === 'Blatt') { await go('Links'); await settle() }
      const before = sum(counts()) + onPdf()
      await throttle(rate)
      await go('Blatt')
      // Written on until the PDF is the open note, and four strokes more: some of them begin before its pages or its board are there.
      let count = 0
      for (let late = 0; late < 4 && count < 30; count += 1) { await stroke(6, 4); await sleep(pause); if (await openNow() === 'Blatt') late += 1 }
      await settle(() => sum(counts()) + onPdf() >= before + count)
      const shown = await openNow()
      // At most one was made on the note that was still on the screen: it is said that it waits, and it comes with that note.
      const missing = before + count - sum(counts()) - onPdf()
      if (missing === 1 && await waitsFor('Links')) { await go('Links'); await settle(() => sum(counts()) + onPdf() >= before + count) }
      await page.evaluate(() => window.__told.clear())
      const after = sum(counts()) + onPdf()
      ok(`PDF, round ${round}: every stroke made while it opens is saved once`, after === before + count && onPdf() > 0 && shown === 'Blatt', `${after - before} of ${count}${missing ? `, ${missing} waited` : ''}, ${onPdf()} on the PDF, open: ${shown}`)
    }
    // One stroke at a time, right after the click: the first frames of a PDF have pages but no board yet, and nothing took the pen.
    await throttle(1)
    const lost = []
    for (const delay of [60, 90, 120, 150, 168, 180, 200, 220, 240, 280, 120, 168]) {
      await go('Links'); await sleep(1500)
      const before = sum(counts()) + onPdf()
      await go('Blatt'); await sleep(delay); await stroke(6, 4)
      await settle(() => sum(counts()) + onPdf() > before)
      if (sum(counts()) + onPdf() === before && await waitsFor('Links')) { await go('Links'); await settle(() => sum(counts()) + onPdf() > before) }
      await page.evaluate(() => window.__told.clear())
      if (sum(counts()) + onPdf() !== before + 1) lost.push(delay)
    }
    ok('PDF: a stroke in its first moments is saved', lost.length === 0, `lost after ${lost.join(', ') || '-'} ms`)
    await go('Links'); await settle()
    made = sum(counts())
  }

  // ---- 7. the next note does not open after all, or is left at once ---------------------------------------------------
  for (const [what, leaves] of [['does not open after all', false], ['is left before it has its board', true]]) {
    const WAITS = /ist noch nicht gespeichert\. Es kommt auf die Seite, sobald/u
    let [seen, tried] = [0, 0]
    const wrong = []
    for (; tried < 4 && !seen; tried += 1) {
      await page.waitForFunction(() => Number(document.documentElement.dataset.tabSnapshots) >= 2, null, { timeout: 12_000 }).catch(() => {})
      const from = await openNow()
      const target = from === 'Links' ? 'Rechts' : 'Links'
      const at = NOTES.indexOf(target)
      const before = counts()
      await throttle(8)
      // The note is only open a few frames after its picture came. So the window itself draws the stroke on the picture, and then
      // the other note is chosen again, in the moment the picture appears.
      if (!leaves) await page.evaluate(([title, x, y]) => {
        window.__onPicture = false
        const observer = window.__pictureObserver = new MutationObserver(() => {
          if (!document.querySelector('.tab-snapshot')) return
          observer.disconnect()
          // Before its first frame nobody sees it: until then the pen is still on the note that leaves.
          const painted = new MessageChannel()
          painted.port1.onmessage = () => {
            const sheet = document.elementFromPoint(x, y)
            const send = (type, step) => sheet.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 77, pointerType: 'pen', isPrimary: true, button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1, pressure: type === 'pointerup' ? 0 : 0.4, clientX: x + step * 15, clientY: y + (step % 2 ? 9 : 0) }))
            send('pointerdown', 0)
            for (let step = 1; step <= 6; step += 1) send('pointermove', step)
            send('pointerup', 6)
            ;[...document.querySelectorAll('.file-tree__name')].find((node) => node.textContent === title).click()
            window.__onPicture = true
          }
          requestAnimationFrame(() => painted.port2.postMessage(0))
        })
        observer.observe(document.body, { subtree: true, childList: true })
      }, [from, ...spot()])
      await go(target)
      if (!await page.waitForFunction((own) => (own ? window.__onPicture : Boolean(document.querySelector('.tab-snapshot'))), !leaves, { timeout: 5000, polling: 'raf' }).then(() => true, () => false)) {
        // The app has no picture of that note yet: it takes one now that the note is open. Nothing was drawn.
        await page.evaluate(() => window.__pictureObserver?.disconnect())
        await settle()
        continue
      }
      if (leaves) {
        await stroke(4, 1)
        await page.waitForFunction((name) => document.querySelector('.file-tree__item.is-active .file-tree__name')?.textContent === name, target, { timeout: 5000, polling: 'raf' }).catch(() => {})
      }
      if (leaves) await go(from)
      const told = await page.waitForFunction((text) => new RegExp(text, 'u').test([...document.querySelectorAll('[class*="toast"]')].map((node) => node.innerText).join(' ')), WAITS.source, { timeout: 9000 }).then(() => true, () => false)
      if (told) seen += 1
      await throttle(1)
      await sleep(1500)
      if (counts()[1 - at] !== before[1 - at]) wrong.push(`${target}: in the other note`)
      await go(target)
      await settle(() => counts()[at] > before[at])
      if (counts()[at] !== before[at] + 1 || counts()[1 - at] !== before[1 - at]) wrong.push(`${target}: ${before} -> ${counts()}`)
    }
    ok(`the next note ${what}: a stroke on its picture is in it, once`, tried > 0 && !wrong.length, wrong.join('; '))
    // Left once it is shown, the note waits for the stroke itself, and mostly there is nothing to say.
    if (!leaves) ok('and the message says that it waits for its note', seen > 0, `${seen} of ${tried}`)
    made = sum(counts())
  }
  const last = sum(counts())
  await quit(app, page)
  ok('each note still has its own earlier strokes and none of the other', strangers() === UNTOUCHED, strangers())
  ok('closing the app changes nothing about it', sum(counts()) === last, `${counts()} of ${last}`)
} catch (error) {
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `ink-note-switch-electron: ${failed()} failed` : 'ink-note-switch-electron: ok')
process.exit(failed() ? 1 : 0)

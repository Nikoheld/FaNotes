// Real Electron, real mouse, keys and finger: what a person has under the pointer in the file tree stays theirs while files arrive.
//  - a note pressed while a file arrives above it is the one that is moved, also in a list too short to scroll, and the
//    one that opens on a plain click; also after a long press;
//  - scrolling by wheel, scroll bar, finger and End/Home is not undone by refreshes that come in every frame;
//  - opening and closing a folder by key, click, arrow, double click, long press and finger leaves its row in place.
// Needs `vite build`, xvfb-run and playwright-core. Made-up vault and temp profile only.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, electronBinary, launch, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`tree grab electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('tree grab electron: skipped (no playwright-core)'); process.exit(77) }
const reporter = createReporter()
setTimeout(() => { console.error('tree grab electron: timed out'); process.exit(1) }, 240_000).unref()

const profile = createProfile('tree-grab-')
const pad = (value) => String(value).padStart(2, '0')
const folderName = (folder) => `Fach ${pad(folder)}`
const note = (folder, index) => `${folderName(folder)}/Thema ${pad(folder)}-${pad(index)}.md`
for (let folder = 1; folder <= 12; folder += 1) {
  fs.mkdirSync(path.join(profile.vault, folderName(folder)), { recursive: true })
  for (let index = 1; index <= 12; index += 1) fs.writeFileSync(path.join(profile.vault, note(folder, index)), `# Thema ${pad(folder)}-${pad(index)}\n\nText.\n`)
}
const onDisk = (relative) => fs.existsSync(path.join(profile.vault, relative))

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  page.setDefaultTimeout(8000)
  const cdp = await page.context().newCDPSession(page)
  const button = (target) => page.locator(`.file-tree__entry-button[data-path="${target}"]`)
  const middle = async (target) => { const box = await button(target).boundingBox(); return [box.x + 60, box.y + box.height / 2] }
  const rowTop = async (target) => (await button(target).boundingBox()).y
  const scrollTop = () => page.evaluate(() => document.querySelector('.file-tree-wrap').scrollTop)
  const scrollTo = async (top) => { await page.evaluate((value) => { document.querySelector('.file-tree-wrap').scrollTop = value }, top); await sleep(900) }
  const inHand = () => page.evaluate(() => document.querySelector('.file-tree__item.is-dragging > .file-tree__row [data-path]')?.dataset.path ?? '')
  const active = () => page.evaluate(() => document.querySelector('.file-tree__item.is-active [data-path]')?.dataset.path ?? null)
  /** A file from another device, written and shown in the tree. */
  const arrives = async (relative) => { fs.writeFileSync(path.join(profile.vault, relative), '# Von aussen\n'); await until(async () => await button(relative).count() === 1, `${relative} in the tree`) }
  /** One row more at the top, at once: no waiting for the disk, so the moment is fixed. */
  const rowAbove = () => page.evaluate(() => { const row = document.createElement('div'); row.id = 'row-from-outside'; row.style.height = '31px'; document.querySelector('.file-tree').prepend(row) })
  const rowGone = async () => { await page.evaluate(() => document.getElementById('row-from-outside')?.remove()); await sleep(900) }
  /** Moves until something is in the hand, then drops it on the folder. */
  const dragTo = async (from, folder) => {
    let nudge = 0
    await until(async () => { nudge += 1; await page.mouse.move(from[0] + 8 + nudge % 2, from[1] + 12, { steps: 4 }); return await inHand() !== '' }, 'a note in the hand', 5000).catch(() => undefined)
    const held = await inHand()
    await until(async () => {
      nudge += 1
      const [x, y] = await middle(folder)
      await page.mouse.move(x + nudge % 8, y)
      return page.evaluate((wanted) => document.querySelector('.file-tree__row.is-drop-target [data-path]')?.dataset.path === wanted, folder)
    }, 'the drop target', 5000).catch(() => undefined)
    await page.mouse.up()
    return held
  }

  await page.setViewportSize({ width: 1360, height: 900 })
  // As an init script: the app writes its own folder state when the page goes away, after anything stored here before.
  await page.addInitScript(([key, list]) => {
    if (sessionStorage.getItem('tree-grab-open')) return
    sessionStorage.setItem('tree-grab-open', '1')
    localStorage.setItem(key, JSON.stringify(list))
  }, [`fanotes.treeExpanded.v1:${profile.vault}`, Array.from({ length: 12 }, (_, index) => folderName(index + 1))])
  await page.reload()
  await page.waitForSelector('.file-tree__row', { timeout: 60_000 })
  await until(async () => await button(note(12, 12)).count() === 1, 'the open tree')
  await sleep(1000)

  // --- Pressed, then a row arrives above ---
  await scrollTo(60)
  for (const [name, wait] of [['at once', 0], ['after a press of 1.2 seconds', 1200]]) {
    const target = note(2, wait ? 4 : 3)
    const from = await middle(target)
    await page.mouse.move(...from)
    await page.mouse.down()
    await sleep(wait)
    await rowAbove()
    await sleep(100)
    await page.mouse.up()
    await until(async () => await active() === target, 'the pressed note', 4000).catch(() => undefined)
    reporter.ok(`a click during which a row arrives above opens the pressed note (${name})`, await active() === target, await active())
    await rowGone()
  }
  {
    // Right after another action of the person in the sidebar, too.
    const target = note(2, 6)
    await button(folderName(3)).click(); await sleep(150); await button(folderName(3)).click()
    const from = await middle(target)
    await page.mouse.move(...from)
    await page.mouse.down()
    await rowAbove()
    await sleep(100)
    reporter.ok('the pressed row does not move, also right after a folder was opened', Math.abs((await middle(target))[1] - from[1]) <= 1, `${from[1]} -> ${(await middle(target))[1]}`)
    await page.mouse.up()
    await rowGone()
  }

  // --- Scrolling while the tree changes in every frame ---
  await page.evaluate(() => {
    const wrap = document.querySelector('.file-tree-wrap')
    window.__busy = true
    const mark = document.createElement('i')
    mark.hidden = true
    const tick = () => { if (!window.__busy) { mark.remove(); return } if (mark.isConnected) mark.remove(); else wrap.append(mark); requestAnimationFrame(tick) }
    tick()
    wrap.addEventListener('wheel', () => { queueMicrotask(tick) }, { passive: true })
  })
  const area = await page.locator('.file-tree-wrap').boundingBox()
  const reached = async (name, act, judge) => {
    await scrollTo(1000)
    await act()
    await sleep(1200)
    const now = await scrollTop()
    reporter.ok(`refreshes in every frame do not undo scrolling by ${name}`, judge(now), `1000 -> ${now}`)
  }
  const end = await page.evaluate(() => { const wrap = document.querySelector('.file-tree-wrap'); return wrap.scrollHeight - wrap.clientHeight })
  await reached('wheel', async () => { await page.mouse.move(area.x + 100, area.y + 200); for (let step = 0; step < 5; step += 1) { await page.mouse.wheel(0, 100); await sleep(250) } }, (now) => Math.abs(now - 1500) <= 2)
  await reached('End', async () => { await page.evaluate(() => { const frame = document.querySelector('.file-tree-wrap').getBoundingClientRect(); [...document.querySelectorAll('.file-tree__entry-button')].find((item) => item.getBoundingClientRect().top > frame.top + 40).focus() }); await page.keyboard.press('End') }, (now) => now >= end - 40)
  await reached('Home', async () => { await page.keyboard.press('Home') }, (now) => now <= 40)
  await scrollTo(1000)
  const bar = await page.evaluate(() => { const wrap = document.querySelector('.file-tree-wrap'); const box = wrap.getBoundingClientRect(); return { width: wrap.offsetWidth - wrap.clientWidth, x: box.right - 3, thumb: box.top + wrap.clientHeight * (wrap.scrollTop + wrap.clientHeight / 2) / wrap.scrollHeight } })
  await reached('the scroll bar', async () => {
    await page.mouse.move(bar.x, bar.thumb)
    await page.mouse.down()
    await sleep(900)
    await page.mouse.move(bar.x, bar.thumb + 60, { steps: 12 })
    await sleep(200)
    await page.mouse.up()
  }, (now) => now > 1200)
  if (!bar.width) console.log('NOTE the scroll bar takes no room here')
  await page.evaluate(() => { window.__busy = false })
  await sleep(300)
  // The finger, against the same swipe without any refresh.
  const swipe = async (during) => {
    await scrollTo(1000)
    const x = Math.round(area.x + 100)
    const y = Math.round(area.y + 420)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
    for (let step = 1; step <= 25; step += 1) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y - step * 12 }] })
      await during?.(step)
      await sleep(16)
    }
    // At rest before the finger lifts: no fling, whose length depends on the machine.
    await sleep(250)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await sleep(900)
    return scrollTop()
  }
  const refresh = () => page.evaluate(() => { const wrap = document.querySelector('.file-tree-wrap'); const mark = document.createElement('i'); mark.hidden = true; wrap.append(mark); requestAnimationFrame(() => mark.remove()) })
  const plain = await swipe()
  reporter.ok('a finger scrolls the list', plain > 1200, `1000 -> ${plain}`)
  for (const [name, steps] of [['one refresh', [12]], ['four refreshes', [4, 9, 15, 21]], ['a refresh at every step', Array.from({ length: 25 }, (_, step) => step + 1)]]) {
    const now = await swipe(async (step) => { if (steps.includes(step)) await refresh() })
    reporter.ok(`${name} during a swipe: the list gets as far as without`, Math.abs(now - plain) <= 2, `${now}, without ${plain}`)
  }
  const withRow = await swipe(async (step) => { if (step === 12) await rowAbove() })
  reporter.ok('a row arriving above during a swipe: the same rows are in view as without', Math.abs(withRow - 31 - plain) <= 2, `${withRow}, without ${plain}`)
  await rowGone()

  // --- A folder that opens and closes stays where it is ---
  const folder = folderName(6)
  await button(folder).evaluate((row) => { const wrap = row.closest('.file-tree-wrap'); wrap.scrollTop += row.getBoundingClientRect().top - wrap.getBoundingClientRect().top - 250 })
  await sleep(900)
  const stays = async (name, act, changes = true) => {
    const before = await rowTop(folder)
    const wasOpen = await button(note(6, 1)).count() === 1
    await act()
    let worst = 0
    for (let look = 0; look < 12; look += 1) { worst = Math.max(worst, Math.abs(await rowTop(folder) - before)); await sleep(70) }
    const open = await button(note(6, 1)).count() === 1
    reporter.ok(`${name}: the folder ${changes ? (open ? 'opens' : 'closes') : 'is as before'} and its row does not jump`, (open !== wasOpen) === changes && worst <= 1, `${worst} px, open ${wasOpen} -> ${open}`)
  }
  const press = async (wait, clicks = 1, dx = 60) => { const box = await button(folder).boundingBox(); await page.mouse.move(box.x + dx, box.y + box.height / 2); for (let count = 1; count <= clicks; count += 1) { await page.mouse.down({ clickCount: count }); await sleep(wait); await page.mouse.up({ clickCount: count }) } }
  await button(folder).focus()
  await sleep(300)
  await stays('ArrowLeft', () => page.keyboard.press('ArrowLeft'))
  await stays('ArrowRight', () => page.keyboard.press('ArrowRight'))
  await stays('click', () => press(0))
  await stays('click on the arrow', () => press(0, 1, 12))
  await stays('double click', () => press(0, 2), false)
  await stays('long press', () => press(1200))
  const tap = async () => { const [x, y] = await middle(folder); await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] }); await sleep(60); await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }) }
  await stays('finger', tap)

  // --- The whole way: press, a file arrives, drag, drop. First in the long list, then in one too short to scroll ---
  for (const [name, target, extra, short] of [['long list', note(1, 7), note(1, 0).replace('Thema', 'Aa'), false], ['list shorter than the window', note(2, 7), note(2, 0).replace('Thema', 'Aa'), true]]) {
    if (short) {
      await page.setViewportSize({ width: 1360, height: 1900 })
      await page.locator('button[aria-label="Alle Ordner einklappen"]:visible').first().click()
      await until(async () => await button(target).count() === 0, 'the closed folders')
      await button(folderName(2)).click()
      await until(async () => await button(target).count() === 1, 'the open folder')
    }
    await scrollTo(short ? 0 : 60)
    const neighbour = target.replace('07.md', '06.md')
    const room = await page.evaluate(() => { const wrap = document.querySelector('.file-tree-wrap'); return wrap.scrollHeight - wrap.clientHeight })
    const from = await middle(target)
    await page.mouse.move(...from)
    await page.mouse.down()
    await arrives(extra)
    const held = await dragTo(from, short ? folderName(9) : folderName(2))
    const moved = `${short ? folderName(9) : folderName(2)}/${path.basename(target)}`
    await until(() => onDisk(moved), 'the moved note', 6000).catch(() => undefined)
    reporter.ok(`${name}: the pressed note is moved, its neighbour is not`, onDisk(moved) && !onDisk(target) && onDisk(neighbour) && (short ? room < 15 : room > 200), JSON.stringify({ held, moved: onDisk(moved), neighbour: onDisk(neighbour), room }))
    await sleep(900)
  }
  await quit(app, page)
} catch (error) {
  console.error(error)
  reporter.ok('tree grab electron ran', false, String(error).slice(0, 300))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`tree grab electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)

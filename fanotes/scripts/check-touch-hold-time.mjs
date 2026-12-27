// Check: a finger's hold is timed from when the finger did something, not from when a busy page got round to it.
// The page is blocked on purpose between the finger's events, so the result does not depend on how fast the machine is:
//   - a quick swipe over a draggable row that is handled late scrolls and picks nothing up,
//   - a hold of 300 ms whose "finger down" is handled late picks the row up,
//   - the menu of a long press opens 500 ms after the finger landed, and never for a swipe or tap that is handled late.
// It uses the real touch layer (src/lib/touchInput.ts) in a small page, with real touch input through CDP.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { build } from 'esbuild'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const chromium = process.env.FANOTES_CHROMIUM ?? '/usr/bin/chromium'
const playwrightEntry = process.env.PLAYWRIGHT_CORE ?? '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core/index.mjs'
if (!existsSync(chromium) || !existsSync(playwrightEntry)) {
  if (process.env.CI) assert.fail('no chromium / playwright-core: this check needs a browser')
  console.log('touch-hold-time skipped: no chromium / playwright-core')
  process.exit(77)
}

const bundle = await build({ entryPoints: [join(root, 'src/lib/touchInput.ts')], bundle: true, write: false, format: 'iife', globalName: 'touchInput' })
const rows = Array.from({ length: 60 }, (_, i) => `<div class="row" draggable="true">Row ${i}</div>`).join('')
const { chromium: browserType } = await import(pathToFileURL(playwrightEntry).href)
const browser = await browserType.launch({ executablePath: chromium, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] })
const delay = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })
const failures = []

try {
  /**
   * One gesture on a fresh page. `busy` is how long the page is busy from the moment it has handled "finger down" (0: not).
   * `play` gets touch(type, y), which only sends, and block(ms), which makes the page busy and returns once it is.
   */
  const gesture = async (busy, play, secure = true) => {
    const context = await browser.newContext({ viewport: { width: 400, height: 600 }, hasTouch: true })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    // localhost is a secure page like the app; the other name stands for the web version over plain http.
    const url = secure ? 'http://localhost/' : 'http://fanotes.test/'
    await page.route(`${url}**`, (route) => route.fulfill({ contentType: 'text/html', body: `<!doctype html><style>body{margin:0}#list{height:600px;overflow:auto}.row{height:48px;user-select:none}</style><div id="list">${rows}</div>` }))
    await page.goto(url)
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    await page.evaluate((busyFor) => {
      window.seen = { events: [], drag: false, menus: 0, menuHold: null }
      let landed = 0
      for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel']) {
        window.addEventListener(type, (event) => {
          if (type === 'pointerdown') landed = event.timeStamp
          // A busy page gets several moves as one event; the first of them says how quick the finger was.
          const first = event.getCoalescedEvents?.()[0] ?? event
          window.seen.events.push({ type, first: Math.round(first.timeStamp - landed), at: Math.round(event.timeStamp - landed), late: Math.round(performance.now() - event.timeStamp) })
        }, true)
      }
      window.addEventListener('dragstart', () => { window.seen.drag = true })
      window.addEventListener('contextmenu', (event) => {
        event.preventDefault()
        window.seen.menus += 1
        window.seen.menuHold = Math.round(performance.now() - landed)
      })
      window.touchInput.installTouchInput()
      window.addEventListener('pointerdown', () => {
        console.log('landed')
        const until = performance.now() + busyFor
        while (performance.now() < until) { /* busy */ }
      })
    }, busy)
    const cdp = await context.newCDPSession(page)
    const sent = []
    const touch = (type, y) => { sent.push(cdp.send('Input.dispatchTouchEvent', { type, touchPoints: y === undefined ? [] : [{ x: 200, y, id: 1 }] })) }
    const said = (text) => page.waitForEvent('console', { predicate: (message) => message.text() === text, timeout: 10_000 })
    const block = async (ms) => {
      const started = said('busy')
      await page.evaluate((time) => {
        setTimeout(() => { console.log('busy'); const until = performance.now() + time; while (performance.now() < until) { /* busy */ } }, 30)
      }, ms)
      await started
    }
    const land = async (y) => { const landed = said('landed'); touch('touchStart', y); await landed }
    await play({ touch, block, land, settled: () => Promise.all(sent) })
    await Promise.all(sent)
    await delay(150)
    const result = await page.evaluate(() => ({ ...window.seen, scrolled: Math.round(document.querySelector('#list').scrollTop) }))
    await context.close()
    assert.deepEqual(errors, [], 'the touch layer threw an error')
    return result
  }
  /**
   * `planned` says whether the finger's own times came out as meant ('' or the reason). If the machine was too slow for that,
   * the gesture proves nothing and is made again. Once they did, `rule` decides, without another try.
   */
  const expect = async (name, make, planned, rule) => {
    for (let attempt = 1; ; attempt += 1) {
      const result = await make()
      const text = `${name}: ${JSON.stringify({ ...result, events: result.events.map((e) => `${e.type}@${e.first === e.at ? '' : `${e.first}-`}${e.at}+${e.late}`).join(' ') })}`
      const missed = planned(result)
      if (missed && attempt < 6) { console.log(`again, ${missed}: ${text}`); continue }
      console.log(text)
      try { assert.equal(missed, '', 'the gesture did not come out as planned in 6 tries'); rule(result) } catch (error) { failures.push(`${error.message}\n    ${text}`) }
      return
    }
  }
  const event = (result, type) => result.events.find((entry) => entry.type === type) ?? { first: Number.NaN, at: Number.NaN, late: Number.NaN }
  const lateMove = (ms) => (result) => (event(result, 'pointermove').late >= ms ? '' : 'the page was not busy during the swipe')
  const quick = (result) => (event(result, 'pointermove').first < 200 ? '' : 'the swipe was not quick')
  const swipe = async (touch) => { for (let y = 480; y >= 200; y -= 40) { touch('touchMove', y); await delay(8) } }

  // The page gets busy right after the finger landed; the whole swipe waits and is handled 300 ms later.
  await expect('quick swipe, handled late', () => gesture(400, async ({ touch, land, settled }) => {
    await land(500)
    await swipe(touch)
    await settled()
    touch('touchEnd')
  }), (result) => lateMove(200)(result) || quick(result), (swiped) => {
    assert.equal(swiped.drag, false, 'a quick swipe that is handled late must not pick a row up')
    assert.equal(swiped.menus, 0, 'a quick swipe that is handled late must not open the menu')
    assert.ok(swiped.scrolled > 0, 'a quick swipe that is handled late scrolls')
  })

  // The same, but the finger stays down after the swipe: all its moves arrive as one event with the last one's time.
  await expect('quick swipe, finger rests, handled late', () => gesture(450, async ({ touch, land, settled }) => {
    await land(500)
    await swipe(touch)
    await delay(200); touch('touchMove', 198)
    await settled()
    touch('touchEnd')
  }), (result) => lateMove(50)(result) || quick(result), (rested) => {
    assert.equal(rested.drag, false, 'a quick swipe whose finger then rests must not pick a row up')
  })

  // The page is busy when the finger lands: "down" is handled 200 ms late, the finger moves after 300 ms.
  await expect('hold of 300 ms, down handled late', () => gesture(0, async ({ touch, block, settled }) => {
    await block(260)
    touch('touchStart', 300)
    await delay(300)
    for (let y = 320; y <= 440; y += 20) { touch('touchMove', y); await delay(16) }
    await settled()
    touch('touchEnd')
  }), (result) => (event(result, 'pointerdown').late < 100 ? 'the page was not busy when the finger landed' : event(result, 'pointermove').at >= 260 && event(result, 'pointermove').at < 480 ? '' : 'the hold was not between 260 and 480 ms'), (held) => {
    assert.equal(held.drag, true, 'a hold of 300 ms whose start is handled late picks the row up')
  })

  // Busy beyond 500 ms: the menu timer is due before the page has seen the swipe or the lifted finger.
  await expect('quick swipe, page busy past the menu time', () => gesture(800, async ({ touch, land, settled }) => {
    await land(500)
    await swipe(touch)
    await settled()
    touch('touchEnd')
  }), (result) => lateMove(500)(result) || quick(result), (late) => {
    assert.equal(late.menus, 0, 'a quick swipe must not open the menu when the page was busy')
    assert.equal(late.drag, false, 'a quick swipe must not pick a row up when the page was busy')
  })

  await expect('short tap, page busy past the menu time', () => gesture(800, async ({ touch, land, settled }) => {
    await land(300)
    touch('touchEnd')
    await settled()
  }), (result) => (event(result, 'pointerup').late < 500 ? 'the page was not busy past the menu time' : event(result, 'pointerup').at < 400 ? '' : 'the tap was not short'), (tapped) => {
    assert.equal(tapped.menus, 0, 'a short tap must not open the menu when the page was busy')
  })

  // The page is busy from before the finger landed until after the menu time: the menu would be due at once, but the finger
  // has long moved on or lifted.
  await expect('quick swipe, all of it handled late', () => gesture(0, async ({ touch, block, settled }) => {
    await block(900)
    touch('touchStart', 500)
    await swipe(touch)
    await settled()
    touch('touchEnd')
  }), (result) => (event(result, 'pointerdown').late < 550 ? 'the page was not busy past the menu time' : quick(result)), (whole) => {
    assert.equal(whole.menus, 0, 'a quick swipe that is handled late as a whole must not open the menu')
    assert.equal(whole.drag, false, 'a quick swipe that is handled late as a whole must not pick a row up')
  })
  await expect('short tap, all of it handled late', () => gesture(0, async ({ touch, block, settled }) => {
    await block(900)
    touch('touchStart', 300)
    await delay(40)
    touch('touchEnd')
    await settled()
  }), (result) => (event(result, 'pointerdown').late < 550 ? 'the page was not busy past the menu time' : event(result, 'pointerup').at < 400 ? '' : 'the tap was not short'), (whole) => {
    assert.equal(whole.menus, 0, 'a short tap that is handled late as a whole must not open the menu')
  })

  // A long press whose start is handled late: the menu comes 500 ms after the finger landed, not after it was handled.
  await expect('long press, down handled late', () => gesture(0, async ({ touch, block, settled }) => {
    await block(750)
    touch('touchStart', 300)
    await delay(1500)
    touch('touchEnd')
    await settled()
  }), (result) => (event(result, 'pointerdown').late >= 500 && event(result, 'pointerup').at >= 1200 ? '' : 'the page was not busy when the finger landed, or the press was short'), (pressed) => {
    const lateBy = event(pressed, 'pointerdown').late
    assert.equal(pressed.menus, 1, 'a long press opens the menu once')
    assert.ok(pressed.menuHold < lateBy + 300, 'the menu is timed from when the finger landed')
  })

  // Over plain http the browser does not give the single moves; the layer must work without them.
  await expect('hold over plain http', () => gesture(0, async ({ touch, land, settled }) => {
    await land(300)
    await delay(330)
    for (let y = 320; y <= 440; y += 20) { touch('touchMove', y); await delay(16) }
    await settled()
    touch('touchEnd')
  }, false), (result) => (event(result, 'pointermove').at >= 260 && event(result, 'pointermove').at < 480 ? '' : 'the hold was not between 260 and 480 ms'), (web) => {
    assert.equal(web.drag, true, 'a hold picks the row up over plain http too')
  })

  // A page that is not busy: nothing changes.
  await expect('quick swipe, page not busy', () => gesture(0, async ({ touch, land, settled }) => {
    await land(500)
    await swipe(touch)
    await settled()
    touch('touchEnd')
  }), quick, (plain) => {
    assert.equal(plain.drag, false, 'a quick swipe picks nothing up')
    assert.ok(plain.scrolled > 0, 'a quick swipe scrolls')
  })
} finally {
  await browser.close()
}
assert.equal(failures.length, 0, `\n  - ${failures.join('\n  - ')}`)
console.log('touch-hold-time ok')

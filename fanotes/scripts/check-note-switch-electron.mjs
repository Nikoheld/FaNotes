// Real Electron: switching notes with a long, fully open file tree (500 notes) must stay cheap (FN-10).
// Measured with a made-up vault: the longest freeze and the blocked time of note switches by tab and by tree row.
// The times are printed (a shared CI machine cannot judge them); what is judged is the work that caused them:
//  - a note switch sets no theme colour again (0 style writes on <body>),
//  - the tree draws the content of the rows in and near view only,
//  - and everything a row does still works for rows that were far out of view: keys, Home/End, type-ahead, selection,
//    renaming, drag and drop, and scrolling to a note opened from elsewhere.
// Needs `vite build`, xvfb-run and playwright-core. NOTE_SWITCH_REPORT=1 only measures (for a before/after comparison).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, electronBinary, launch, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'
import { pauseMeter } from './lib/window-pauses.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`note switch electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('note switch electron: skipped (no playwright-core)'); process.exit(77) }
const reporter = createReporter()
setTimeout(() => { console.error('note switch electron: timed out'); process.exit(1) }, 300_000).unref()
const reportOnly = process.env.NOTE_SWITCH_REPORT === '1'

const profile = createProfile('note-switch-', { theme: 'dark' })
const pad = (value, width = 2) => String(value).padStart(width, '0')
const folders = 20
const perFolder = 25
const folderName = (folder) => `Fach ${pad(folder)}`
const notePath = (folder, index) => `${folderName(folder)}/Thema ${pad(folder)}-${pad(index)}.md`
for (let folder = 1; folder <= folders; folder += 1) {
  fs.mkdirSync(path.join(profile.vault, folderName(folder)), { recursive: true })
  for (let index = 1; index <= perFolder; index += 1) {
    fs.writeFileSync(path.join(profile.vault, notePath(folder, index)), `# Thema ${pad(folder)}-${pad(index)}\n\n${Array.from({ length: 12 }, (_, line) => `Absatz ${line + 1} mit etwas Text für diese Notiz.`).join('\n\n')}\n`)
  }
}
fs.writeFileSync(path.join(profile.vault, 'Wurzel.md'), '# Wurzel\n\nEine lose Notiz.\n')
const allRows = folders * perFolder + folders + 1

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await page.setViewportSize({ width: 1360, height: 900 }).catch(() => {})
  // As an init script: the app writes its own folder state when the page goes away, after anything stored here before.
  await page.addInitScript(([key, list]) => {
    if (sessionStorage.getItem('note-switch-open')) return
    sessionStorage.setItem('note-switch-open', '1')
    localStorage.setItem(key, JSON.stringify(list))
  }, [`fanotes.treeExpanded.v1:${profile.vault}`, Array.from({ length: folders }, (_, index) => folderName(index + 1))])
  await page.reload()
  await page.waitForSelector('.file-tree__row', { timeout: 60_000 })
  await until(() => page.evaluate((count) => document.querySelectorAll('.file-tree__entry-button').length === count, allRows), 'the whole tree', 60_000)
  await sleep(2500)

  await page.evaluate(pauseMeter)
  await page.evaluate(() => {
    const seen = window.__switch = { long: [], gaps: [], body: 0, rows: new Set() }
    window.__onPause((entry) => { seen.long.push(entry.duration) })
    let last = performance.now()
    const tick = () => { const now = performance.now(); seen.gaps.push(now - last); last = now; requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
    // Every write of an inline style on <body>: the theme colours live there.
    new MutationObserver((records) => { seen.body += records.length }).observe(document.body, { attributes: true, attributeFilter: ['style'] })
  })
  // CPU time of the page's main thread: unlike a freeze in wall time it does not depend on what else the machine does.
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable', { timeDomain: 'threadTicks' })
  const cpu = async () => { const { metrics } = await cdp.send('Performance.getMetrics'); return Object.fromEntries(metrics.map((metric) => [metric.name, metric.value])) }
  const active = () => page.evaluate(() => document.querySelector('.file-tree__item.is-active [data-path]')?.dataset.path ?? null)
  const switchBy = async (action, target) => {
    await page.evaluate(() => { const seen = window.__switch; seen.long = []; seen.gaps = []; seen.body = 0 })
    const before = await cpu()
    await action()
    await until(async () => (await active()) === target, `${target} is open`)
    await sleep(700)
    const after = await cpu()
    const spent = (name) => Math.round((after[name] - before[name]) * 1000)
    return { cpu: spent('TaskDuration'), script: spent('ScriptDuration'), style: spent('RecalcStyleDuration'), layout: spent('LayoutDuration'), ...await page.evaluate(() => { const seen = window.__switch; return { longest: Math.round(Math.max(0, ...seen.long)), blocked: Math.round(seen.long.reduce((sum, value) => sum + value, 0)), gap: Math.round(Math.max(0, ...seen.gaps)), body: seen.body } }) }
  }
  const rowClick = (target) => page.evaluate((wanted) => document.querySelector(`.file-tree__row [data-path="${CSS.escape(wanted)}"]`).click(), target)
  const tabClick = (target) => page.locator('.note-tab-main', { hasText: target.split('/').pop().replace('.md', '') }).click()
  const targets = [[1, 2], [1, 3], [1, 4], [1, 5]].map(([folder, index]) => notePath(folder, index))
  // Opened with a double click, so that each has a tab of its own that stays.
  const keep = (target) => page.evaluate((wanted) => document.querySelector(`.file-tree__row [data-path="${CSS.escape(wanted)}"]`).dispatchEvent(new MouseEvent('dblclick', { bubbles: true })), target)
  for (const target of targets) { await switchBy(() => rowClick(target), target); await keep(target) }

  const runs = []
  for (let round = 0; round < 3; round += 1) for (const target of targets) runs.push(await switchBy(() => rowClick(target), target))
  const tabRuns = []
  if (await page.locator('.note-tab').count() >= targets.length) for (let round = 0; round < 3; round += 1) for (const target of targets) tabRuns.push(await switchBy(() => tabClick(target), target))
  const middle = (values) => [...values].sort((left, right) => left - right)[values.length >> 1]
  const summary = (list) => ({ switches: list.length, longestFreezeMs: Math.max(...list.map((run) => run.longest)), medianFreezeMs: middle(list.map((run) => run.longest)), medianBlockedMs: middle(list.map((run) => run.blocked)), medianFrameGapMs: middle(list.map((run) => run.gap)), medianCpuMs: middle(list.map((run) => run.cpu)), medianScriptMs: middle(list.map((run) => run.script)), medianStyleMs: middle(list.map((run) => run.style)), medianLayoutMs: middle(list.map((run) => run.layout)), bodyStyleWrites: Math.max(...list.map((run) => run.body)) })
  console.log(`note switch: 500 notes, all folders open, tree rows ${JSON.stringify(summary(runs))}`)
  if (tabRuns.length) console.log(`note switch: 500 notes, all folders open, tabs      ${JSON.stringify(summary(tabRuns))}`)
  const drawn = await page.evaluate(() => ({ elements: document.querySelectorAll('.file-tree *').length, actions: document.querySelectorAll('.file-tree__inline-actions').length }))
  console.log(`note switch: ${JSON.stringify(drawn)} in the tree`)
  if (!reportOnly) {
    const writes = Math.max(...[...runs, ...tabRuns].map((run) => run.body))
    reporter.ok('a note switch sets no theme colour again', writes === 0, `${writes} style writes on <body>`)
    reporter.ok('only the rows near the visible part are drawn', drawn.actions > 10 && drawn.actions < 130, `${drawn.actions} of ${allRows} rows`)

    const button = (target) => page.locator(`.file-tree__entry-button[data-path="${target}"]`)
    const scrollTree = async (part) => { await page.evaluate((share) => { const wrap = document.querySelector('.file-tree-wrap'); wrap.scrollTop = Math.round((wrap.scrollHeight - wrap.clientHeight) * share) }, part); await sleep(250) }
    /** The focused row, whether it is fully in view, and how many rows in view are not drawn. */
    const look = () => page.evaluate(() => {
      const frame = document.querySelector('.file-tree-wrap').getBoundingClientRect()
      const inView = [...document.querySelectorAll('.file-tree__row')].filter((row) => { const box = row.getBoundingClientRect(); return box.bottom > frame.top && box.top < frame.bottom })
      const box = document.activeElement?.getBoundingClientRect()
      return { focus: document.activeElement?.getAttribute('data-path') ?? null, visible: Boolean(box && box.top >= frame.top - 1 && box.bottom <= frame.bottom + 1), rows: inView.length, empty: inView.filter((row) => !row.querySelector('.file-tree__icon svg, input')).length }
    })
    const heights = await page.evaluate(() => [...new Set([...document.querySelectorAll('.file-tree__row')].map((row) => row.getBoundingClientRect().height))])
    reporter.ok('every row has the same height, drawn or not', heights.length === 1, JSON.stringify(heights))
    for (const share of [1, 0.5, 0.13, 0]) { await scrollTree(share); const seen = await look(); reporter.ok(`after a jump to ${share * 100} % every row in view is drawn`, seen.rows > 10 && seen.empty === 0, JSON.stringify(seen)) }

    // Keys
    await button(folderName(1)).focus()
    const expectFocus = async (name, target) => { await sleep(250); const seen = await look(); reporter.ok(name, seen.focus === target && seen.visible && seen.empty === 0, JSON.stringify(seen)) }
    await page.keyboard.press('End')
    await expectFocus('End goes to the very last row', 'Wurzel.md')
    await page.keyboard.press('Home')
    await expectFocus('Home goes to the first row', folderName(1))
    for (let step = 0; step < 60; step += 1) await page.keyboard.press('ArrowDown')
    await expectFocus('60 times ArrowDown walks 60 rows', notePath(3, 8))
    await page.keyboard.press('ArrowLeft')
    await expectFocus('ArrowLeft goes to the folder', folderName(3))
    await page.keyboard.type('wur')
    await expectFocus('typing a name jumps to a row far out of view', 'Wurzel.md')
    await button(folderName(17)).focus()
    await page.keyboard.press('ArrowLeft'); await sleep(200)
    reporter.ok('ArrowLeft closes the folder', await button(notePath(17, 1)).count() === 0)
    await page.keyboard.press('ArrowRight'); await sleep(200)
    reporter.ok('ArrowRight opens it again', await button(notePath(17, 1)).count() === 1)

    // Selection over rows that are far apart
    await button(notePath(4, 1)).click({ modifiers: ['Control'] })
    await button(notePath(12, 1)).click({ modifiers: ['Shift'] }); await sleep(200)
    const picked = await page.locator('.file-tree__row.is-selected').count()
    reporter.ok('Shift+click selects everything between two far apart rows', picked === 8 * (perFolder + 1) + 1, picked)
    await page.keyboard.press('Shift+ArrowDown'); await sleep(200)
    reporter.ok('Shift+ArrowDown takes one more', await page.locator('.file-tree__row.is-selected').count() === picked + 1)
    await page.keyboard.press('Escape'); await sleep(200)
    reporter.ok('Escape ends the selection', await page.locator('.file-tree__row.is-selected').count() === 0)

    // Renaming
    await button(notePath(15, 10)).focus()
    await page.keyboard.press('F2')
    await page.locator('.file-tree__rename-input').waitFor()
    await page.keyboard.press('Control+a')
    await page.keyboard.type('Umbenannt.md')
    await scrollTree(0)
    reporter.ok('a rename survives scrolling away', await page.locator('.file-tree__rename-input').inputValue() === 'Umbenannt.md')
    await page.keyboard.press('Enter')
    await until(() => fs.existsSync(path.join(profile.vault, folderName(15), 'Umbenannt.md')), 'the renamed file')
    await until(async () => (await look()).focus === `${folderName(15)}/Umbenannt.md`, 'the focus on the renamed row').catch(() => undefined)
    await expectFocus('the renamed row has the focus', `${folderName(15)}/Umbenannt.md`)

    // The refresh of the tree that the rename brings is over before anything is grabbed.
    await until(async () => await button(notePath(15, 10)).count() === 0 && await button(`${folderName(15)}/Umbenannt.md`).count() === 1, 'the refreshed tree')
    // Drag and drop with the real mouse: the list scrolls during the drag until the grabbed row is far out of view.
    const centre = async (target) => { const box = await button(target).boundingBox(); return [box.x + 60, box.y + box.height / 2] }
    let nudge = 0
    const dragging = () => page.evaluate(() => document.querySelector('.file-tree__item.is-dragging > .file-tree__row [data-path]')?.dataset.path ?? '')
    /** Goes to the note, waits until its row rests, presses, and moves like a hand that keeps moving. Says what is in the hand. */
    const grab = async (target, afterPress) => {
      await button(target).scrollIntoViewIfNeeded()
      let from = await centre(target)
      await until(async () => { const last = from; await sleep(100); from = await centre(target); return from[1] === last[1] }, 'the list at rest')
      await page.mouse.move(...from)
      await page.mouse.down()
      if (afterPress) await afterPress()
      await until(async () => {
        nudge += 1
        await page.mouse.move(from[0] + 8 + nudge % 2, from[1] + 12, { steps: 4 })
        return await dragging() !== ''
      }, 'a note in the hand', 3000).catch(() => undefined)
      return dragging()
    }
    const letGo = async () => { await page.keyboard.press('Escape'); await page.mouse.up(); await sleep(300) }

    // The list goes elsewhere and the tree changes in the same frame: the list stays where it went.
    const went = await page.evaluate(async () => {
      const wrap = document.querySelector('.file-tree-wrap')
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      wrap.scrollTop = 7000
      await wait(1000)
      const before = wrap.scrollTop
      const mark = document.createElement('i')
      mark.hidden = true
      wrap.scrollTop = 200
      wrap.append(mark)
      await wait(300)
      const after = wrap.scrollTop
      mark.remove()
      return { before, after }
    })
    reporter.ok('a change of the tree does not undo a scroll of the same moment', went.before === 7000 && went.after === 200, JSON.stringify(went))
    // A row arrives above right after the press: the note that was pressed is the one in the hand.
    await sleep(900)
    const pressed = await grab(notePath(1, 12), () => page.evaluate(() => {
      const row = document.createElement('div')
      row.id = 'row-from-outside'
      row.style.height = '31px'
      document.querySelector('.file-tree').prepend(row)
    }))
    reporter.ok('a row arriving above right after the press does not change the note in the hand', pressed === notePath(1, 12), pressed || 'nothing')
    await letGo()
    await page.evaluate(() => document.getElementById('row-from-outside').remove())
    await sleep(900)

    // The list may still move for a good reason between measuring and pressing. A person then grabs again; so does this.
    const hold = async (target) => {
      let held = ''
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        held = await grab(target)
        if (held === target) return
        console.log(`note switch: try ${attempt}, in the hand: ${held || 'nothing'}`)
        await letGo()
      }
      throw new Error(`the note cannot be grabbed, in the hand: ${held || 'nothing'}`)
    }
    /** The number of notes under the list: made from the same list as the rows, but it is not held back during a drag. */
    const noteCount = () => page.evaluate(() => Number(/\d+/u.exec(document.querySelector('.sidebar-footer').textContent)[0]))
    const rowTops = () => page.evaluate(() => JSON.stringify([...document.querySelectorAll('.file-tree__entry-button')].map((item) => [item.dataset.path, item.getBoundingClientRect().top])))
    /**
     * Another device adds a note while `dragged` is in the hand. The app has the new list (the window is told it, and the number of
     * notes under the list has gone up), but no row comes or moves until the drag is over.
     */
    const arrivesMeanwhile = async (name, dragged) => {
      const relative = `${folderName(18)}/${name}.md`
      const [notes, rows] = [await noteCount(), await rowTops()]
      fs.writeFileSync(path.join(profile.vault, relative), `# ${name}\n`)
      await until(async () => await noteCount() === notes + 1, `the app has the list with ${name}`)
      const listed = await page.evaluate(async (wanted) => { const has = (list) => list.some((entry) => entry.relativePath === wanted || has(entry.children ?? [])); return has(await window.fanotes.getTree()) }, relative)
      await sleep(500)
      reporter.ok(`${name}: the new list is in the window during the drag`, listed && await noteCount() === notes + 1)
      reporter.ok(`${name}: its row is not shown yet`, await button(relative).count() === 0)
      reporter.ok(`${name}: no row has moved`, await rowTops() === rows)
      reporter.ok(`${name}: a refresh of the tree does not end the drag`, await dragging() === dragged, await dragging())
      return relative
    }
    /** Fails by its own line, not by a time-out of the whole check. */
    const rowComes = async (name, relative) => { await until(async () => await button(relative).count() === 1, `the row of ${relative}`, 5000).catch(() => undefined); reporter.ok(name, await button(relative).count() === 1) }

    // The drag ends without a drop: the row that was held back comes, and nothing has moved to another folder.
    await hold(notePath(1, 7))
    const first = await arrivesMeanwhile('Von aussen 1', notePath(1, 7))
    await page.keyboard.press('Escape')
    await rowComes('after Escape the row that was held back is shown', first)
    await page.mouse.up()
    await hold(notePath(1, 7))
    const second = await arrivesMeanwhile('Von aussen 2', notePath(1, 7))
    const beside = await page.locator('.sidebar-footer').boundingBox()
    await page.mouse.move(beside.x + 20, beside.y + beside.height / 2, { steps: 4 })
    await page.mouse.up()
    await rowComes('after letting go outside the list the row that was held back is shown', second)
    reporter.ok('without a drop on a folder the note stays where it was', fs.existsSync(path.join(profile.vault, notePath(1, 7))) && await button(notePath(1, 7)).count() === 1)

    await hold(notePath(1, 7))
    const outside = await arrivesMeanwhile('Von aussen', notePath(1, 7))
    await page.evaluate((target) => document.querySelector(`[data-path="${target}"]`).scrollIntoView({ block: 'center' }), folderName(18))
    const marked = () => page.evaluate(() => [...document.querySelectorAll('.file-tree__row.is-drop-target [data-path]')].map((item) => item.dataset.path).join())
    // The simulated mouse sends `dragenter` for the first move over a row and `dragover`, which marks it, from the second on.
    await until(async () => {
      nudge += 1
      const [x, y] = await centre(folderName(18))
      await page.mouse.move(x + nudge % 8, y)
      return await marked() === folderName(18)
    }, 'the drop target').catch(() => undefined)
    reporter.ok('the folder under the pointer is marked as the target', (await marked()) === folderName(18), `marked "${await marked()}", dragged "${await dragging()}"`)
    await page.mouse.up()
    const moved = path.join(profile.vault, folderName(18), 'Thema 01-07.md')
    await until(() => fs.existsSync(moved), 'the dropped note').catch(() => undefined)
    reporter.ok('a note dropped on a folder 400 rows away is moved there', fs.existsSync(moved) && !fs.existsSync(path.join(profile.vault, notePath(1, 7))))

    await rowComes('after the drop the note from outside is shown', outside)

    // A note opened from elsewhere scrolls its row into view.
    await scrollTree(0)
    await page.keyboard.press('Control+o')
    await page.locator('.quick-open input, .command-palette input, [role="dialog"] input').first().waitFor()
    await page.keyboard.type('Thema 19-20')
    await sleep(500)
    await page.keyboard.press('Enter')
    await until(async () => (await active()) === notePath(19, 20), 'the note opened by search')
    await sleep(2000)
    const shown = await page.evaluate(() => { const frame = document.querySelector('.file-tree-wrap').getBoundingClientRect(); const row = document.querySelector('.file-tree__item.is-active > .file-tree__row'); const box = row.getBoundingClientRect(); return { visible: box.top >= frame.top && box.bottom <= frame.bottom, drawn: Boolean(row.querySelector('.file-tree__icon')), scrolled: Math.round(document.querySelector('.file-tree-wrap').scrollTop), below: Math.round(box.top - frame.bottom) } })
    reporter.ok('the list scrolls to a note opened by search', shown.visible && shown.drawn, JSON.stringify(shown))
  }
  await quit(app, page)
} catch (error) {
  console.error(error)
  reporter.ok('note switch electron ran', false, String(error).slice(0, 300))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`note switch electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)

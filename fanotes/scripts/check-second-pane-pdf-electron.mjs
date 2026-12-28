// A PDF in the second pane: the first time it opens at the top of its first page, as wide as the pane; later it comes back
// where it was left (page, zoom), in a pane of another width and after a restart too. The PDF in the main pane does not move.
// Real Electron under Xvfb, temp profile. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
// FANOTES_SECOND_PANE_SHOTS=<dir> saves a screenshot of each state.
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, makePdf, openFileTab, quit, sleep, stop, until, waitPdfRendered } from './lib/desktop-flow.mjs'

const report = createReporter()
const { failed, count } = report
/** With all of what was seen when it is red. */
const ok = (name, pass, detail = '') => { if (!pass) console.log(`  seen: ${detail}`); return report.ok(name, pass, detail) }
const shots = process.env.FANOTES_SECOND_PANE_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const profile = createProfile('second-pane-', {})
const upright = (pages) => Array.from({ length: pages }, () => '[0 0 595 842]')
for (const [name, boxes] of [['Haupt', upright(6)], ['Skript', upright(12)], ['Quer', Array(12).fill('[0 0 842 595]')], ['Beide', upright(8)]]) fs.writeFileSync(path.join(profile.vault, `${name}.pdf`), makePdf(boxes, name))
fs.writeFileSync(path.join(profile.vault, 'Text.md'), '# Text\n\nEin Satz.\n')
let app = launch(profile)
let browser = null
let page = null
const begin = async () => {
  const connected = await connect(app)
  browser = connected.browser
  page = connected.page
  await dismissNotices(page)
}
/** What the pane shows, in the pane's own pixels: the page under its top edge, how far into it, and how the page lies in it. */
const look = (second) => page.evaluate(({ split }) => {
  const sheet = [...document.querySelectorAll('.unified-paper')].find((node) => (node.closest('.unified-note-view').classList.contains('is-main-pane') || !document.querySelector('.split-pane-head')) !== split)
  const view = sheet?.closest('.unified-note-view')
  const pages = [...(sheet?.querySelectorAll('[data-pdf-page]') ?? [])]
  if (!view || !pages.length) return null
  const box = view.getBoundingClientRect()
  const at = pages.find((node) => node.getBoundingClientRect().bottom > box.top + 20) ?? pages.at(-1)
  const rect = at.getBoundingClientRect()
  return {
    page: Number(at.dataset.pdfPage),
    above: Math.round(rect.top - box.top),
    into: Math.round((box.top - rect.top) / rect.height * 1000) / 1000,
    left: Math.round(rect.left - box.left),
    right: Math.round(box.left + view.clientWidth - rect.right),
    width: Math.round(rect.width),
    pane: view.clientWidth,
    mode: view.getAttribute('data-camera-fit') ?? 'own zoom',
    painted: [...at.querySelectorAll('canvas')].some((canvas) => canvas.width > 0),
  }
}, { split: second })
/** The pane once it stands still: three equal looks, each half a second after the other. */
const still = async (second = true) => {
  let last = ''
  let same = 0
  return until(async () => {
    const now = await look(second)
    same = now?.painted && JSON.stringify(now) === last ? same + 1 : 0
    last = JSON.stringify(now)
    return same >= 2 ? now : null
  }, `the ${second ? 'second' : 'main'} pane stands still (last seen ${last})`, 20_000, 500)
}
const toTheRight = async (name) => {
  await page.locator(`.file-tree__row[data-path="${name}"], .file-tree__entry-button[data-path="${name}"]`).first().click({ button: 'right' })
  await page.locator('.file-tree__context-menu button', { hasText: 'Rechts öffnen' }).first().click()
  await page.locator('.split-pane-head strong', { hasText: name.replace(/\.\w+$/u, '') }).waitFor()
}
/** The PDF in the second pane gets another name in the file list. */
const rename = async (name, to) => {
  await page.locator(`.file-tree__row[data-path="${name}.pdf"], .file-tree__entry-button[data-path="${name}.pdf"]`).first().click({ button: 'right' })
  await page.locator('.file-tree__context-menu button', { hasText: 'Umbenennen' }).first().click()
  await page.locator('.file-tree__rename-input').fill(to)
  await page.locator('.file-tree__rename-input').press('Enter')
  await page.locator('.split-pane-head strong', { hasText: to }).waitFor()
}
const closeSecond = async () => { await page.locator('button[aria-label="Teilung schließen"]').click(); await page.locator('.split-pane-head').waitFor({ state: 'detached' }) }
const middleOfSecond = async () => { const box = await page.locator('.unified-note-view:not(.is-main-pane)').last().boundingBox(); await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2) }
const wheel = async (turns, step = 500) => { await middleOfSecond(); for (let turn = 0; turn < turns; turn += 1) { await page.mouse.wheel(0, step); await sleep(60) } }
const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }
const say = JSON.stringify
/** The page fills the pane: nothing cut off, no wide empty stage, the same room on both sides. */
const fits = (now) => now.left >= -1 && now.right >= -1 && now.width > now.pane * 0.85 && Math.abs(now.left - now.right) <= 3
const atTop = (now) => now.page === 1 && now.above >= -3 && now.above <= 22
const samePlace = (a, b, room = 0.03) => Math.abs(a.page + a.into - b.page - b.into) <= room
const step = async (name, body) => { try { await body() } catch (error) { ok(name, false, String(error?.message ?? error).split('\n')[0]) } await shot(name.replace(/\W+/gu, '-').slice(0, 50)) }

try {
  await begin()
  await openFileTab(page, 'Haupt')
  await waitPdfRendered(page)
  let mainWas = null
  await step('first opening', async () => {
    await toTheRight('Skript.pdf')
    const now = await still()
    ok('first opening: the top of the first page', atTop(now), say(now))
    ok('first opening: the page fills the pane', fits(now), say(now))
    mainWas = await still(false)
    ok('first opening: the PDF in the main pane still fills its pane', fits(mainWas) && atTop(mainWas), say(mainWas))
  })
  await step('a page lying on its side', async () => {
    await toTheRight('Quer.pdf')
    const now = await still()
    ok('a page lying on its side: top and width', atTop(now) && fits(now), say(now))
    // Moved and brought back to the top, so its place is remembered.
    await wheel(2, 200)
    await sleep(400)
    await wheel(4, -200)
    await still()
  })
  let left = null
  await step('back where it was left', async () => {
    await toTheRight('Skript.pdf')
    await still()
    await wheel(9)
    left = await still()
    await closeSecond()
    await toTheRight('Skript.pdf')
    const now = await still()
    ok('left further down, it opens there again', left.page >= 3 && samePlace(left, now) && fits(now), `${say(left)} -> ${say(now)}`)
  })
  await step('a narrower pane', async () => {
    await toTheRight('Text.md')
    const grip = await page.locator('.split-divider').boundingBox()
    await page.mouse.move(grip.x + grip.width / 2, grip.y + 300)
    await page.mouse.down()
    await page.mouse.move(grip.x + 60, grip.y + 300, { steps: 6 })
    await page.mouse.move(grip.x + 130, grip.y + 300, { steps: 6 })
    await page.mouse.up()
    await toTheRight('Skript.pdf')
    const now = await still()
    ok('in a pane of another width: the same place, and the page fills it', left.pane - now.pane > 60 && samePlace(left, now) && fits(now), `${say(left)} -> ${say(now)}`)
    left = now
    await toTheRight('Quer.pdf')
    const top = await still()
    ok('left at the top of a wider pane, no empty room is above the page', atTop(top) && fits(top), say(top))
    await toTheRight('Skript.pdf')
    await still()
    const row = await page.evaluate(() => [...document.querySelectorAll('.split-pdf-toolbar :is(button, input)')].map((node) => ({ name: node.getAttribute('aria-label') || node.textContent, box: node.getBoundingClientRect() })).filter(({ box }) => box.width > 0).map(({ name, box }) => [name, Math.round(box.left), Math.round(box.right)]))
    ok('in a narrow pane no control lies on another', row.length > 5 && row.every(([, start], at) => !at || start >= row[at - 1][2] - 1), say(row))
  })
  await step('the own zoom', async () => {
    await page.locator('.split-pdf-toolbar button[aria-label="Vergrößern"]').first().click()
    await page.locator('.split-pdf-toolbar button[aria-label="Vergrößern"]').first().click()
    const zoomed = await still()
    await closeSecond()
    await toTheRight('Skript.pdf')
    const now = await still()
    ok('the own zoom stays', zoomed.width > left.width * 1.1 && Math.abs(now.width - zoomed.width) <= 2 && samePlace(zoomed, now), `${say(left)} -> ${say(zoomed)} -> ${say(now)}`)
    left = now
  })
  await step('renamed while it is open', async () => {
    // Skript.pdf has a zoom of its own here, Quer.pdf the width of the pane.
    for (const [name, to] of [['Skript', 'Folien'], ['Quer', 'Breit']]) {
      await toTheRight(`${name}.pdf`)
      await still()
      await wheel(3)
      const before = await still()
      await rename(name, to)
      const now = await still()
      const kept = say(before) === say(now)
      ok(`${name}.pdf renamed: the second pane stays exactly where it is`, before.page > 1 && kept, `${say(before)} -> ${say(now)}`)
      await wheel(2)
      const further = await still()
      await closeSecond()
      await toTheRight(`${to}.pdf`)
      const again = await still()
      ok(`${name}.pdf renamed, moved on, closed: under its new name it comes back there`, !samePlace(before, further) && samePlace(further, again) && Math.abs(further.width - again.width) <= 2 && further.mode === again.mode, `${say(further)} -> ${say(again)}`)
      await rename(to, name)
      const back = await still()
      ok(`${name}.pdf has its old name again: still there`, say(again) === say(back), `${say(again)} -> ${say(back)}`)
    }
    await toTheRight('Skript.pdf')
    left = await still()
  })
  await step('the same PDF in the main pane', async () => {
    await closeSecond()
    await openFileTab(page, 'Beide')
    await until(async () => (await page.locator('.note-tab.active').textContent()).includes('Beide'), 'Beide is in the main pane')
    await still(false)
    const box = await page.locator('.unified-note-view').first().boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let turn = 0; turn < 8; turn += 1) { await page.mouse.wheel(0, 500); await sleep(60) }
    const main = await still(false)
    await openFileTab(page, 'Haupt')
    await until(async () => (await page.locator('.note-tab.active').textContent()).includes('Haupt'), 'Haupt is in the main pane')
    await sleep(700)
    const wide = await look(false)
    await toTheRight('Beide.pdf')
    const now = await still()
    ok('read in the main pane, it still opens at the top the first time', main.page >= 2 && atTop(now) && fits(now), `${say(main)} -> ${say(now)}`)
    const haupt = await still(false)
    const kept = await page.evaluate(() => JSON.stringify(JSON.parse(localStorage.getItem('fanotes.paperView.v1') ?? '{}')['Haupt.pdf'] ?? null))
    ok('the PDF in the main pane is where it was', fits(haupt) && atTop(haupt), `${say(mainWas)} -> alone ${say(wide)} -> ${say(haupt)}, remembered ${kept}`)
    await closeSecond()
    await openFileTab(page, 'Beide')
    await until(async () => (await page.locator('.note-tab.active').textContent()).includes('Beide'), 'Beide is back in the main pane')
    const back = await still(false)
    ok('and the main pane keeps its own place in it', samePlace(main, back), `${say(main)} -> ${say(back)}`)
  })
  await step('a second pane right after opening', async () => {
    await closeSecond().catch(() => undefined)
    const seen = []
    for (let round = 0; round < 8; round += 1) {
      await openFileTab(page, 'Beide')
      await until(async () => (await page.locator('.note-tab.active').textContent()).includes('Beide'), 'Beide is in the main pane')
      await openFileTab(page, 'Haupt')
      await until(async () => (await page.locator('.note-tab.active').textContent()).includes('Haupt'), 'Haupt is in the main pane')
      await sleep(round * 60)
      await toTheRight('Skript.pdf')
      const main = await still(false)
      seen.push(`${main.width} of ${main.pane} ${main.mode}`)
      if (!fits(main) || main.mode !== 'width') break
      await closeSecond()
    }
    ok('a second pane opened at once: the PDF in the main pane still takes the new width', seen.length === 8, say(seen.slice(-2)))
  })
  await step('after a restart', async () => {
    await openFileTab(page, 'Haupt')
    await toTheRight('Skript.pdf')
    const before = await still()
    await sleep(1200)
    await quit(app, page)
    await stop(app, browser)
    app = launch(profile)
    await begin()
    await page.locator('.split-pane-head').waitFor({ timeout: 20_000 })
    const now = await still()
    ok('after a restart the second pane is as before', samePlace(before, now) && Math.abs(before.width - now.width) <= 2 && Math.abs(before.left - now.left) <= 3, `${say(before)} -> ${say(now)}`)
    const main = await still(false)
    ok('after a restart the PDF in the main pane is at its top', atTop(main) && fits(main), say(main))
  })
} catch (error) {
  ok('the check ran to its end', false, String(error?.stack ?? error))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`second-pane-pdf-electron: ${count() - failed()}/${count()} passed`)
process.exit(failed() ? 1 : 0)

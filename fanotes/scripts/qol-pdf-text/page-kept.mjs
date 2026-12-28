// A PDF reopens on the page the person turned to by key, button, number or thumbnail, a typed note where the keys scrolled to.
// Scrolls and layouts of the app itself are never remembered.
import assert from 'node:assert/strict'
import fs from 'node:fs'

const pdfs = ['Blatt Taste', 'Blatt Liste', 'Blatt Knopf', 'Blatt Nummer', 'Blatt eilig', 'Blatt unberührt', 'Blatt App']
const texts = ['Lang Seite', 'Lang geöffnet', 'Lang Pfeil', 'Lang unberührt', 'Lang App']
const long = `# Lang\n\n${Array.from({ length: 220 }, (_, line) => `Absatz ${line} mit Kraft mal Weg.`).join('\n\n')}\n`
export const seed = ({ at, pdf }) => {
  for (const name of pdfs) fs.writeFileSync(at(`${name}.pdf`), pdf)
  for (const name of texts) fs.writeFileSync(at(`${name}.md`), long)
}

export default async ({ page, sleep, until, openFile, waitPdfRendered, atPage, pageNumber, goTo }) => {
  const wrong = []
  const remembered = (file) => page.evaluate((name) => JSON.parse(localStorage.getItem('fanotes.paperView.v1') ?? '{}')[name] ?? null, file)
  /** The scroller of the open note, moved by `by` from a script: as a layout of the app does it. */
  const scroller = (by = 0) => page.evaluate((move) => {
    let node = document.querySelector('.pdf-note-view, .unified-paper, .cm-content')
    while (node && !(node.scrollHeight > node.clientHeight + 4 && /auto|scroll/u.test(getComputedStyle(node).overflowY))) node = node.parentElement
    if (move) node.scrollTop += move
    return Math.round(node.scrollTop)
  }, by)
  /** The line of text at the top of the window and where it stands: what the person sees, also when a heading above is laid out higher. */
  const topLine = () => page.evaluate(() => {
    const top = document.querySelector('.paper-view').getBoundingClientRect().top
    const line = [...document.querySelectorAll('.cm-line')].find((entry) => entry.getBoundingClientRect().bottom > top + 1)
    return { text: line?.textContent ?? '', y: Math.round((line?.getBoundingClientRect().top ?? 0) - top) }
  })
  const sameLine = (name, left, back) => { if (left.text !== back.text || Math.abs(left.y - back.y) > 4) wrong.push(`${name}: left at "${left.text}" (${left.y}), reopened at "${back.text}" (${back.y})`) }
  const leave = async () => { await openFile(page, 'Heft'); await sleep(600) }
  const openPdf = async (name) => { await openFile(page, name); await waitPdfRendered(page, 1); await sleep(800) }
  /** Opened again: on page `want`, and still there when the layout has settled. */
  const comesBack = async (name, want, what) => {
    await openFile(page, name)
    await until(async () => await pageNumber() === String(want), what, 4000).catch(() => undefined)
    await sleep(2400)
    const shown = await pageNumber()
    if (shown !== String(want)) wrong.push(`${what}: left on page ${want}, reopened on page ${shown}`)
  }
  const three = async (press) => { for (const want of [2, 3, 4]) { await press(); await atPage(want, 'turned'); await sleep(400) } }
  const ways = {
    'Blatt Taste': async () => { await page.locator('.pdf-note-view').focus(); await three(() => page.keyboard.press('PageDown')) },
    'Blatt Liste': () => three(() => page.keyboard.press('PageDown')),
    'Blatt Knopf': () => three(() => page.locator('button[aria-label="Nächste Seite"]').click()),
    'Blatt Nummer': () => goTo(4),
    // Left while the page is still on its way.
    'Blatt eilig': async () => { await goTo(3); await page.keyboard.press('PageDown') },
  }
  for (const [name, turn] of Object.entries(ways)) {
    await openPdf(name)
    await turn()
    // Read for a while. Leaving at once hid the fault: the click on the other note then counted for the scroll still on its way.
    if (name !== 'Blatt eilig') await sleep(1500)
    await leave()
    await comesBack(name, 4, name)
  }

  const pageKeys = async () => { for (let press = 0; press < 4; press += 1) { await page.keyboard.press('PageDown'); await sleep(300) } }
  const typed = {
    // Just opened from the list, nothing clicked in it.
    'Lang geöffnet': pageKeys,
    'Lang Seite': pageKeys,
    // Held down: the first press and its repeats.
    'Lang Pfeil': async () => { for (let press = 0; press < 70; press += 1) { await page.keyboard.down('ArrowDown'); await sleep(25) } await page.keyboard.up('ArrowDown') },
  }
  for (const [name, turn] of Object.entries(typed)) {
    await openFile(page, name)
    await sleep(2400)
    if (name !== 'Lang geöffnet') await page.locator('.cm-content').first().click({ position: { x: 60, y: 60 } })
    await turn()
    await sleep(1200)
    assert.ok(await scroller() > 800, `${name}: the keys scrolled the note`)
    const left = await topLine()
    await leave()
    await openFile(page, name)
    await sleep(2600)
    sameLine(name, left, await topLine())
  }

  // Opened, laid out again for another window size, scrolled by the app: nothing the person chose.
  const width = await page.evaluate(() => window.innerWidth)
  const resized = async () => {
    await page.evaluate(() => window.resizeTo(window.outerWidth - 200, window.outerHeight))
    await until(async () => await page.evaluate(() => window.innerWidth) < width, 'the window is narrower', 5000)
    await sleep(600)
    await page.evaluate(() => window.resizeTo(window.outerWidth + 200, window.outerHeight))
    await until(async () => await page.evaluate(() => window.innerWidth) === width, 'the window is as wide as before', 5000)
    await sleep(600)
  }
  for (const [name, file] of [['Blatt unberührt', 'Blatt unberührt.pdf'], ['Lang unberührt', 'Lang unberührt.md']]) {
    await openFile(page, name)
    await sleep(2600)
    await resized()
    const from = await scroller()
    assert.ok(await scroller(2500) > from + 500, `${name}: scrolled by the app`)
    await sleep(600)
    await leave()
    const entry = await remembered(file)
    if (entry) wrong.push(`${name}: a spot nobody chose is remembered (${JSON.stringify(entry)})`)
  }
  // Turned to a page by the person, moved away later by the app: the page of the person counts.
  await openPdf('Blatt App')
  await goTo(4)
  await sleep(2000)
  await scroller(3000)
  await atPage(6, 'moved by the app').catch(async () => assert.notEqual(await pageNumber(), '4', 'moved by the app'))
  await sleep(600)
  await leave()
  await comesBack('Blatt App', 4, 'Blatt App')
  await openFile(page, 'Lang App')
  await sleep(2400)
  await page.locator('.cm-content').first().click({ position: { x: 60, y: 60 } })
  await pageKeys()
  await sleep(2000)
  const chosen = await topLine()
  await scroller(1500)
  await sleep(600)
  await leave()
  await openFile(page, 'Lang App')
  await sleep(2600)
  sameLine('Lang App', chosen, await topLine())
  assert.equal(wrong.length, 0, wrong.join('; '))
}

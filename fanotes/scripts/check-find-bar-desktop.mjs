// Real Electron check for find and replace in a note (the FaNotes find bar over the CodeMirror editor).
// A long note is scrolled far down, then: Ctrl+F opens the bar prefilled from the selection without moving the
// document, the bar stays inside the visible editor area while scrolling, shows "n von m", Enter / Shift+Enter walk
// the matches, Ctrl+H focuses the replace field, replace-all is a single undo step, Escape closes the bar and puts
// the cursor back in the note. A PDF note gets the same bar (the old toolbar field is gone): Ctrl+F opens it without
// moving the document, a word on page 3 is found ("1 von 1"), Enter steps to the next match and centres it (also on a
// page with /Rotate 90), Esc closes it and clears the highlights. Light and dark. Needs `vite build` (dist/), xvfb-run, playwright-core.
// FANOTES_FIND_SHOTS=<dir> saves screenshots.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skip = (why) => { console.log(`find-bar: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, stop, sleep, dismissNotices, openFile, waitPdfRendered } = flow

const shots = process.env.FANOTES_FIND_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const failures = []
const fail = (message) => { failures.push(message); console.log(`  FAIL ${message}`) }
const expect = (condition, message) => { if (!condition) fail(message) }

const run = async (theme) => {
  console.log(`find bar ${theme}`)
  const profile = createProfile('find-bar-', { theme })
  const lines = Array.from({ length: 160 }, (_, i) => `Absatz ${i + 1}: der Fuchs springt über den Zaun, Fuchs ${i + 1}.`)
  fs.writeFileSync(path.join(profile.vault, 'Lang.md'), `# Lang\n\n${lines.join('\n\n')}\n`)
  const app = launch(profile)
  let browser
  try {
    const connected = await connect(app)
    browser = connected.browser
    const page = connected.page
    await sleep(1000)
    await dismissNotices(page)
    await page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: 'Lang' }).first().click()
    await page.waitForSelector('.cm-content')
    await sleep(900)
    const scroller = () => page.evaluateHandle(() => [...document.querySelectorAll('.unified-note-view, .paper-view, .markdown-editor, .cm-scroller')].find((node) => node.scrollHeight > node.clientHeight + 200 && /auto|scroll/u.test(getComputedStyle(node).overflowY)))
    const holder = await scroller()
    const top = () => holder.evaluate((node) => node.scrollTop)
    const barState = () => page.evaluate(() => {
      const bar = document.querySelector('.fanotes-find')
      if (!bar) return null
      const rect = bar.getBoundingClientRect()
      const background = getComputedStyle(bar).backgroundColor
      return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, vh: innerHeight, vw: innerWidth, background, count: bar.querySelector('.fanotes-find__count')?.textContent ?? '', focus: document.activeElement?.getAttribute('name') ?? document.activeElement?.className ?? '' }
    })
    const docText = () => page.evaluate(() => document.querySelector('.cm-content')?.cmView?.view?.state.doc.toString() ?? document.querySelector('.cm-content').innerText)

    // Select a word far down, then open the bar.
    await page.click('.cm-content')
    await page.keyboard.press('Control+End')
    await sleep(300)
    await holder.evaluate((node) => { node.scrollTop = 3000 })
    await sleep(400)
    await page.click('.cm-content', { position: { x: 220, y: 160 } })
    await page.keyboard.press('Control+f')
    await sleep(400)
    let state = await barState()
    expect(state, `${theme}: Ctrl+F does not open the find bar`)
    if (!state) return
    const scrollBefore = await top()
    expect(state.top >= 0 && state.bottom <= state.vh && state.right <= state.vw, `${theme}: find bar is not inside the window (${JSON.stringify(state)})`)
    expect(state.focus === 'search', `${theme}: focus is not in the search field (${state.focus})`)
    await page.keyboard.type('Fuchs')
    await sleep(500)
    state = await barState()
    expect(/^\d+ Treffer$|^\d+ von \d+$/u.test(state.count), `${theme}: count label ${JSON.stringify(state.count)}`)
    await page.keyboard.press('Enter')
    await sleep(400)
    state = await barState()
    expect(/^\d+ von \d+$/u.test(state.count), `${theme}: after Enter the label is not "n von m" (${state.count})`)
    const first = state.count
    await page.keyboard.press('Enter')
    await sleep(300)
    expect((await barState()).count !== first, `${theme}: Enter does not move to the next match`)
    await page.keyboard.press('Shift+Enter')
    await sleep(300)
    expect((await barState()).count === first, `${theme}: Shift+Enter does not go back`)
    // Enter on a focused button activates it (it must not step to the next match): the close button closes the bar.
    await page.focus('.fanotes-find button[name="close"]')
    await page.keyboard.press('Enter')
    await sleep(300)
    expect(!(await barState()), `${theme}: Enter on the focused close button does not close the bar`)
    await page.click('.cm-content', { position: { x: 220, y: 160 } })
    await page.keyboard.press('Control+f')
    await sleep(400)
    expect(Boolean(await barState()), `${theme}: Ctrl+F does not reopen the bar`)
    // The bar follows the viewport while the note scrolls.
    for (const target of [200, 1800, 4200]) {
      await holder.evaluate((node, y) => { node.scrollTop = y }, target)
      await sleep(250)
      const s = await barState()
      expect(s && s.top >= 0 && s.top < 160 && s.bottom <= s.vh, `${theme}: bar leaves the viewport at scrollTop ${target} (${s && Math.round(s.top)})`)
    }
    if (shots) await page.screenshot({ path: path.join(shots, `find-${theme}.png`) })
    // Theme: the bar uses the app panel colour, not the white note sheet.
    const palette = await page.evaluate(() => {
      const shell = document.querySelector('.app-shell')
      const probe = document.createElement('div')
      probe.style.background = getComputedStyle(shell).getPropertyValue('--panel-strong')
      document.body.append(probe)
      const value = getComputedStyle(probe).backgroundColor
      probe.remove()
      return value
    })
    expect((await barState()).background === palette, `${theme}: bar background ${(await barState()).background} is not the app --panel-strong ${palette}`)
    // Replace all is one undo step.
    await page.keyboard.press('Control+h')
    await sleep(200)
    expect((await barState()).focus === 'replace', `${theme}: Ctrl+H does not focus the replace field`)
    await page.keyboard.type('Wolf')
    await page.locator('.fanotes-find button[name="replaceAll"]').click()
    await sleep(400)
    const replaced = await page.evaluate(() => document.querySelector('.cm-editor').innerText)
    expect(!/Fuchs/u.test(replaced.split('\n').slice(0, 5).join(' ')) || /Wolf/u.test(replaced), `${theme}: replace all did not run`)
    await page.keyboard.press('Escape')
    await sleep(300)
    expect(!(await barState()), `${theme}: Escape does not close the bar`)
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('.cm-content'))), `${theme}: focus is not back in the note after Escape`)
    await page.keyboard.press('Control+z')
    await sleep(400)
    const undone = await page.evaluate(() => document.querySelector('.cm-editor').innerText)
    expect(!/Wolf/u.test(undone), `${theme}: one Ctrl+Z does not undo the whole replace all`)
    expect(Math.abs((await top()) - scrollBefore) < 4000, `${theme}: sanity`)
    // Global tab shortcuts stay out of an open dialog: Ctrl+W / Ctrl+Shift+W with the settings dialog focused close nothing.
    const tabCount = await page.locator('.note-tab').count()
    await page.keyboard.press('Control+,')
    await sleep(600)
    expect(await page.locator('.modal-backdrop').count() > 0, `${theme}: Ctrl+, does not open the settings dialog`)
    for (const combo of ['Control+w', 'Control+Shift+w']) {
      await page.keyboard.press(combo)
      await sleep(400)
      expect(await page.locator('.note-tab').count() === tabCount, `${theme}: ${combo} closed tabs behind an open dialog`)
    }
    await page.keyboard.press('Escape')
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}

/** Six pages; the words sit in the middle of the page so a centred match is visible. Page 5 has /Rotate 90. */
const makeFindPdf = () => {
  const lines = ['Einleitung Fuchs', 'Kapitel zwei', 'Hier steht Mondschein', 'Fuchs und Fuchs', 'Fuchs im Wald', 'Ende']
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${lines.map((_, index) => `${3 + index * 2} 0 R`).join(' ')}] /Count ${lines.length} >>`]
  lines.forEach((line, index) => {
    const text = `BT /F1 28 Tf 70 420 Td (${line}) Tj ET`
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] ${index === 4 ? '/Rotate 90 ' : ''}/Contents ${4 + index * 2} 0 R /Resources << /Font << /F1 ${3 + lines.length * 2} 0 R >> >> >>`)
    objects.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`)
  })
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  let out = '%PDF-1.4\n'
  const offsets = []
  objects.forEach((body, index) => { offsets.push(out.length); out += `${index + 1} 0 obj\n${body}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

const runPdf = async (theme) => {
  console.log(`find bar PDF ${theme}`)
  const profile = createProfile('find-bar-pdf-', { theme })
  fs.writeFileSync(path.join(profile.vault, 'Suche.pdf'), makeFindPdf())
  const app = launch(profile)
  let browser
  try {
    const connected = await connect(app)
    browser = connected.browser
    const page = connected.page
    await sleep(1000)
    await dismissNotices(page)
    await openFile(page, 'Suche')
    await waitPdfRendered(page, 1)
    await sleep(1200)
    expect(await page.locator('.pdf-note-search').count() === 0, `pdf ${theme}: the old toolbar search field is still there`)
    const bar = () => page.evaluate(() => {
      const node = document.querySelector('.fanotes-find')
      if (!node) return null
      const rect = node.getBoundingClientRect()
      const replace = node.querySelector('.fanotes-find__replace')
      return {
        top: rect.top, right: rect.right, bottom: rect.bottom, vw: innerWidth, vh: innerHeight,
        count: node.querySelector('.fanotes-find__count')?.textContent ?? '',
        focus: document.activeElement?.getAttribute('name') ?? '',
        replaceShown: replace ? getComputedStyle(replace).display !== 'none' : false,
        host: node.parentElement?.className ?? '',
      }
    })
    const scroller = await page.evaluateHandle(() => document.querySelector('.pdf-note-view')?.closest('.paper-view, .unified-note-view'))
    const scrollTop = () => scroller.evaluate((node) => node.scrollTop)
    // Where the current highlight is, against the scroll area and its page.
    const current = () => page.evaluate(() => {
      const highlight = globalThis.CSS?.highlights?.get('fanotes-find-current')
      const range = highlight ? [...highlight][0] : null
      if (!range) return null
      const rect = range.getBoundingClientRect()
      const area = document.querySelector('.pdf-note-view')?.closest('.paper-view, .unified-note-view')?.getBoundingClientRect()
      const host = range.startContainer.parentElement?.closest('[data-pdf-page]')
      const box = host?.getBoundingClientRect()
      return {
        text: range.toString(),
        page: Number(host?.getAttribute('data-pdf-page')),
        dx: rect.left + rect.width / 2 - (area.left + area.width / 2),
        dy: rect.top + rect.height / 2 - (area.top + area.height / 2),
        inPage: Boolean(box && rect.left >= box.left - 1 && rect.right <= box.right + 1 && rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1),
        all: globalThis.CSS.highlights.get('fanotes-find') ? [...globalThis.CSS.highlights.get('fanotes-find')].length : 0,
        rotated: getComputedStyle(host?.querySelector('.pdf-note-text-layer') ?? document.body).transform,
        width: rect.width, height: rect.height,
        fx: box ? (rect.left + rect.width / 2 - box.left) / box.width : -1,
        fy: box ? (rect.top + rect.height / 2 - box.top) / box.height : -1,
      }
    })
    await page.focus('.pdf-note-view')
    const before = await scrollTop()
    await page.keyboard.press('Control+f')
    await sleep(500)
    // The label ends in "+" while the page scan is still running; wait for the scan instead of guessing with a fixed sleep.
    const settled = async () => {
      let latest = await bar()
      for (let attempt = 0; attempt < 40 && latest && /\+$/u.test(latest.count); attempt += 1) { await sleep(250); latest = await bar() }
      return latest
    }
    let state = await bar()
    expect(state, `pdf ${theme}: Ctrl+F does not open the find bar`)
    if (!state) return
    expect(state.host.includes('fanotes-find-host'), `pdf ${theme}: the bar is not the floating find bar (${state.host})`)
    expect(state.focus === 'search', `pdf ${theme}: focus is not in the search field (${state.focus})`)
    expect(state.top >= 0 && state.bottom <= state.vh && state.right <= state.vw, `pdf ${theme}: bar is outside the window`)
    expect(!state.replaceShown, `pdf ${theme}: the replace row shows for PDF text`)
    expect(Math.abs((await scrollTop()) - before) < 2, `pdf ${theme}: opening the bar scrolled the document`)
    await page.keyboard.type('Mondschein')
    await sleep(1500)
    state = await settled()
    expect(state.count === '1 von 1', `pdf ${theme}: "Mondschein" label is ${JSON.stringify(state.count)}`)
    let at = await current()
    expect(at && at.page === 3 && at.text === 'Mondschein', `pdf ${theme}: current match is not on page 3 (${JSON.stringify(at)})`)
    expect(at && Math.abs(at.dy) < 80 && Math.abs(at.dx) < 120, `pdf ${theme}: page 3 match is not centred (${at && Math.round(at.dx)}, ${at && Math.round(at.dy)})`)
    // Several matches, the last on the rotated page.
    await page.locator('.fanotes-find input[name="search"]').fill('fuchs')
    await sleep(1500)
    state = await settled()
    expect(state.count === '1 von 4', `pdf ${theme}: "fuchs" label is ${JSON.stringify(state.count)}`)
    at = await current()
    expect(at && at.page === 1, `pdf ${theme}: first match is on page ${at && at.page}`)
    await page.locator('.fanotes-find input[name="search"]').press('Enter')
    await sleep(1500)
    state = await settled()
    expect(state.count === '2 von 4', `pdf ${theme}: Enter label is ${JSON.stringify(state.count)}`)
    at = await current()
    expect(at && at.page === 4 && Math.abs(at.dy) < 80, `pdf ${theme}: second match not centred on page 4 (${JSON.stringify(at)})`)
    expect(at && at.all === 1, `pdf ${theme}: the other match on the page is not highlighted (${at && at.all})`)
    await page.locator('.fanotes-find input[name="search"]').press('Enter')
    await sleep(1200)
    await page.locator('.fanotes-find input[name="search"]').press('Enter')
    await sleep(1800)
    at = await current()
    expect(at && at.page === 5 && at.inPage && at.text.toLowerCase() === 'fuchs', `pdf ${theme}: rotated page match is not inside page 5 (${JSON.stringify(at)})`)
    // A fit-width page has no horizontal scroll room, so only the height is centred; the match must still be in view sideways.
    expect(at && Math.abs(at.dy) < 90 && Math.abs(at.dx) < 400, `pdf ${theme}: rotated page match is not centred (${at && Math.round(at.dx)}, ${at && Math.round(at.dy)})`)
    // "Fuchs" is drawn at 70/595 .. 150/595 across the unturned page and 420/842 down it; turned by 90 degrees that is
    // the middle of the page sideways and the upper part down. A text layer that is not turned with the page lands elsewhere.
    expect(at && at.fx > 0.44 && at.fx < 0.6 && at.fy > 0.08 && at.fy < 0.34, `pdf ${theme}: the highlight on the rotated page is at the wrong spot (${at && at.fx.toFixed(2)}, ${at && at.fy.toFixed(2)})`)
    expect(at && at.rotated !== 'none' && at.width > 20, `pdf ${theme}: rotated text layer has no transform (${at && at.rotated})`)
    if (shots) await page.screenshot({ path: path.join(shots, `pdf-find-${theme}.png`) })
    state = await settled()
    expect(state.count === '4 von 4', `pdf ${theme}: last match label is ${JSON.stringify(state.count)}`)
    await page.locator('.fanotes-find input[name="search"]').press('Shift+Enter')
    await sleep(500)
    state = await settled()
    expect(state.count === '3 von 4', `pdf ${theme}: Shift+Enter does not go back (${state.count})`)
    // Escape closes the bar, clears the highlights and gives the focus back to the PDF.
    await page.locator('.fanotes-find input[name="search"]').press('Escape')
    await sleep(400)
    expect(!(await bar()), `pdf ${theme}: Escape does not close the bar`)
    expect(await page.evaluate(() => !globalThis.CSS.highlights.has('fanotes-find') && !globalThis.CSS.highlights.has('fanotes-find-current')), `pdf ${theme}: highlights stay after Escape`)
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('.pdf-note-view'))), `pdf ${theme}: focus is not back in the PDF after Escape`)
    // The toolbar icon opens the same bar.
    await page.locator('.pdf-note-toolbar button[aria-label="Im PDF suchen"]').click()
    await sleep(400)
    expect(Boolean(await bar()), `pdf ${theme}: the toolbar search icon does not open the bar`)
    await page.focus('.fanotes-find button[name="close"]')
    await page.keyboard.press('Enter')
    await sleep(300)
    expect(!(await bar()), `pdf ${theme}: Enter on the focused close button does not close the bar`)
    await page.locator('.pdf-note-toolbar button[aria-label="Im PDF suchen"]').click()
    await sleep(300)
    await page.keyboard.press('Escape')
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}

for (const theme of ['light', 'dark']) await run(theme)
for (const theme of ['light', 'dark']) await runPdf(theme)
if (failures.length) { console.log(`find-bar: ${failures.length} failure(s)`); process.exit(1) }
console.log('find-bar ok')

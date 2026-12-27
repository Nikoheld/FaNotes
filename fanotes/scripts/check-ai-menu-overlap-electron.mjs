// Real Electron check: the AI pill / AI menu must never stack on top of another floating menu near the caret
// (spelling menu, table toolbar, touch selection bar, math and link popovers). Fake LM Studio, synthetic note only.
// Click, double-click and right-click a word in the editor, on a misspelled word, in a table cell, on a link and on math;
// every visible menu/popover is recorded with its rect, no two may overlap, and Escape / an outside click closes them all.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Screenshots go to FANOTES_AI_SHOTS.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`AI menu overlap: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('AI menu overlap: skipped (no playwright-core; set PLAYWRIGHT_CORE)'); process.exit(77) }

const shots = process.env.FANOTES_AI_SHOTS || fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'ai-menu-overlap-shots-'))
fs.mkdirSync(shots, { recursive: true })
const { ok, failed, count } = createReporter()

const server = http.createServer((request, response) => {
  request.resume()
  request.on('end', () => {
    if (request.url?.startsWith('/api/v0/models') || request.url?.startsWith('/v1/models')) {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ data: [{ id: 'fake-model', object: 'model', type: 'llm', state: 'loaded', max_context_length: 32768 }] }))
      return
    }
    response.writeHead(404); response.end('{}')
  })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const baseUrl = `http://127.0.0.1:${server.address().port}`

const NOTE = [
  '# Menues', '',
  'Die Zele ist klein und der Hund laeuft schnell.', '',
  '| Spalte | Zwei |', '| --- | --- |', '| eins | zwei |', '| drei | vier |', '',
  'Ein [Hyperlink](https://example.com/x) und [[Bio]] stehen hier.', '',
  'Die Formel $x^2+1$ steht im Text.', '',
  'Letzter Absatz mit Worten.', '',
].join('\n')
const profile = createProfile('ai-menu-overlap-', { spellcheck: true, aiProvider: 'lmstudio', lmStudioBaseUrl: baseUrl, lmStudioModel: 'fake-model' })
fs.writeFileSync(path.join(profile.vault, 'Menues.md'), NOTE)
fs.writeFileSync(path.join(profile.vault, 'Bio.md'), '# Bio\n\nText.\n')

const MISSPELLED = 'laeuft'
const MENUS = '.ai-actions-pill, .ai-actions-menu, .cm-spelling-menu, .cm-table-toolbar, .cm-touch-menu, .math-popover, .cm-tooltip:not(.cm-spelling-menu), .link-popover, .wiki-popover, [class*="popover"], [role="menu"]'
/** Every visible floating menu/popover (outermost only) with its rect. */
const recordMenus = (page) => page.evaluate((selector) => {
  const seen = []
  for (const element of document.querySelectorAll(selector)) {
    if (!(element instanceof HTMLElement)) continue
    if (seen.some((other) => other.contains(element))) continue
    const rect = element.getBoundingClientRect()
    let hidden = false
    for (let node = element; node && !hidden; node = node.parentElement) {
      const style = getComputedStyle(node)
      hidden = style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0
    }
    if (rect.width < 4 || rect.height < 4 || hidden) continue
    seen.push(element)
  }
  return seen.map((element) => {
    const rect = element.getBoundingClientRect()
    return { name: `${element.tagName.toLowerCase()}.${String(element.className).split(/\s+/u).filter(Boolean).slice(0, 2).join('.')}`, left: Math.round(rect.left), top: Math.round(rect.top), right: Math.round(rect.right), bottom: Math.round(rect.bottom) }
  })
}, MENUS)
const overlaps = (a, b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1
const collisions = (menus) => {
  const pairs = []
  for (let i = 0; i < menus.length; i += 1) for (let j = i + 1; j < menus.length; j += 1) if (overlaps(menus[i], menus[j])) pairs.push(`${menus[i].name} x ${menus[j].name}`)
  return pairs
}

/** Viewport point in the middle of `word` inside the first element matching `scope` that contains it. */
const wordPoint = (page, scope, word) => page.evaluate(({ scope: scopeSelector, word: needle }) => {
  for (const root of document.querySelectorAll(scopeSelector)) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const at = node.textContent.indexOf(needle)
      if (at < 0) continue
      const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + needle.length)
      const rect = range.getBoundingClientRect()
      if (rect.width > 0) return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2) }
    }
  }
  return null
}, { scope, word })

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  await page.locator('.file-tree__row', { hasText: 'Menues' }).first().click()
  await page.waitForSelector('.cm-content', { timeout: 30_000 })
  await sleep(1500)
  // The dictionaries load a few seconds after the note opens (slow on CI); the spelling scenarios need the red mark on the word.
  // "Zele" was the misspelling here until the dictionaries started accepting it: the wait below then always ran its full
  // 90 s and the spelling scenarios were skipped. "laeuft" (ae for ä) is marked.
  const misspelledMarked = () => page.evaluate((word) => [...document.querySelectorAll('.cm-spelling-error')].some((mark) => mark.textContent === word), MISSPELLED)
  let spellingReady = false
  try { await until(misspelledMarked, 'the misspelled word is marked', 90_000, 500); spellingReady = true } catch { /* reported below */ }
  if (!spellingReady) console.log(`SKIP spelling scenarios: the dictionaries did not mark "${MISSPELLED}" within 90 s (the other scenarios still run)`)
  const viewport = await page.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }))

  const closeAll = async () => {
    await page.keyboard.press('Escape'); await sleep(120)
    await page.keyboard.press('Escape'); await sleep(120)
    const blank = await wordPoint(page, '.cm-content', 'Letzter')
    if (blank) { await page.mouse.click(blank.x + 160, blank.y); await sleep(250) }
    await page.keyboard.press('Escape'); await sleep(250)
  }

  const scenarios = [
    ['single click on a word', '.cm-content', 'schnell', 'click'],
    ['double click on a word', '.cm-content', 'schnell', 'dblclick'],
    ['right click on a word', '.cm-content', 'schnell', 'right'],
    ['single click on a misspelled word', '.cm-content', MISSPELLED, 'click'],
    ['double click on a misspelled word', '.cm-content', MISSPELLED, 'dblclick'],
    ['right click on a misspelled word', '.cm-content', MISSPELLED, 'right'],
    ['double click in a table cell', '.cm-table', 'eins', 'dblclick'],
    ['right click in a table cell', '.cm-table', 'drei', 'right'],
    ['double click on a link', '.cm-content', 'Hyperlink', 'dblclick'],
    ['right click on a link', '.cm-content', 'Hyperlink', 'right'],
    ['double click on a wiki link', '.cm-content', 'Bio', 'dblclick'],
    ['double click next to math', '.cm-content', 'Formel', 'dblclick'],
    ['right click next to math', '.cm-content', 'Formel', 'right'],
    ['double click on math', '.cm-content', 'steht', 'dblclick'],
  ]
  const report = []
  for (const [name, scope, word, gesture] of scenarios) {
    if (!spellingReady && word === MISSPELLED) { console.log(`SKIP ${name}: no spelling marks`); continue }
    await closeAll()
    if (word === MISSPELLED) await until(misspelledMarked, `${MISSPELLED} is marked`, 30_000, 300)
    const point = await wordPoint(page, scope, word)
    if (!point) { ok(`${name}: word found`, false, word); continue }
    await page.mouse.move(point.x, point.y)
    if (gesture === 'click') await page.mouse.click(point.x, point.y)
    else if (gesture === 'dblclick') await page.mouse.dblclick(point.x, point.y)
    else await page.mouse.click(point.x, point.y, { button: 'right' })
    await sleep(900)
    const menus = await recordMenus(page)
    const hits = collisions(menus)
    const inside = menus.every((menu) => menu.left >= 0 && menu.top >= 0 && menu.right <= viewport.width && menu.bottom <= viewport.height)
    report.push({ name, menus })
    console.log(`  [${name}] ${menus.map((menu) => `${menu.name}(${menu.left},${menu.top},${menu.right},${menu.bottom})`).join(' ') || '(none)'}`)
    await page.screenshot({ path: path.join(shots, `${name.replace(/\W+/gu, '-')}.png`) })
    ok(`${name}: menus do not overlap`, hits.length === 0, hits.join('; '))
    ok(`${name}: menus stay inside the window`, inside, JSON.stringify(menus))
    const floating = menus.filter((menu) => !/table-toolbar/u.test(menu.name))
    ok(`${name}: at most one menu near the word`, floating.length <= 1, floating.map((menu) => menu.name).join(', '))
    await page.keyboard.press('Escape'); await sleep(300)
    const afterEscape = (await recordMenus(page)).filter((menu) => /ai-actions|spelling|touch|pdf-picture/u.test(menu.name))
    const selection = await page.evaluate(() => window.getSelection()?.toString() ?? '')
    if (!selection) ok(`${name}: Escape closes everything`, afterEscape.length === 0, JSON.stringify(afterEscape))
    await closeAll()
    const left = (await recordMenus(page)).filter((menu) => /ai-actions|spelling|touch/u.test(menu.name))
    ok(`${name}: an outside click closes everything`, left.length === 0, JSON.stringify(left))
  }
  // Merged entries: the spelling menu and the page menu hand over to the AI list instead of stacking it.
  const handOver = async (name, scope, word, hostSelector) => {
    if (!spellingReady && word === MISSPELLED) { console.log(`SKIP ${name}: no spelling marks`); return }
    await closeAll()
    if (word === MISSPELLED) await until(misspelledMarked, `${MISSPELLED} is marked`, 30_000, 300)
    const point = await wordPoint(page, scope, word)
    await page.mouse.click(point.x, point.y, { button: 'right' })
    await page.waitForSelector(hostSelector, { timeout: 20_000 })
    await sleep(500)
    const entry = page.locator(`${hostSelector} button`, { hasText: 'AI-Aktionen' })
    ok(`${name}: the menu offers an AI entry`, (await entry.count()) === 1)
    if (!(await entry.count())) return
    await entry.click()
    await page.waitForSelector('.ai-actions-menu', { timeout: 5_000 }).catch(() => {})
    await sleep(400)
    const menus = (await recordMenus(page)).filter((menu) => !/table-toolbar/u.test(menu.name))
    await page.screenshot({ path: path.join(shots, `${name.replace(/\W+/gu, '-')}.png`) })
    ok(`${name}: only the AI list is open afterwards`, menus.length === 1 && /ai-actions/u.test(menus[0].name), JSON.stringify(menus))
    await page.keyboard.press('Escape'); await sleep(300)
    ok(`${name}: Escape closes the AI list`, (await page.locator('.ai-actions-menu').count()) === 0)
  }
  await handOver('right click on a misspelled word, AI entry', '.cm-content', MISSPELLED, '.cm-spelling-menu')
  await handOver('right click on a word, AI entry', '.cm-content', 'schnell', '.pdf-picture-menu')
  fs.writeFileSync(path.join(shots, 'report.json'), JSON.stringify(report, null, 1))
} finally {
  await stop(app, browser)
  server.close()
}
console.log(`${count() - failed()}/${count()} checks passed (screenshots: ${shots})`)
process.exit(failed() === 0 ? 0 : 1)

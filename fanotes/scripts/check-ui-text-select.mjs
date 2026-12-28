// Check: moving the pressed pointer over the interface (sidebar, bars, menus,
// dialogs) never highlights its text, while notes, fields and copyable text
// stay selectable.
// Part 1 (static): the rules in styles.css.
// Part 2 (real app in Chromium with real mouse drags, skipped with
// FANOTES_SKIP_BROWSER=1 or when no browser exists).
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createServer as createNetServer } from 'node:net'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const css = readFileSync(join(root, 'src/styles.css'), 'utf8')

// ---- Part 1: static ---------------------------------------------------------
assert.match(css, /\nbody \{ -webkit-user-select: none; user-select: none; \}/u, 'the interface is not selectable by default')
const optIn = /\n:where\(\n([\s\S]*?)\n\) \{ -webkit-user-select: text; user-select: text; \}/u.exec(css)?.[1]
assert.ok(optIn, 'content opts back in at zero specificity')
for (const selector of ['input', 'textarea', '[contenteditable]', '.cm-content', '.markdown-preview', '.pdf-note-text-layer', '.selectable-text', '[role="alert"]', 'pre', 'code']) {
  assert.ok(optIn.includes(selector), `${selector} stays selectable`)
}

// ---- Part 2: browser --------------------------------------------------------
const chromium = process.env.FANOTES_CHROMIUM ?? '/usr/bin/chromium'
const playwrightEntry = process.env.PLAYWRIGHT_CORE ?? '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core/index.mjs'
if (process.env.FANOTES_SKIP_BROWSER === '1' || !existsSync(chromium) || !existsSync(playwrightEntry)) {
  console.log('static ui-text-select checks passed; browser part skipped (no chromium / playwright-core)')
  process.exit(77)
}
const { chromium: browserType } = await import(pathToFileURL(playwrightEntry).href)

const freePort = await new Promise((resolve) => {
  const probe = createNetServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)) })
})
const server = await createServer({
  root,
  appType: 'spa',
  logLevel: 'error',
  server: { host: '127.0.0.1', port: freePort, strictPort: false, fs: { strict: false } },
})
await server.listen()

const browser = await browserType.launch({ executablePath: chromium, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] })
let failed = null
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
  const page = await context.newPage()
  page.setDefaultTimeout(20_000)
  const settle = (ms = 350) => page.waitForTimeout(ms)
  const selected = () => page.evaluate(() => String(getSelection()).trim())
  const clear = () => page.evaluate(() => getSelection().removeAllRanges())
  const box = async (selector) => {
    const found = await page.locator(selector).first().boundingBox()
    assert.ok(found, `${selector} is visible`)
    return found
  }
  const drag = async (from, to) => {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(to.x, to.y, { steps: 12 })
    await page.mouse.up()
    await settle(120)
  }
  // Drags corner to corner across a surface, in both directions.
  const sweep = async (selector, label) => {
    const area = await box(selector)
    // Inset past rounded corners, which would hit whatever lies behind.
    const inset = Math.min(12, area.width / 4, area.height / 4)
    const a = { x: area.x + inset, y: area.y + inset }
    const b = { x: area.x + area.width - inset, y: area.y + area.height - inset }
    for (const [from, to] of [[a, b], [b, a]]) {
      await clear()
      await drag(from, to)
      assert.equal(await selected(), '', `a drag across ${label} selects nothing`)
    }
  }
  // Every visible text in a surface that is neither a field nor copyable content must be unselectable.
  const selectableChrome = (selector) => page.evaluate((target) => {
    const content = 'input, textarea, [contenteditable]:not([contenteditable="false"]), .cm-scroller, .markdown-preview, pre, code, .selectable-text, [role="alert"]'
    const found = []
    const walker = document.createTreeWalker(document.querySelector(target), NodeFilter.SHOW_TEXT)
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const owner = node.parentElement
      if (!node.textContent.trim() || !owner || owner.closest(content) || !owner.getClientRects().length) continue
      if (getComputedStyle(owner).userSelect !== 'none') found.push(`${owner.className}: ${node.textContent.trim().slice(0, 40)}`)
    }
    return found
  }, selector)

  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/`, { waitUntil: 'domcontentloaded' })
  await page.locator('.first-run-continue, .file-tree__entry-button').first().waitFor({ timeout: 120_000 })
  if (await page.locator('.first-run-continue').count()) {
    assert.deepEqual(await selectableChrome('body'), [], 'first run text')
    await page.locator('.first-run-continue').click()
  }
  await page.locator('.file-tree__entry-button').first().waitFor({ timeout: 60_000 })
  await page.locator('.file-tree__entry-button:has-text("Welcome")').first().click()
  await page.locator('.cm-line').first().waitFor()
  await settle(900)

  assert.deepEqual(await selectableChrome('body'), [], 'main window text')
  await sweep('.ribbon', 'the ribbon')
  await sweep('.tabs-bar', 'the tab bar')
  const tree = await box('.file-tree__entry-button >> nth=0')
  await clear()
  await drag({ x: tree.x + 4, y: tree.y + 4 }, { x: tree.x + 160, y: tree.y + 260 })
  assert.equal(await selected(), '', 'a drag over the note list selects nothing')

  // Context menu.
  await page.locator('.file-tree__entry-button:has-text("Welcome")').first().click({ button: 'right' })
  await page.locator('.file-tree__context-menu').waitFor()
  assert.deepEqual(await selectableChrome('.file-tree__context-menu'), [], 'context menu text')
  await sweep('.file-tree__context-menu', 'a context menu')
  await page.keyboard.press('Escape')
  await settle()

  // Note content: a drag selects words.
  const line = await page.evaluate(() => {
    const found = [...document.querySelectorAll('.cm-line')].find((entry) => entry.getBoundingClientRect().top > 160 && entry.innerText.length > 40)
    const rect = found.getBoundingClientRect()
    return { x: rect.left + 20, y: rect.top + 10 }
  })
  await clear()
  await drag(line, { x: line.x + 220, y: line.y })
  assert.ok((await selected()).length > 5, 'note text stays selectable')

  // Settings dialog.
  await page.locator('button[aria-label="Open Settings"]').first().click()
  await page.locator('.settings-modal').waitFor()
  await settle(800)
  assert.deepEqual(await selectableChrome('.settings-modal'), [], 'settings text')
  await sweep('.settings-modal', 'the settings')
  const field = page.locator('.settings-modal input[type="search"], .settings-modal input[type="text"], .settings-modal input:not([type])').first()
  await field.fill('selectable field text')
  await clear()
  const fieldBox = await field.boundingBox()
  await drag({ x: fieldBox.x + 4, y: fieldBox.y + fieldBox.height / 2 }, { x: fieldBox.x + fieldBox.width - 4, y: fieldBox.y + fieldBox.height / 2 })
  assert.ok(await field.evaluate((node) => node.selectionEnd > node.selectionStart), 'text in a field stays selectable')

  // The opt-in and opt-out rules, resolved by the browser inside the real stylesheet.
  const resolved = await page.evaluate(() => {
    const host = document.createElement('div')
    host.innerHTML = `
      <span id="t-plain">label</span>
      <div role="alert"><span id="t-alert">error</span></div>
      <span class="selectable-text" id="t-copy">name</span>
      <pre><span id="t-pre">code</span></pre>
      <div class="markdown-preview"><p id="t-md">text</p><div role="toolbar"><span id="t-tool">tool</span></div></div>
      <div class="pdf-note-text-layer"><span id="t-pdf">glyph</span></div>
      <button type="button"><span id="t-button">go</span></button>`
    document.body.append(host)
    const result = Object.fromEntries([...host.querySelectorAll('[id]')].map((node) => {
      const range = document.createRange()
      range.selectNodeContents(node)
      return [node.id.slice(2), getComputedStyle(node).userSelect]
    }))
    host.remove()
    return result
  })
  for (const name of ['plain', 'tool', 'button']) assert.equal(resolved[name], 'none', `${name} is interface`)
  for (const name of ['alert', 'copy', 'pre', 'md', 'pdf']) assert.notEqual(resolved[name], 'none', `${name} is content`)

  console.log('ui-text-select ok')
} catch (error) {
  failed = error
} finally {
  await browser.close()
  await server.close()
}
if (failed) throw failed
process.exit(0)

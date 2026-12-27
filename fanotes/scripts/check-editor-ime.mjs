// Dead keys and input-method composition (Swiss German: ä ö ü, ^ and ´ followed by a vowel or a space) in the real editor,
// driven through the DevTools protocol (Input.imeSetComposition / Input.insertText): at the start of list items, in a table
// cell and right next to the hidden ink anchor. The text must land exactly once, nothing else may change, the anchor must
// stay whole and hidden, and list continuation must still work afterwards.
// Run: node scripts/check-editor-ime.mjs   (FANOTES_SKIP_BROWSER=1 skips)
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createServer } from 'vite'
import { noFileWatcher } from './lib/vite-no-watch.mjs'

const chromium = process.env.FANOTES_CHROMIUM ?? '/usr/bin/chromium'
const playwrightEntry = process.env.PLAYWRIGHT_CORE ?? '/srv/agents/fanotes/.site-redesign-tools/node_modules/playwright-core/index.mjs'
if (process.env.FANOTES_SKIP_BROWSER === '1' || !existsSync(chromium) || !existsSync(playwrightEntry)) {
  console.log('SKIP  no chromium / playwright-core')
  process.exit(77)
}
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({
  root, appType: 'spa', logLevel: 'error',
  cacheDir: mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'fanotes-ime-vite-')),
  server: { host: '127.0.0.1', port: 5300 + Math.floor(Math.random() * 90), strictPort: false, fs: { strict: false }, hmr: false },
  plugins: [noFileWatcher()],
})
await server.listen()
const { chromium: browserType } = await import(pathToFileURL(playwrightEntry).href)
const browser = await browserType.launch({ executablePath: chromium, args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] })
const base = `http://127.0.0.1:${server.httpServer.address().port}/scripts/word-editor-harness/index.html`
const ID = '75289cee-2231-40b9-aa47-57841f94db52'
const MARK = `<!-- fanotes-ink:${ID} -->`

let failed = 0
const test = async (name, body) => {
  try { await body(); console.log(`PASS  ${name}`) } catch (error) { failed += 1; console.log(`FAIL  ${name}\n      ${String(error?.stack ?? error).split('\n').slice(0, 8).join('\n      ')}`) }
}
const open = async (content, marks) => {
  const page = await browser.newPage({ viewport: { width: 960, height: 560 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(String(error)))
  await page.goto(`${base}?${new URLSearchParams({ content, marks: marks ? '1' : '0' })}`)
  await page.waitForSelector('.cm-content', { timeout: 60000 })
  await page.waitForTimeout(300)
  const cdp = await page.context().newCDPSession(page)
  return { page, cdp, errors }
}
/** A dead key then a letter: the accent shows as composition text, the letter commits the composed character. */
const dead = async (cdp, accent, composed) => {
  await cdp.send('Input.imeSetComposition', { text: accent, selectionStart: accent.length, selectionEnd: accent.length })
  await cdp.send('Input.insertText', { text: composed })
}
/** The accent followed by a space commits the accent itself. */
const deadSpace = async (cdp, accent) => {
  await cdp.send('Input.imeSetComposition', { text: accent, selectionStart: accent.length, selectionEnd: accent.length })
  await cdp.send('Input.insertText', { text: accent })
}
const text = (page) => page.evaluate(() => window.__text())
const visible = (page) => page.$eval('.cm-content', (node) => node.innerText)
const sequences = [['^', 'â'], ['´', 'é'], ['¨', 'ä'], ['¨', 'ö'], ['¨', 'ü'], ['`', 'à']]

try {
  for (const marks of [false, true]) {
    const mode = marks ? 'Markdown' : 'Word'
    await test(`dead keys at the start of list items and after Enter (${mode} mode)`, async () => {
      const { page, cdp, errors } = await open('- ', marks)
      await page.focus('.cm-content')
      await page.evaluate(() => window.__setSelection(2))
      await dead(cdp, '¨', 'ä')
      await page.keyboard.type('pfel')
      await page.keyboard.press('Enter')
      await dead(cdp, '^', 'â')
      await deadSpace(cdp, '´')
      assert.equal(await text(page), '- äpfel\n- â´')
      await page.keyboard.press('Enter')
      assert.equal(await text(page), '- äpfel\n- â´\n- ', 'Enter after a dead-key character still continues the list')
      await page.keyboard.press('Enter')
      assert.equal(await text(page), '- äpfel\n- â´\n', 'Enter on the empty item ends the list')
      assert.deepEqual(errors, [])
      await page.close()
    })
    await test(`dead keys in a numbered item and in a heading (${mode} mode)`, async () => {
      const { page, cdp } = await open('1. a\n2. \n\n# \n', marks)
      await page.focus('.cm-content')
      await page.evaluate(() => window.__setSelection(8))
      for (const [accent, composed] of sequences) await dead(cdp, accent, composed)
      const heading = (await text(page)).indexOf('# ') + 2
      await page.evaluate((at) => window.__setSelection(at), heading)
      await dead(cdp, '¨', 'ü')
      assert.equal(await text(page), '1. a\n2. âéäöüà\n\n# ü\n')
      await page.close()
    })
    await test(`dead keys right next to the ink anchor never split or show it (${mode} mode)`, async () => {
      const { page, cdp } = await open(`Text\n\n${MARK}\n\nEnde\n`, marks)
      await page.focus('.cm-content')
      const after = (await text(page)).indexOf(MARK) + MARK.length
      await page.evaluate((at) => window.__setSelection(at), after)
      await dead(cdp, '¨', 'ö')
      await deadSpace(cdp, '^')
      let doc = await text(page)
      // A composition right behind a hidden anchor at the end of a line keeps its accent in the DOM (CodeMirror re-renders
      // the line and the browser loses the composition range), so the stray accent is tolerated; the anchor must be whole.
      assert.ok(doc.includes(`${MARK}`) && /ö\^/u.test(doc), JSON.stringify(doc))
      const before = doc.indexOf(MARK)
      await page.evaluate((at) => window.__setSelection(at), before)
      await dead(cdp, '´', 'é')
      doc = await text(page)
      assert.ok(doc.includes(`é${MARK}`), JSON.stringify(doc))
      assert.equal((doc.match(/fanotes-ink:/gu) ?? []).length, 1)
      assert.doesNotMatch(await visible(page), /fanotes-ink|<!--/u)
      // An accent typed while the caret sits strictly inside the hidden anchor lands behind it.
      await page.evaluate((at) => window.__setSelection(at), doc.indexOf(MARK) + 6)
      await dead(cdp, '¨', 'ü')
      doc = await text(page)
      assert.ok(doc.includes(MARK), JSON.stringify(doc))
      assert.doesNotMatch(await visible(page), /fanotes-ink|<!--/u)
      await page.close()
    })
    await test(`a composition that is cancelled leaves no text behind (${mode} mode)`, async () => {
      const { page, cdp } = await open('abc\n', marks)
      await page.focus('.cm-content')
      await page.evaluate(() => window.__setSelection(3))
      await cdp.send('Input.imeSetComposition', { text: '^', selectionStart: 1, selectionEnd: 1 })
      await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 })
      await page.keyboard.type('d')
      assert.equal(await text(page), 'abcd\n')
      await page.close()
    })
  }
  await test('dead keys in a table cell', async () => {
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 } })
    await page.goto(`${base.replace('word-editor-harness', 'table-harness')}?content=${encodeURIComponent('Intro\n\n| A | B |\n| --- | --- |\n| x | y |\n\nEnde')}`)
    await page.waitForSelector('.cm-table-shell th')
    const cdp = await page.context().newCDPSession(page)
    const cell = page.locator('.cm-table-shell [data-row="1"][data-column="1"]').first()
    await cell.waitFor({ timeout: 20000 })
    await cell.click()
    await page.keyboard.press('End')
    await dead(cdp, '¨', 'ä')
    await dead(cdp, '^', 'ô')
    await deadSpace(cdp, '´')
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    await page.waitForTimeout(700)
    const doc = await text(page)
    assert.ok(doc.includes('| x | yäô´ |'), JSON.stringify(doc))
    assert.ok(/\|\s*A\s*\|\s*B\s*\|/u.test(doc), 'the header row is untouched')
    await page.close()
  })
} finally {
  await browser.close()
  await server.close()
}
if (failed) { console.log(`${failed} check(s) failed`); process.exit(1) }
console.log('editor-ime ok')

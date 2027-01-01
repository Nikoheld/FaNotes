// The web app in two browser tabs, and beside the sync: a save of a note's text that was made from an older version replaced the
// text another tab, or the computer through the sync, had written since. Such a save is refused now, both texts are put
// together, or the person is asked when the same words changed. Drives the built web app in chromium. Made-up notes only.
// Needs `vite build` (dist/), chromium and playwright-core.
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { noteTextFingerprint } from '../electron/noteTextMark.mjs'
import { createReporter, root, sleep, until } from './lib/desktop-flow.mjs'

const dist = path.join(root, 'dist')
// The workflow has all of it: there a missing part is a failure.
const skip = (why) => { console.log(`web-two-tabs: skipped (${why})`); process.exit(77) }
if (!fs.existsSync(path.join(dist, 'index.html'))) skip('no dist/ (run vite build)')
const executablePath = [process.env.FANOTES_CHROMIUM, process.env.CHROMIUM_PATH, '/usr/bin/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium-browser'].find((file) => file && fs.existsSync(file))
if (!executablePath) skip('no chromium')
const playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core').catch(() => null)
if (!playwright) skip('no playwright-core')
const chromium = playwright.chromium ?? playwright.default.chromium
const { ok, failed, count } = createReporter()

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.wasm': 'application/wasm', '.woff2': 'font/woff2' }
const server = http.createServer((request, response) => {
  const file = path.join(dist, path.normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname)).replace(/\/$/u, '/index.html'))
  if (!file.startsWith(dist) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { response.writeHead(404).end(); return }
  response.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' })
  fs.createReadStream(file).pipe(response)
})
await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve) })
const address = `http://127.0.0.1:${server.address().port}/`
const browser = await chromium.launch({ executablePath, args: ['--no-sandbox', '--disable-gpu'] })
setTimeout(() => { console.error('web-two-tabs: timed out'); process.exit(1) }, 170_000).unref()

const context = await browser.newContext({ locale: 'de-CH', serviceWorkers: 'block', viewport: { width: 1300, height: 850 } })
const open = async () => {
  const page = await context.newPage()
  page.on('pageerror', (error) => console.log('pageerror', String(error).slice(0, 200)))
  await page.goto(address)
  await page.waitForFunction(() => Boolean(window.fanotes))
  return page
}
/** What the browser holds, read past every tab. */
const stored = (page) => page.evaluate(async () => {
  const names = (await indexedDB.databases()).map(({ name }) => name)
  const out = {}
  for (const name of names) {
    const db = await new Promise((resolve, reject) => { const r = indexedDB.open(name); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error) })
    if (db.objectStoreNames.contains('files')) for (const { path, content } of await new Promise((resolve) => { const r = db.transaction('files').objectStore('files').getAll(); r.onsuccess = () => resolve(r.result) })) out[path] = content
    db.close()
  }
  return out
})
const show = async (page, note) => {
  await page.bringToFront()
  await page.locator('.file-tree__row', { hasText: note }).first().dblclick()
  await page.locator('.cm-line', { hasText: 'Unterste Zeile.' }).first().waitFor({ timeout: 15_000 })
  await sleep(600)
}
const type = async (page, line, text) => {
  await page.bringToFront()
  await page.locator('.cm-line', { hasText: line }).first().click()
  await page.keyboard.press('End')
  await page.keyboard.type(text)
}
const NOTES = ['Zwei Tabs', 'Gleiche Stelle', 'Gewechselt', 'Rechner']
try {
  const setup = await open()
  await setup.evaluate(async (names) => {
    await window.fanotes.completeOnboarding([])
    await window.fanotes.saveSettings?.({ ...(await window.fanotes.bootstrap()).settings, autosaveDelay: 400, whatsNewSeenVersion: '9999.0.0', uiLanguage: 'de' })
    for (const name of names) { await window.fanotes.createNote('', name); await window.fanotes.writeFile(`${name}.md`, `# ${name}\n\nOberste Zeile.\n\nMittlere Zeile.\n\nUnterste Zeile.\n`) }
  }, NOTES)
  await setup.close()
  const [first, second] = [await open(), await open()]
  const text = async (note) => (await stored(first))[`${note}.md`]
  const saved = (note, words) => until(async () => (await text(note)).includes(words), `"${words}" is saved`, 10_000)
  const step = async (title, body) => { try { await body(title) } catch (error) { ok(title, false, String(error).slice(0, 300)) } }

  await step('handwriting inside an older .md that the sync takes away is a version, also after a reload and a rename', async (title) => {
    const page = await open()
    const versions = (path) => page.evaluate(async (name) => Promise.all((await window.fanotes.listNoteHistory(name)).map(async ({ id }) => (await window.fanotes.readNoteHistory(name, id)).content)), path)
    const old = await page.evaluate(async () => {
      const json = JSON.stringify({ schema: 'fanotes-famd-v1', updatedAt: '2026-03-02T08:00:00.000Z', ink: { strokes: [{ points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }] }] }, worksheets: [] })
      const text = `# Alt\n\n<!-- fanotes-famd:v1 chars=${json.length} -->\n${json}\n`
      const arrives = (content) => window.fanotes.sync.write('Alt.md', new TextEncoder().encode(content), Date.now())
      await arrives(text); await arrives('# Alt\n\nNur Text.\n')
      return text
    })
    const here = await versions('Alt.md')
    await page.reload(); await page.waitForFunction(() => Boolean(window.fanotes))
    const reloaded = await versions('Alt.md')
    await page.evaluate(() => window.fanotes.renameEntry('Alt.md', 'Neuer Name.md'))
    await page.reload(); await page.waitForFunction(() => Boolean(window.fanotes))
    const renamed = [await versions('Neuer Name.md'), await versions('Alt.md')]
    ok(title, here.includes(old) && reloaded.includes(old) && renamed[0].includes(old) && !renamed[1].length, JSON.stringify([here.length, reloaded.length, renamed.map((list) => list.length)]))
    await page.close()
  })

  await step('two tabs, different lines', async (title) => {
    await show(first, 'Zwei Tabs'); await show(second, 'Zwei Tabs')
    await type(first, 'Oberste Zeile.', ' Erster Tab.'); await saved('Zwei Tabs', 'Erster Tab.')
    await type(second, 'Unterste Zeile.', ' Zweiter Tab.'); await saved('Zwei Tabs', 'Zweiter Tab.')
    await sleep(800)
    ok(`${title}: both texts are saved`, (await text('Zwei Tabs')).includes('Erster Tab.') && (await text('Zwei Tabs')).includes('Zweiter Tab.'), await text('Zwei Tabs'))
    ok(`${title}: the second tab shows both`, (await second.locator('.cm-content').innerText()).includes('Erster Tab.'))
  })
  await step('two tabs, the same words', async (title) => {
    await show(first, 'Gleiche Stelle'); await show(second, 'Gleiche Stelle')
    const replace = async (page, words) => { await page.bringToFront(); await page.locator('.cm-line', { hasText: 'Mittlere Zeile.' }).first().click(); await page.keyboard.press('Home'); await page.keyboard.press('Shift+End'); await page.keyboard.type(words) }
    await replace(first, 'Fassung vom ersten.'); await saved('Gleiche Stelle', 'Fassung vom ersten.')
    await replace(second, 'Ganz anders hier.')
    await sleep(2500)
    ok(`${title}: the saved text is not replaced`, (await text('Gleiche Stelle')).includes('Fassung vom ersten.'), await text('Gleiche Stelle'))
    ok(`${title}: the second tab keeps its text and asks`, (await second.locator('.cm-content').innerText()).includes('Ganz anders hier.') && await second.locator('button', { hasText: 'Meine' }).count() > 0)
    await second.locator('button', { hasText: 'Meine' }).first().click()
    await saved('Gleiche Stelle', 'Ganz anders hier.')
    ok(`${title}: "keep mine" leaves the other version as a copy`, Object.entries(await stored(first)).some(([name, content]) => /Konflikt/u.test(name) && content.includes('Fassung vom ersten.')), Object.keys(await stored(first)).join(' | '))
  })
  await step('typed, then at once to the other tab', async (title) => {
    await show(first, 'Gewechselt'); await show(second, 'Gewechselt')
    await type(first, 'Oberste Zeile.', ' Erster Tab.'); await saved('Gewechselt', 'Erster Tab.')
    await type(second, 'Unterste Zeile.', ' Zweiter Tab.')
    // What a browser does when another tab comes to the front (a headless one hides none).
    await second.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')) })
    await saved('Gewechselt', 'Zweiter Tab.')
    await sleep(500)
    ok(`${title}: both texts are saved`, (await text('Gewechselt')).includes('Erster Tab.'), await text('Gewechselt'))
    await second.evaluate(() => { delete document.visibilityState; delete document.hidden; document.dispatchEvent(new Event('visibilitychange')) })
  })
  const fromComputer = (page, note, from, to) => page.evaluate(async ([name, before, after]) => {
    const content = await window.fanotes.readFile(`${name}.md`)
    await window.fanotes.sync.write(`${name}.md`, new TextEncoder().encode(content.replace(before, after)), Date.now())
  }, [note, from, to])
  await step('the sync writes right before the tab saves', async (title) => {
    await show(first, 'Rechner')
    await type(first, 'Unterste Zeile.', ' Hier.')
    await fromComputer(first, 'Rechner', 'Oberste Zeile.', 'Oberste Zeile. Vom Rechner.')
    await saved('Rechner', 'Hier.')
    await sleep(800)
    ok(`${title}: both texts are saved`, (await text('Rechner')).includes('Vom Rechner.') && (await text('Rechner')).includes('Hier.'), await text('Rechner'))
  })
  await step('the sync writes between the reading and the saving of a tab', async (title) => {
    // Forced through the app's own interface: the save names the version from before the sync wrote.
    const known = await first.evaluate(() => window.fanotes.readFile('Rechner.md'))
    await fromComputer(first, 'Rechner', 'Mittlere Zeile.', 'Mittlere Zeile. Dazwischen.')
    const answer = await first.evaluate(([content, mark]) => window.fanotes.writeFile('Rechner.md', content.replace('# Rechner', '# Rechner neu'), { expect: [mark] }).then(() => 'written', (error) => `${error.code ?? ''} ${error.message}`), [known, noteTextFingerprint(known)])
    ok(`${title}: the save is refused`, answer.includes('NOTE_STALE'), answer)
    ok(`${title}: the text of the computer stays`, (await text('Rechner')).includes('Dazwischen.'), await text('Rechner'))
    const now = await first.evaluate(() => window.fanotes.readFile('Rechner.md'))
    ok(`${title}: the next reading brings it`, now.includes('Dazwischen.'), now)
  })
} catch (error) {
  ok('the check ran through', false, error.stack)
} finally {
  await browser.close()
  server.close()
}
console.log(failed() ? `web-two-tabs: ${failed()} of ${count()} failed` : `web-two-tabs ok (${count()})`)
process.exit(failed() ? 1 : 0)

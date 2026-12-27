// The optional AI reading of one handwriting line: nothing is picked or sent by itself, the user sees the picture and the
// provider first, exactly that picture goes out, and the answer is a suggestion that changes the text only when accepted.
// Real browser, synthetic handwriting, no network: the provider call only records its request.
// Env: FANOTES_PLAYWRIGHT, FANOTES_CHROMIUM, FANOTES_CHECK_PORT, FANOTES_SHOTS (folder for pictures).
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { BENCH_WRITERS, Page } from './lib/recognition-bench-pages.mjs'

if (process.env.FANOTES_SKIP_BROWSER === '1') { console.log('skipped (FANOTES_SKIP_BROWSER=1)'); process.exit(77) }
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const chromiumPath = process.env.FANOTES_CHROMIUM ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const { chromium } = createRequire(import.meta.url)(process.env.FANOTES_PLAYWRIGHT ?? 'playwright-core')
const glyphs = JSON.parse(readFileSync(path.join(root, 'scripts/fixtures/recognition-bench-ink.json'), 'utf8')).writers[BENCH_WRITERS.tune[0]]
const sheet = new Page(5)
;['Der Vogel singt', 'Morgen regnet es', 'Am Abend wird es warm'].forEach((text, row) => sheet.write(glyphs, text, { x: 90, y: 160 + row * 70 }))
const written = sheet.done('ai', 'ai', 'de')
const READ = ['Der Vogel singt', 'Margen regnet os', 'Am Abend wird es worm']
const data = {
  width: written.width,
  height: written.height,
  // White ink, as on a dark page: the picture must still be readable.
  strokes: written.strokes.map((stroke) => ({ ...stroke, color: '#ffffff', baseWidth: 3, pressureEnabled: false, points: stroke.points.map((point) => ({ tiltX: 0, tiltY: 0, pointerType: 'pen', ...point })) })),
  lines: READ.map((text, row) => ({ text, confidence: [95, 10, 20][row], strokeIndexes: written.strokeLines.flatMap((line, index) => (line === row ? [index] : [])) })),
}
const all = (...lines) => lines.join('\n')

const server = await createServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: Number(process.env.FANOTES_CHECK_PORT ?? 5371), strictPort: false } })
await server.listen()
const browser = await chromium.launch({ ...(chromiumPath ? { executablePath: chromiumPath } : {}), args: ['--no-sandbox', '--disable-gpu'] })
try {
  const errors = []
  const newPage = async (options) => {
    const page = await (await browser.newContext({ locale: 'de-CH', ...options })).newPage()
    page.setDefaultTimeout(60_000)
    page.on('pageerror', (error) => errors.push(error.message))
    await page.addInitScript((value) => { window.__page = value }, data)
    return page
  }
  const page = await newPage({ viewport: { width: 460, height: 760 } })
  const shot = async (name, from = page) => { if (process.env.FANOTES_SHOTS) await from.screenshot({ path: path.join(process.env.FANOTES_SHOTS, `${name}.png`) }) }
  const open = async (query, from = page) => {
    await from.goto(`http://127.0.0.1:${server.httpServer.address().port}/scripts/conversion-ai-harness/index.html?${query}`)
    await from.locator('textarea').waitFor()
  }
  const box = page.getByTestId('conversion-ai')
  const sent = () => page.evaluate(() => window.__sent)
  const text = () => page.locator('textarea').inputValue()
  const type = (value) => page.locator('textarea').fill(value)
  const button = (name) => box.getByRole('button', { name, exact: true })
  const suggestion = page.getByTestId('conversion-ai-suggestion')
  const pick = async (line) => { await page.getByTestId('conversion-ai-open').click(); await box.locator('li button').nth(line).click(); await box.locator('.ai-picture img').waitFor() }
  const send = async (value) => {
    const before = (await sent()).length
    await page.evaluate((next) => { window.__answer = next }, value)
    await page.getByTestId('conversion-ai-send').click()
    await page.waitForFunction((count) => window.__sent.length > count, before)
  }
  const hold = () => page.evaluate(() => { window.__hold = new Promise((resolve) => { window.__release = resolve }) })
  const release = async () => { await page.evaluate(() => window.__release()); await page.waitForTimeout(300) }

  // ---- offered only in the desktop app and only with a connected provider
  await open('connected=1')
  await page.getByTestId('conversion-ai-open').waitFor()
  await open('connected=0')
  assert.equal(await box.count(), 0, 'without a provider nothing is offered')
  await open('platform=web')
  assert.equal(await box.count(), 0, 'not in the web app')

  // ---- the user picks the line and sees what goes where before anything is sent
  for (const theme of ['light', 'dark']) {
    await open(`theme=${theme}`)
    await page.getByTestId('conversion-ai-open').waitFor()
    assert.equal(await box.locator('.ai-picture, li').count(), 0, 'only a button at first')
    await shot(`ai-closed-${theme}`)
    await page.getByTestId('conversion-ai-open').click()
    assert.deepEqual(await box.locator('li button > span').allInnerTexts(), READ, 'every line, in the order of the page')
    assert.deepEqual(await box.locator('li').evaluateAll((items) => items.map((item) => Boolean(item.querySelector('small')))), [false, true, true])
    assert.equal(await box.locator('.ai-picture').count() + await page.getByTestId('conversion-ai-send').count(), 0, 'no line is picked for the user')
    await shot(`ai-lines-${theme}`)
    await box.locator('li button').nth(1).click()
    await box.locator('.ai-picture img').waitFor()
    assert.match(await box.innerText(), /Nur dieses Bild geht an OpenAI, sobald du auf Senden drückst\. Der Rest der Notiz bleibt hier\./u)
    await shot(`ai-line-${theme}`)
    await page.waitForTimeout(200)
    assert.equal((await sent()).length, 0, 'nothing is sent before the button is pressed')
    assert.equal(await page.evaluate(() => window.__told), 0)
  }

  // ---- the picture: dark ink on white, and only that line
  const shown = await box.locator('.ai-picture img').getAttribute('src')
  const ink = await page.evaluate(async (src) => {
    const image = new Image(); image.src = src; await image.decode()
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height
    const context = canvas.getContext('2d'); context.drawImage(image, 0, 0)
    const { data: pixels } = context.getImageData(0, 0, canvas.width, canvas.height)
    let dark = 0; let edge = 0
    for (let at = 0; at < pixels.length; at += 4) if (pixels[at] < 128) { dark += 1; const x = (at / 4) % canvas.width; const y = Math.floor(at / 4 / canvas.width); if (x < 3 || y < 3 || x > canvas.width - 4 || y > canvas.height - 4) edge += 1 }
    return { dark, edge, corner: pixels[0], width: canvas.width, height: canvas.height }
  }, shown)
  assert.ok(ink.dark > 500 && ink.corner === 255 && ink.edge === 0, `the line as dark ink on white with room around it: ${JSON.stringify(ink)}`)
  assert.ok(ink.width > ink.height * 3, 'one line, not the page')
  // The other lines written right across this one give the same picture: no stroke of another line is in it.
  const crowded = await newPage({ viewport: { width: 460, height: 760 } })
  await crowded.addInitScript(() => {
    const { __page: value } = window
    value.strokes = value.strokes.map((stroke, index) => {
      const down = [70, 0, -70][value.lines.findIndex((line) => line.strokeIndexes.includes(index))] / value.height
      return { ...stroke, points: stroke.points.map((point) => ({ ...point, y: point.y + down })) }
    })
  })
  await open('theme=dark', crowded)
  await crowded.getByTestId('conversion-ai-open').click()
  await crowded.getByTestId('conversion-ai').locator('li button').nth(1).click()
  assert.equal(await crowded.locator('.ai-picture img').getAttribute('src'), shown, 'no ink of the lines around it')
  await crowded.close()

  // ---- a suggestion: nothing changes before it is accepted, and it can be taken back
  await send('„Morgen regnet es“')
  await suggestion.waitFor()
  assert.equal(await suggestion.innerText(), 'Morgen regnet es')
  assert.equal(await page.getByTestId('conversion-ai-accept-full').count(), 0, 'one button when no word was held back')
  assert.equal(await text(), all(...READ), 'the text is untouched until the suggestion is accepted')
  await shot('ai-suggestion-dark')
  const [request] = await sent()
  assert.deepEqual([(await sent()).length, await page.evaluate(() => window.__told)], [1, 1])
  assert.deepEqual(request.messages[1].images, [shown], 'exactly the picture that was shown')
  assert.ok(!/Vogel|Margen|Abend/u.test(JSON.stringify(request.messages.map(({ content }) => content))), 'no text of the note goes along')
  assert.equal(request.fallbacks, undefined, 'no other provider is tried, although one is set up')
  assert.equal(request.connection.provider, 'openai')
  await page.getByTestId('conversion-ai-accept').click()
  assert.equal(await text(), all(READ[0], 'Morgen regnet es', READ[2]), 'only that line changed')
  await button('Zurücknehmen').click()
  assert.equal(await text(), all(...READ), 'taken back')
  await pick(1); await send('Morgen regnet es'); await suggestion.waitFor(); await button('Verwerfen').click()
  assert.equal(await text(), all(...READ), 'discarded')

  // ---- markup in an answer is shown as text
  await open('theme=light'); await pick(1)
  await send('<img src=x onerror="window.__hacked=1"> [Morgen](https://evil.example) regnet es')
  await suggestion.waitFor()
  assert.equal(await suggestion.innerText(), 'Morgen regnet es')
  assert.equal(await page.evaluate(() => window.__hacked), undefined)

  // ---- corrected and taught words, and what is typed while the answer is under way
  await open('theme=light'); await pick(1); await hold(); await send('Morgen regnet es')
  await type(all('Titel', ...READ)); await release()
  await page.getByTestId('conversion-ai-accept').click()
  assert.equal(await text(), all('Titel', READ[0], 'Morgen regnet es', READ[2]), 'the title typed meanwhile stays')
  await type(all(READ[0], 'Montag regnet os', READ[2])); await pick(1); await send('Morgen regnet es'); await suggestion.waitFor()
  await box.getByText('Du hast diese Stelle selbst geändert.').waitFor()
  assert.equal(await page.getByTestId('conversion-ai-accept').count(), 0, 'a corrected word cannot be replaced')
  await shot('ai-corrected-light')
  await open('theme=light&taught=margen'); await pick(1); await send('Morgen regnet es'); await suggestion.waitFor()
  assert.equal(await suggestion.innerText(), 'Margen regnet es', 'a learned word stays')
  await box.getByText('Schon gelernt, bleibt:').waitFor()
  await open('theme=light&taught=margen&language=en'); await pick(1); await send('Morgen regnet es'); await suggestion.waitFor()
  assert.equal(await suggestion.innerText(), 'Margen regnet es', 'also when the line was read as the other language')
  await open('theme=light&taught=margen'); await pick(1); await send('Morgen regnet es'); await suggestion.waitFor()
  // The word list also holds misreadings that were inserted once: the answer in full is shown and can be taken too.
  const full = page.getByTestId('conversion-ai-accept-full')
  assert.equal(await page.getByTestId('conversion-ai-full').innerText(), 'Morgen regnet es')
  await shot('ai-learned-light')
  await page.getByTestId('conversion-ai-accept').click()
  assert.equal(await text(), all(READ[0], 'Margen regnet es', READ[2]), 'the usual button keeps the learned word')
  await button('Zurücknehmen').click()
  await pick(1); await send('Morgen regnet es'); await full.click()
  assert.equal(await text(), all(READ[0], 'Morgen regnet es', READ[2]), 'the second button takes the answer in full')
  await button('Zurücknehmen').click()
  assert.equal(await text(), all(...READ))
  await pick(1); await send('Morgen regnet os'); await full.waitFor()
  assert.equal(await page.getByTestId('conversion-ai-accept').count(), 0, 'only the learned word differs: only the full answer changes something')
  await full.click()
  assert.equal(await text(), all(READ[0], 'Morgen regnet os', READ[2]))
  await type(all(READ[0], 'Montag regnet os', READ[2])); await pick(1); await send('Morgen regnet os'); await suggestion.waitFor()
  assert.equal(await full.count(), 0, 'a word corrected on the card is not replaced by the full answer either')

  // ---- cancel, another reading, a closed card and an error leave everything as it was
  await open('theme=light'); await pick(1); await hold(); await send('Morgen regnet es')
  await shot('ai-busy-light')
  await button('Abbrechen').click(); await release()
  assert.equal(await suggestion.count(), 0, 'a cancelled answer is not shown')
  assert.equal(await page.evaluate(() => window.__cancelled), 1, 'and the request is ended')
  assert.equal(await page.getByTestId('conversion-ai-send').isEnabled(), true)
  for (const [name, change] of [['another reading', () => window.__again()], ['a closed card', () => window.__show(false)]]) {
    const before = await page.evaluate(() => window.__cancelled)
    await hold(); await send('Morgen regnet es'); await page.evaluate(change); await release()
    assert.equal(await page.evaluate(() => window.__cancelled), before + 1, `${name} ends the request`)
    await page.evaluate(() => window.__show(true))
    assert.equal(await box.locator('.ai-picture').count() + await suggestion.count(), 0, `${name}: nothing of the old request is left`)
    await pick(1)
  }
  // Cancelled while the login is still being renewed: the picture never goes out.
  await page.evaluate(() => window.__provider('grok')); await pick(1); await hold()
  const count = (await sent()).length
  await page.getByTestId('conversion-ai-send').click(); await button('Abbrechen').click(); await release()
  assert.equal((await sent()).length, count, 'nothing is sent after Cancel')
  await page.evaluate(() => { window.__hold = undefined; window.__provider('openai') }); await pick(1)
  // Another provider is chosen while the answer is under way: the card must not say that the new one got the picture.
  const ended = await page.evaluate(() => window.__cancelled)
  await hold(); await send('Morgen regnet es'); await page.evaluate(() => window.__provider('anthropic')); await release()
  assert.equal(await page.evaluate(() => window.__cancelled), ended + 1, 'another provider ends the request')
  assert.equal(await suggestion.count(), 0, 'the answer of one provider is not shown as that of another')
  await page.evaluate(() => window.__provider('openai')); await pick(1)
  await send('error')
  await box.getByText('Das gewählte Modell kann keine Bilder lesen.').waitFor()
  assert.equal(await box.locator('.ai-picture img').count(), 1, 'the picture stays for another try')
  await shot('ai-error-light')
  await send(' '); await box.getByText('Auch die AI konnte diese Zeile nicht lesen.').waitFor()
  await page.evaluate(() => { window.__truncated = true })
  await send('Morgen reg'); await box.getByText('Auch die AI konnte diese Zeile nicht lesen.').waitFor()
  await page.waitForTimeout(100)
  assert.equal(await suggestion.count(), 0, 'an answer that was cut off is not a suggestion')
  await page.evaluate(() => { window.__truncated = false })
  assert.equal(await text(), all(...READ))

  // ---- keyboard only
  await open('theme=light'); await page.evaluate(() => { window.__answer = 'Morgen regnet es' })
  await page.locator('textarea').focus(); await page.keyboard.press('Tab')
  for (const key of ['Enter', 'Tab', 'Enter', 'Escape', 'Tab', 'Enter', 'Enter']) { await page.keyboard.press(key); await page.waitForTimeout(80) }
  await suggestion.waitFor(); await page.waitForTimeout(80)
  await page.keyboard.press('Enter')
  assert.equal(await text(), all(READ[0], 'Morgen regnet es', READ[2]), 'open, pick, back, pick, send and accept with the keyboard')
  assert.equal((await sent()).length, 1)

  // ---- touch in a narrow window: big enough to hit, nothing cut off
  const phone = await newPage({ viewport: { width: 300, height: 640 }, hasTouch: true, isMobile: true })
  await open('theme=dark', phone)
  await phone.getByTestId('conversion-ai-open').tap()
  await phone.getByTestId('conversion-ai').locator('li button').nth(2).tap()
  await phone.getByTestId('conversion-ai-send').waitFor()
  const sizes = await phone.evaluate(() => {
    const host = document.querySelector('[data-testid="conversion-ai"]')
    return { wide: host.scrollWidth - host.clientWidth, right: Math.max(...[...host.querySelectorAll('*')].map((node) => node.getBoundingClientRect().right)), low: Math.min(...[...host.querySelectorAll('button')].map((node) => node.getBoundingClientRect().height)) }
  })
  await shot('ai-narrow-touch-dark', phone)
  assert.ok(sizes.wide <= 0 && sizes.right <= 300 && sizes.low >= 44, JSON.stringify(sizes))
  assert.deepEqual(errors, [])
  console.log('conversion AI line: picked and sent by the user, one picture, a suggestion that changes nothing until accepted')
} finally {
  await browser.close()
  await server.close()
}
process.exit(0)

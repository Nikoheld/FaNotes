// Teaching by lines in GlyphenWerk, in a real browser with the real model: write a line with the pointer, learn it, take it
// back. What was taught before must stay exactly as it was. Ink: glyphs of the openly licensed UJI set (recognition bench).
// Usage: node scripts/check-handwriting-teach-browser.mjs
// Env: FANOTES_PLAYWRIGHT, FANOTES_CHROMIUM, FANOTES_CHECK_PORT, FANOTES_SHOTS (folder for pictures).
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { startInkModel } from './lib/ink-recognition-runtime.mjs'
import { BENCH_WRITERS, Page } from './lib/recognition-bench-pages.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const chromiumPath = process.env.FANOTES_CHROMIUM ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const { chromium } = createRequire(import.meta.url)(process.env.FANOTES_PLAYWRIGHT ?? 'playwright-core')
const ink = JSON.parse(readFileSync(path.join(root, 'scripts/fixtures/recognition-bench-ink.json'), 'utf8'))
const writer = ink.writers[BENCH_WRITERS.tune[0]]

/** One written line as strokes of 0..1 points, fitted into the 5:1 sheet. */
const handwriting = (text, seed) => {
  const page = new Page(seed)
  page.write(writer, text, { x: 0, y: 0, size: 20 })
  const points = page.strokes.flatMap((stroke) => stroke.points)
  const [left, top] = [Math.min(...points.map((point) => point.x)), Math.min(...points.map((point) => point.y))]
  const width = Math.max(...points.map((point) => point.x)) - left
  const height = Math.max(...points.map((point) => point.y)) - top
  const scale = Math.min(1_120 / width, 150 / height)
  return page.strokes.map((stroke) => stroke.points.map((point) => ({
    x: (40 + (point.x - left) * scale) / 1_200,
    y: (45 + (point.y - top) * scale) / 240,
  })))
}

const model = startInkModel(root)
const server = await createServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: Number(process.env.FANOTES_CHECK_PORT ?? 5361), strictPort: false } })
await server.listen()
const browser = await chromium.launch({ ...(chromiumPath ? { executablePath: chromiumPath } : {}), args: ['--no-sandbox', '--disable-gpu'] })
try {
  const page = await browser.newPage({ viewport: { width: 1180, height: 820 } })
  page.setDefaultTimeout(120_000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  let reading = Promise.resolve() // set to hold the model back, like a slow computer
  await page.exposeFunction('__infer', async (input, width, height) => {
    await reading
    const bytes = Buffer.from(input, 'base64')
    const result = await model.recognize({ input: new Float32Array(new Uint8Array(bytes).buffer), width, height, threads: 2 })
    const { buffer, byteOffset, byteLength } = result.probabilities
    return { logits: Buffer.from(buffer, byteOffset, byteLength).toString('base64'), dims: [...result.dims] }
  })
  const shot = async (name) => { if (process.env.FANOTES_SHOTS) await page.screenshot({ path: path.join(process.env.FANOTES_SHOTS, `${name}.png`) }) }
  const open = async (theme) => {
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/scripts/handwriting-teach-harness/index.html?theme=${theme}`)
    await page.locator('.hand-teach-state strong').first().waitFor()
  }
  const write = async (text, seed) => {
    const box = await page.locator('.hand-teach-sheet canvas').boundingBox()
    for (const stroke of handwriting(text, seed)) {
      const at = stroke.map((point) => [box.x + point.x * box.width, box.y + point.y * box.height])
      await page.mouse.move(...at[0])
      await page.mouse.down()
      for (const point of at.slice(1)) await page.mouse.move(...point)
      await page.mouse.up()
    }
  }
  /** The text of the step before may still be shown: only when the screen is done does it belong to this one. */
  const done = () => page.locator('.hand-teach-sheet[aria-busy="false"]').waitFor().then(() => page.locator('.hand-teach-languages button:enabled').first().waitFor())
  const teach = async () => {
    await page.getByRole('button', { name: 'Beibringen', exact: true }).click()
    await done()
    await page.waitForFunction(() => /Gemerkt|gemerkt|anderen Text|Es fehlt|is-error/u.test(document.querySelector('.hand-teach-outcome').innerHTML))
  }
  const undo = async () => {
    await page.getByRole('button', { name: 'Letzte Zeile zurücknehmen' }).click()
    await done()
    await page.getByText('Zurückgenommen:').waitFor()
  }
  /** Everything taught: the lines as stored, and the profile (the order of the words carries no meaning). */
  const state = () => page.evaluate(async () => {
    const { store } = window.__teach
    const profile = await store.getInkPersonalProfile()
    return { lines: await store.listInkLineSamples(), profile: { ...profile, vocabulary: { de: [...profile.vocabulary.de].sort(), en: [...profile.vocabulary.en].sort() } } }
  })
  const prompt = () => page.locator('.hand-teach-text').innerText()
  const taught = (texts, origin) => page.evaluate(async ({ lines, origin: from }) => {
    const { personal, recognition } = window.__teach
    for (const line of lines) {
      const strokes = line.strokes.map((points) => ({ baseWidth: 3, pressureEnabled: false, points: points.map((point, at) => ({ ...point, t: at * 8, pressure: 0.5 })) }))
      if (from === 'prompt') await personal.addInkPromptSamples([{ id: `seed-${line.text}`, text: line.text, language: 'de', strokes, sourceWidth: 1_200, sourceHeight: 240, referenceHeight: 0, createdAt: new Date().toISOString() }])
      else await personal.recordInkConversion(await recognition.recognizeInk(strokes, 'de', 1_200, 240), strokes, line.text, 'de', 1_200, 240)
    }
  }, { lines: texts.map((text, index) => ({ text, strokes: handwriting(text, 300 + index) })), origin })

  await open('light')
  // Taught before this screen existed: a converted line with its confirmed text, with a word that a prompt holds as well.
  await taught(['Unser Bayer heisst Wenzel'], 'conversion')
  const before = await state()
  assert.equal(before.lines.length, 1)
  assert.ok(before.profile.vocabulary.de.includes('bayer') && before.profile.vocabulary.de.includes('wenzel'))
  await open('light')
  await shot('teach-empty-light')

  // One line: write, press once.
  const first = await prompt()
  await write(first, 1)
  await shot('teach-written-light')
  // The app may close between two writes: every write of a taught line must already hold what taking it back needs.
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put
    window.__linePuts = []
    IDBObjectStore.prototype.put = function (value, ...rest) {
      if (this.name === 'lines') window.__linePuts.push(Boolean(value.taught))
      return put.call(this, value, ...rest)
    }
  })
  await teach()
  assert.deepEqual(await page.evaluate(() => window.__linePuts), [true], 'the line is stored whole, in one write')
  let now = await state()
  assert.equal(now.lines.length, 2, `the line is stored: ${await page.locator('.hand-teach-outcome').innerText()}`)
  assert.equal(now.lines.at(-1).text, first)
  assert.equal(now.lines.at(-1).origin, 'prompt')
  assert.ok(now.lines.at(-1).strokes.length > 10)
  assert.ok(now.profile.vocabulary.de.includes('vertilgt'))
  assert.notEqual(await prompt(), first, 'the next line is shown')
  await shot('teach-learned-light')

  // Taking it back leaves exactly what was there, also the word that both lines hold.
  await undo()
  assert.deepEqual(await state(), before, 'undo restores what was taught before')
  assert.equal(await prompt(), first, 'the line can be written again')

  // Another text than the shown one is not learned silently.
  await write('Morgen kein Turnen', 2)
  await teach()
  assert.match(await page.locator('.hand-teach-outcome').innerText(), /anderen Text/u)
  assert.deepEqual(await state(), before, 'nothing is learned from another text')
  await page.getByRole('button', { name: 'Neu schreiben' }).click()

  // A half line is not learned as the whole one; the screen says what is missing, and the ink stays to go on.
  await write(first.split(' ').slice(0, 3).join(' '), 1)
  await teach()
  assert.match(await page.locator('.hand-teach-outcome').innerText(), /Es fehlt:.*bequem/su)
  assert.deepEqual(await state(), before, 'nothing is learned from a half line')
  await shot('teach-part-light')
  await page.getByRole('button', { name: 'Weiterschreiben' }).click()
  assert.equal(await page.getByRole('button', { name: 'Schreibfläche leeren' }).isEnabled(), true, 'the ink is still there')
  await page.getByRole('button', { name: 'Schreibfläche leeren' }).click()

  // After a restart the newest line can still be taken back completely, one after the other.
  await write(first, 1)
  await teach()
  const one = await state()
  await write(await prompt(), 3)
  const outcome = () => page.locator('.hand-teach-outcome').innerText()
  assert.doesNotMatch(await outcome(), /gemerkt/iu, 'the message about the line before goes when the next one begins')
  let release
  reading = new Promise((resolve) => { release = resolve })
  await page.getByRole('button', { name: 'Beibringen', exact: true }).click()
  await page.waitForTimeout(500)
  assert.match(await outcome(), /Wird gelesen/u)
  assert.doesNotMatch(await outcome(), /gemerkt/iu, 'nothing is called kept before it is stored')
  assert.equal((await state()).lines.length, 2)
  release()
  await done()
  assert.match(await outcome(), /gemerkt/iu)
  assert.equal((await state()).lines.length, 3)
  await open('light')
  await undo()
  assert.deepEqual(await state(), one, 'the newest line is gone, with its words')
  await open('light')
  await undo()
  assert.deepEqual(await state(), before, 'and the one before it')
  assert.equal(await page.getByRole('button', { name: 'Letzte Zeile zurücknehmen' }).count(), 0, 'a converted line is not a taught line')

  // With twelve lines the benefit is measured on held-out lines; the writing does not wait for it.
  const prompts = await page.evaluate(async () => (await import('/src/lib/inkTeachPrompts.ts')).INK_TEACH_PROMPTS.de)
  await taught(prompts.slice(1, 11), 'prompt')
  await open('light')
  const eleven = await state()
  assert.equal(eleven.lines.length, 11)
  assert.equal(await prompt(), first, 'continues with the first line that is not taught')
  await write(first, 1)
  await teach()
  await page.waitForFunction(() => document.querySelector('[data-testid="hand-teach-errors"]').textContent.includes('%'), undefined, { timeout: 240_000 })
  now = await state()
  assert.equal(now.lines.length, 12)
  assert.equal(now.profile.fittedOn, 12)
  if (now.profile.style) assert.ok(now.profile.errorAfter < now.profile.errorBefore, 'a style is used only with a measured gain')
  else assert.equal(now.profile.errorAfter, now.profile.errorBefore, 'no gain: the default stays and nothing better is claimed')
  assert.equal((await page.getByTestId('hand-teach-errors').innerText()).includes('→'), Boolean(now.profile.style))
  await shot('teach-measured-light')
  console.log(`held-out lines: ${now.profile.errorBefore.toFixed(1)} % -> ${now.profile.errorAfter.toFixed(1)} % wrong letters`)
  await undo()
  assert.deepEqual(await state(), eleven, 'undo also takes back the fitted style')

  // Pausing keeps everything and stops using it.
  await page.getByRole('switch').click()
  await page.waitForFunction(() => document.querySelector('[role="switch"]').getAttribute('aria-checked') === 'false')
  now = await state()
  assert.equal(now.profile.enabled, false)
  assert.equal(now.lines.length, 11)
  await page.getByRole('switch').click()
  await page.waitForFunction(() => document.querySelector('[role="switch"]').getAttribute('aria-checked') === 'true')
  assert.deepEqual(await state(), eleven)

  // With many lines a fit uses the newest ones but counts all: the next line does not start another.
  const due = await page.evaluate(async () => {
    const { personal, store } = window.__teach
    const [line] = await store.listInkLineSamples()
    const add = (count, name) => store.putInkLineSamples(Array.from({ length: count }, (_, at) => ({ ...line, id: `many-${name}-${at}`, createdAt: `2020-01-01T00:00:${String(at).padStart(2, '0')}.000Z` })))
    await add(37, 'a')
    await personal.fitInkPersonalStyle()
    const { fittedOn } = await store.getInkPersonalProfile()
    const after = [await personal.inkStyleFitDue()]
    await add(1, 'b')
    after.push(await personal.inkStyleFitDue())
    await add(8, 'c')
    after.push(await personal.inkStyleFitDue())
    return { fittedOn, after }
  })
  assert.deepEqual(due, { fittedOn: 48, after: [false, false, true] })

  await open('dark')
  await write(await prompt(), 1)
  await shot('teach-written-dark')
  const ink2 = await page.locator('.hand-teach-sheet canvas').evaluate((canvas) => {
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
    let light = 0
    for (let at = 0; at < data.length; at += 4) if (data[at + 3] > 200 && data[at] > 150) light += 1
    return light
  })
  assert.ok(ink2 > 500, 'light ink on the dark sheet')
  assert.deepEqual(errors, [])
  console.log('handwriting-teach-browser ok')
} finally {
  await browser.close()
  await server.close()
  model.stop()
}

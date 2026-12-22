// The tablet app's recognition page (recognition.html, `src/recognitionHost`) in a real browser with the real model. What the
// app adds natively is replaced here: `FaNotesRecognitionHost` with a synchronous `infer`, as over the WebView's bridge.
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { startInkModel } from './ink-recognition-runtime.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

export const startTabletHost = async ({ port = 5371 } = {}) => {
  const chromiumPath = process.env.FANOTES_CHROMIUM ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
  const { chromium } = createRequire(import.meta.url)(process.env.FANOTES_PLAYWRIGHT ?? 'playwright-core')
  const model = startInkModel(root)
  const stats = { runs: 0, threads: [] }
  /** The app's private file with what was taught. */
  const file = { taught: '' }
  /** The start of the app, and the one in which the database first did not open (`TaughtDatabaseFailures`). */
  const app = { start: 1, failed: 0 }
  const infer = async (request) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    const { image, width, height, threads } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    stats.runs += 1
    stats.threads.push(threads)
    const result = await model.recognize({ input: new Float32Array(new Uint8Array(Buffer.from(image, 'base64')).buffer), width, height, threads })
    const { buffer, byteOffset, byteLength } = result.probabilities
    return { ok: true, value: { logits: Buffer.from(buffer, byteOffset, byteLength).toString('base64'), dims: [...result.dims] } }
  }
  const bridge = {
    name: 'tablet-bridge',
    configureServer: (server) => {
      server.middlewares.use('/__infer', (request, response) => {
        infer(request).catch((error) => ({ ok: false, error: String(error.message ?? error) })).then((body) => response.end(JSON.stringify(body)))
      })
    },
  }
  const server = await createServer({ root, logLevel: 'error', plugins: [bridge], server: { host: '127.0.0.1', port: Number(process.env.FANOTES_CHECK_PORT ?? port), strictPort: false } })
  await server.listen()
  const browser = await chromium.launch({ ...(chromiumPath ? { executablePath: chromiumPath } : {}), args: ['--no-sandbox', '--disable-gpu'] })
  const page = await browser.newPage()
  page.setDefaultTimeout(180_000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.exposeFunction('__saveTaught', (text) => { file.taught = text })
  await page.exposeFunction('__saveFailed', (start) => { app.failed = start })
  await page.addInitScript(() => {
    const payloads = new Map()
    const answers = new Map()
    let ready
    window.__ready = new Promise((resolve) => { ready = resolve })
    window.__delays = []
    const later = window.setTimeout.bind(window)
    window.setTimeout = (action, delay, ...rest) => { window.__delays.push(delay); return later(action, delay, ...rest) }
    window.__ask = async (method, payload) => {
      await window.__ready
      const id = answers.size + 1
      payloads.set(id, payload)
      const answer = new Promise((resolve) => { answers.set(id, resolve) })
      window.FaNotesRecognition.call(id, method)
      return JSON.parse(await answer)
    }
    window.FaNotesRecognitionHost = {
      ready: () => ready(),
      payload: (id) => payloads.get(id),
      result: (id, json) => answers.get(id)(json),
      infer: (image, width, height, threads) => {
        const request = new XMLHttpRequest()
        request.open('POST', '/__infer', false)
        request.send(JSON.stringify({ image, width, height, threads }))
        return request.responseText
      },
      taught: () => window.__taught,
      saveTaught: (text) => { window.__taught = text; void window.__saveTaught(text) },
      databaseFailed: () => {
        const earlier = window.__app.failed
        if (!earlier) { window.__app.failed = window.__app.start; void window.__saveFailed(window.__app.start) }
        return Boolean(earlier) && earlier !== window.__app.start
      },
      databaseOpened: () => { window.__app.failed = 0; void window.__saveFailed(0) },
    }
  })
  const url = `http://127.0.0.1:${server.httpServer.address().port}/recognition.html`
  /** A new page, as after the app start or the idle time of the WebView. */
  const open = async () => {
    await page.goto('about:blank')
    await page.goto(url)
    await page.evaluate(([taught, state]) => { window.__taught = taught; window.__app = state; return window.__ready }, [file.taught, app])
  }
  /** The app was closed and started again. */
  const restart = async () => {
    app.start += 1
    await open()
  }
  /** Storage was short: Android has cleared the database. */
  const clearDatabase = async () => {
    const session = await page.context().newCDPSession(page)
    await page.goto('about:blank')
    await session.send('Storage.clearDataForOrigin', { origin: new URL(url).origin, storageTypes: 'indexeddb' })
    await session.detach()
  }
  const ask = async (method, payload = {}) => {
    const answer = await page.evaluate(([name, body]) => window.__ask(name, body), [method, JSON.stringify(payload)])
    if (!answer.ok) throw new Error(answer.error)
    return answer.value
  }
  await open()
  return {
    ask, open, restart, clearDatabase, stats, file, errors, page,
    stop: async () => {
      await browser.close()
      await server.close()
      model.stop()
    },
  }
}

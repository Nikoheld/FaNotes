// Writing mode typing benchmark in the real desktop app (Electron under Xvfb).
//
// Generates a synthetic ~600-page German novel (chapters, scenes, headings, dialogue, some
// emphasis) as a `.story` folder in a temp vault, opens it from the file tree and measures:
//   - open time: click on the story → first page lines painted;
//   - input-to-paint per keystroke: keydown `timeStamp` → requestAnimationFrame → a message
//     posted from that frame (runs once the frame's style/layout/paint work is done), with real
//     `keyboard.type` / `press` through the DevTools protocol, at a typing cadence of ~11 keys/s;
//     Event Timing entries (`PerformanceObserver`, type `event`, ≥ 16 ms) as a cross-check;
//   - long tasks (`longtask` observer) per scenario;
//   - scroll smoothness: a synthesized mouse-wheel scroll gesture, frame intervals from rAF.
// Scenarios: typing at the start, middle and end; Enter (new paragraph); Backspace; typing while
// scrolled deep into the book; pasting a paragraph (a dispatched `paste` event). Afterwards the story is closed
// (saved) and the scene files are checked: every typed sentence and every paste is there, the
// deleted one is gone, and no paragraph of the generated novel was lost.
//
//   node scripts/check-writing-mode-perf-electron.mjs [options]
//     --runs N            fresh app + profile per run; the report gives the median of the runs (default 1)
//     --throttle X        Chromium CPU throttling of the renderer (1 = off; default 1)
//     --keys N            keystrokes per typing scenario (default 120)
//     --reduce-motion     with the app's "reduce motion" setting on (default: the app's default settings)
//     --css RULES         extra CSS added to the app before opening the story (for experiments)
//     --json FILE         write all numbers as JSON
//     --profile DIR       save a CPU profile (.cpuprofile) per scenario
//     --trace DIR         save a Chromium performance trace (.json, open in DevTools) per scenario
//     --baseline FILE     JSON with { throttle, scenarios: { name: { p95 } }, openMs, scrollP95 }:
//     --max-ratio R       fail when a median p95 (or open time) exceeds R × the baseline (default 2)
// Needs `vite build` (dist/), xvfb-run and playwright-core (PLAYWRIGHT_CORE=<path to index.mjs>).
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const electron = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')

const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback
}
const RUNS = Math.max(1, Number(option('runs', process.env.WRITING_PERF_RUNS || 1)))
const THROTTLE = Math.max(1, Number(option('throttle', process.env.WRITING_PERF_THROTTLE || 1)))
const KEYS = Math.max(20, Number(option('keys', process.env.WRITING_PERF_KEYS || 120)))
const REDUCE_MOTION = args.includes('--reduce-motion') || process.env.WRITING_PERF_REDUCE_MOTION === '1'
const EXTRA_CSS = option('css', process.env.WRITING_PERF_CSS || '')
const JSON_OUT = option('json', process.env.WRITING_PERF_JSON || '')
const PROFILE_DIR = option('profile', process.env.WRITING_PERF_PROFILE || '')
const TRACE_DIR = option('trace', process.env.WRITING_PERF_TRACE || '')
const BASELINE = option('baseline', process.env.WRITING_PERF_BASELINE || '')
const MAX_RATIO = Number(option('max-ratio', process.env.WRITING_PERF_MAX_RATIO || 2))
// Time between keystrokes, from one key to the next (a fast typist: ~11 keys per second).
const CADENCE_MS = 90

const skip = (why) => { console.log(`writing mode perf: skipped (${why})`); process.exit(0) }
if (!fs.existsSync(electron)) skip('no electron')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
const playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core')
const chromium = playwright.chromium ?? playwright.default.chromium
if (PROFILE_DIR) fs.mkdirSync(PROFILE_DIR, { recursive: true })
if (TRACE_DIR) fs.mkdirSync(TRACE_DIR, { recursive: true })

// ── The synthetic novel ─────────────────────────────────────────────────────
// Real German sentences, so the spelling and grammar checks underline about as much as in a real
// manuscript (not every word). Deterministic: the same book on every run and machine.
const SENTENCES = [
  'Der Regen hatte am frühen Morgen aufgehört, und über den Dächern lag ein heller Dunst.',
  'Sie stand lange am Fenster und sah den Leuten zu, die mit ihren Schirmen über den Platz eilten.',
  'Niemand im Haus wusste, wann der alte Herr zurückkommen würde.',
  'Auf dem Tisch lagen noch die Briefe, die er nie geöffnet hatte.',
  'Er nahm den Mantel vom Haken, zögerte einen Augenblick und ging dann doch hinaus.',
  'Die Strasse führte an der Mühle vorbei bis hinunter zum See.',
  'Im Garten blühten die letzten Rosen, obwohl es schon Oktober war.',
  'Sie erinnerte sich an den Sommer, in dem sie zum ersten Mal allein gereist war.',
  'Das Licht in der Küche flackerte, als ob jemand an der Leitung gerüttelt hätte.',
  'Er wartete, bis die Schritte auf der Treppe verklungen waren.',
  'Hinter dem Hügel begann der Wald, dunkel und still.',
  'Seine Hände zitterten, aber seine Stimme blieb ruhig.',
  'Die Kinder spielten im Hof, und ihr Lachen drang bis in die Stube.',
  'Am Abend kam der Wind auf und trieb die Blätter vor sich her.',
  'Sie hatte das Gefühl, dass sich etwas verändert hatte, ohne sagen zu können, was es war.',
  'Der Zug fuhr pünktlich ab, doch er sass nicht darin.',
  'In der Ferne hörte man die Glocken der Kirche.',
  'Es roch nach frischem Brot und nach Holz, das im Ofen brannte.',
  'Ihre Mutter hatte immer gesagt, dass man Geheimnisse nicht lange bewahren kann.',
  'Er legte das Buch beiseite und löschte das Licht.',
  'Die Nacht war kalt, und der Mond stand hoch über den Feldern.',
  'Niemand sprach ein Wort, bis der Wagen vor dem Tor hielt.',
  'Sie zählte die Tage bis zu seiner Rückkehr und hörte irgendwann damit auf.',
  'Auf der Brücke blieb er stehen und sah dem Wasser nach.',
  'Das Haus am Ende der Strasse stand seit Jahren leer.',
  'Sie fand den Schlüssel unter einem Stein neben der Tür.',
  'Er hatte sich vorgenommen, ihr alles zu erzählen, aber dann fehlte ihm der Mut.',
  'Der Arzt kam erst gegen Mittag und blieb nicht lange.',
  'Über dem Dorf zogen schwere Wolken auf.',
  'Sie lachte, doch in ihren Augen lag etwas Trauriges.',
]
const DIALOGUE = [
  '„Kommst du morgen wieder?“, fragte sie leise.',
  '„Ich weiss es nicht“, sagte er und wandte sich ab.',
  '„Hast du die Briefe gelesen?“',
  '„Wir hätten früher gehen sollen“, meinte der Vater.',
  '„Sei still und hör zu.“',
  '„Das ist nicht deine Schuld“, antwortete sie nach einer Weile.',
]
const EMPHASIS = ['niemals', 'genau dort', 'heute', 'alles', 'ein einziges Mal']

let random = () => 0
const pick = (list) => list[Math.floor(random() * list.length)]
const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
// Order keys `b` + two base-62 digits: up to 3844 paragraphs per scene, in order.
const orderKey = (index) => `b${DIGITS[Math.floor(index / 62)]}${DIGITS[index % 62]}`
const id = (prefix, n) => `${prefix}${String(n).padStart(8, '0')}`

const makeNovel = ({ chapters = 32, scenesPerChapter = 3, targetWords = 161_000 } = {}) => {
  // The same seed for every run, so every run types into the same book.
  let seed = 0x2f6b1a
  random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
  const wordsPerScene = targetWords / (chapters * scenesPerChapter)
  const binder = []
  const scenes = []
  let paragraphCount = 0
  let words = 0
  for (let chapter = 1; chapter <= chapters; chapter += 1) {
    const children = []
    for (let sceneIndex = 1; sceneIndex <= scenesPerChapter; sceneIndex += 1) {
      const sceneId = id('scene', chapter * 10 + sceneIndex)
      const paragraphs = []
      let sceneWords = 0
      const push = (style, runs) => {
        paragraphCount += 1
        paragraphs.push({ id: id('para', paragraphCount), key: orderKey(paragraphs.length), v: { bench0001: 1 }, style, runs })
        sceneWords += runs.map((run) => run.text).join('').split(/\s+/u).filter(Boolean).length
      }
      if (sceneIndex > 1 && random() < 0.5) push('heading', [{ text: `${pick(['Am Morgen', 'Später', 'In der Stadt', 'Am See', 'Die Nacht'])} ${sceneIndex}` }])
      let first = true
      while (sceneWords < wordsPerScene) {
        if (!first && random() < 0.18) { push('dialogue', [{ text: pick(DIALOGUE) }]); continue }
        const sentences = Array.from({ length: 3 + Math.floor(random() * 6) }, () => pick(SENTENCES))
        const text = sentences.join(' ')
        let runs = [{ text }]
        if (random() < 0.25) {
          // An emphasised phrase in the middle of the paragraph.
          const at = text.indexOf(' ', Math.floor(text.length / 2))
          const word = pick(EMPHASIS)
          runs = [{ text: text.slice(0, at + 1) }, { text: word, m: random() < 0.8 ? { i: true } : { b: true } }, { text: ` ${text.slice(at + 1)}` }]
        }
        push(first ? 'first' : 'body', runs)
        first = false
      }
      words += sceneWords
      scenes.push({ format: 'fanotes-story-scene-v1', id: sceneId, paragraphs })
      children.push({ id: sceneId, kind: 'scene', title: `Szene ${sceneIndex}`, status: 'draft' })
    }
    binder.push({ id: id('chapter', chapter), kind: 'chapter', title: `Kapitel ${chapter}`, children })
  }
  const now = new Date('2026-12-01T10:00:00Z').toISOString()
  const manifest = {
    format: 'fanotes-story-v1', id: 'story00000001', title: 'Roman', author: 'Benchmark', language: 'de',
    page: { size: 'A5' }, styles: {}, binder, goals: {}, dictionary: [], createdAt: now, updatedAt: now,
  }
  return { manifest, scenes, words, paragraphs: paragraphCount }
}

// Typed text: sentences that the generator never writes, so they can be counted in the saved files.
const TYPED = 'Am Abend schrieb sie noch einen langen Brief an ihre Schwester. '
const PASTED = 'Die Glocken schlugen zwölf, als sie endlich das Licht im Arbeitszimmer löschte und die Tür hinter sich schloss. Draussen fiel leise der erste Schnee, und auf dem Platz war kein Mensch mehr zu sehen. '
const ENTER_WORD = 'Ja. '
const typingText = (keys) => {
  let text = ''
  while (text.length < keys) text += TYPED
  return text.slice(0, Math.ceil(keys / TYPED.length) * TYPED.length)
}

// ── Statistics ──────────────────────────────────────────────────────────────
const quantile = (values, q) => {
  if (!values.length) return null
  const sorted = [...values].sort((a, b) => a - b)
  const position = (sorted.length - 1) * q
  const low = Math.floor(position)
  const high = Math.ceil(position)
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low)
}
const median = (values) => quantile(values.filter((value) => value !== null && Number.isFinite(value)), 0.5)
const round = (value, digits = 1) => (value === null || value === undefined ? null : Math.round(value * 10 ** digits) / 10 ** digits)
const summarize = (values) => ({ n: values.length, p50: round(quantile(values, 0.5)), p95: round(quantile(values, 0.95)), p99: round(quantile(values, 0.99)), max: round(values.length ? Math.max(...values) : null) })

// ── One run: a fresh profile, the app, every scenario ───────────────────────
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const runOnce = async (runIndex) => {
  const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-writing-perf-'))
  const home = path.join(temporary, 'home')
  const configHome = path.join(temporary, 'config')
  const runtime = path.join(temporary, 'runtime')
  const vault = path.join(home, 'Notizen')
  const userData = path.join(configHome, 'FaNotes')
  for (const directory of [home, configHome, runtime, vault, userData]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  // A note next to the story, as in a real vault (an empty vault makes the app create "Erste Notiz" while the test types).
  fs.writeFileSync(path.join(vault, 'Ideen.md'), '# Ideen\n\nFigurenliste und offene Fragen.\n')
  const novel = makeNovel()
  const storyDir = path.join(vault, 'Roman.story')
  fs.mkdirSync(path.join(storyDir, 'scenes'), { recursive: true })
  fs.writeFileSync(path.join(storyDir, 'story.json'), `${JSON.stringify(novel.manifest)}\n`)
  for (const scene of novel.scenes) fs.writeFileSync(path.join(storyDir, 'scenes', `${scene.id}.json`), `${JSON.stringify(scene)}\n`)
  fs.writeFileSync(path.join(userData, 'config.json'), `${JSON.stringify({
    version: 3,
    vaultPath: vault,
    settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', ...(REDUCE_MOTION ? { reduceMotion: true } : {}) },
    onboarding: { version: 1, completed: true },
  }, null, 2)}\n`, { mode: 0o600 })

  const port = 19_000 + Math.floor(Math.random() * 900)
  const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1440x900x24', electron, root, `--remote-debugging-port=${port}`, '--no-sandbox'], {
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  const load = { before: os.loadavg().map((value) => round(value, 2)) }
  const result = { run: runIndex + 1, throttle: THROTTLE, novel: { words: novel.words, paragraphs: novel.paragraphs, scenes: novel.scenes.length }, scenarios: {}, load }
  let browser
  try {
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline && !browser) {
      try { browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`) } catch { await sleep(250) }
      if (child.exitCode !== null) throw new Error(`Electron exited (${child.exitCode}): ${output.slice(-500)}`)
    }
    assert.ok(browser, 'Electron did not open a debugging port')
    let page = null
    for (let tries = 0; tries < 240 && !page; tries += 1) {
      page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => !/^devtools|ocr-host|recognition\.html|fanotes-note-export/u.test(candidate.url())) ?? null
      if (!page) await sleep(250)
    }
    assert.ok(page, 'no renderer page')
    await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 90_000 })
    const cdp = await page.context().newCDPSession(page)
    if (THROTTLE > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: THROTTLE })
    if (PROFILE_DIR) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 250 }) }

    // In-page probes: latency per key, Event Timing, long tasks, frames.
    await page.evaluate(() => {
      const bench = { label: '', samples: [], events: [], longTasks: [], waiters: [], frames: null }
      window.__wmBench = bench
      const settle = () => { const waiting = bench.waiters; bench.waiters = []; for (const resolve of waiting) resolve() }
      // A key starts at its keydown (`timeStamp`: when the input reached the renderer). The editor applies it in its
      // keydown handler (Enter, Backspace: the default is then prevented), in beforeinput (typed text) or in the paste
      // handler; React renders in that handler or in a microtask after it. A second
      // microtask marks the end of the key's JS work (`handled`) and asks for the next frame; a message posted from
      // that frame's rAF runs once its style, layout and paint are done.
      //   ms   = input → that frame is done (what the writer waits for, including the wait for vsync)
      //   work = (input → handled) + (frame start → frame done): the main-thread work only, without the idle wait.
      const arm = () => {
        const sample = bench.pending
        if (!sample || sample.armed) return
        sample.armed = true
        queueMicrotask(() => queueMicrotask(() => {
          sample.handled = performance.now()
          requestAnimationFrame(() => {
            const frameStart = performance.now()
            const channel = new MessageChannel()
            channel.port1.onmessage = () => {
              const end = performance.now()
              bench.samples.push({ label: sample.label, key: sample.key, ms: end - sample.at, work: (sample.handled - sample.at) + (end - frameStart), at: sample.at })
              if (bench.pending === sample) bench.pending = null
              settle()
            }
            channel.port2.postMessage(0)
          })
        }))
      }
      document.addEventListener('keydown', (event) => {
        if (!(event.target instanceof HTMLTextAreaElement) || !event.target.classList.contains('wm-input')) return
        if (['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return
        bench.pending = { label: bench.label, key: event.key, at: event.timeStamp, armed: false, handled: 0 }
      }, true)
      window.addEventListener('keydown', (event) => { if (event.defaultPrevented) arm() })
      window.addEventListener('beforeinput', arm)
      window.addEventListener('paste', arm)
      // Paste: the renderer may not write the system clipboard, so the benchmark dispatches the paste
      // event itself (a ClipboardEvent with a DataTransfer, handled exactly like Ctrl+V's).
      bench.paste = (text) => {
        const data = new DataTransfer()
        data.setData('text/plain', text)
        const event = new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })
        bench.pending = { label: bench.label, key: 'paste', at: event.timeStamp, armed: false, handled: 0 }
        document.querySelector('textarea.wm-input').dispatchEvent(event)
      }
      bench.wait = (count) => new Promise((resolve, reject) => {
        if (bench.samples.length > count) { resolve(); return }
        const timer = setTimeout(() => reject(new Error(`no paint after the key within 10 s (focus: ${document.activeElement?.tagName}.${document.activeElement?.className})`)), 10_000)
        const check = () => { if (bench.samples.length > count) { clearTimeout(timer); resolve() } else bench.waiters.push(check) }
        bench.waiters.push(check)
      })
      try {
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) bench.events.push({ label: bench.label, name: entry.name, start: entry.startTime, duration: entry.duration, interactionId: entry.interactionId ?? 0, processing: entry.processingEnd - entry.processingStart, delay: entry.processingStart - entry.startTime })
        }).observe({ type: 'event', durationThreshold: 16, buffered: false })
      } catch { /* Event Timing unsupported */ }
      try {
        new PerformanceObserver((list) => { for (const entry of list.getEntries()) bench.longTasks.push({ label: bench.label, start: entry.startTime, duration: entry.duration }) }).observe({ type: 'longtask', buffered: false })
      } catch { /* unsupported */ }
    })
    const setLabel = (label) => page.evaluate((value) => { window.__wmBench.label = value }, label)
    const sampleCount = () => page.evaluate(() => window.__wmBench.samples.length)

    if (EXTRA_CSS) await page.addStyleTag({ content: EXTRA_CSS })
    // ── Open ──
    const row = page.locator('.file-tree__row', { hasText: 'Roman' }).first()
    await row.waitFor({ timeout: 30_000 })
    await setLabel('open')
    const openStarted = await page.evaluate(() => performance.now())
    await row.locator('.file-tree__entry-button').click()
    const openMs = await page.evaluate(() => new Promise((resolve, reject) => {
      const started = performance.now()
      const poll = () => {
        if (document.querySelector('.wm-page .wm-line')) requestAnimationFrame(() => { const channel = new MessageChannel(); channel.port1.onmessage = () => resolve(performance.now()); channel.port2.postMessage(0) })
        else if (performance.now() - started > 120_000) reject(new Error('the story did not open'))
        else requestAnimationFrame(poll)
      }
      poll()
    })) - openStarted
    const info = await page.evaluate(() => window.__fanotesWriting ?? null)
    result.openMs = round(openMs, 0)
    result.pages = info?.pages ?? null
    // The writing assistance loads its dictionaries in a worker; let the app settle before measuring.
    await sleep(2500)
    const input = page.locator('textarea.wm-input')

    const scrollerBox = async () => page.evaluate(() => { const rect = document.querySelector('.wm-scroll').getBoundingClientRect(); return { x: rect.left, y: rect.top, width: rect.width, height: rect.height } })
    /** One measured key: press, wait for the frame after it, keep the cadence. */
    const measuredKey = async (key) => {
      const started = Date.now()
      const before = await sampleCount()
      if (key.startsWith('paste:')) await page.evaluate((text) => window.__wmBench.paste(text), key.slice('paste:'.length))
      else if (key.length === 1) await page.keyboard.type(key)
      else await page.keyboard.press(key)
      await page.evaluate((count) => window.__wmBench.wait(count), before)
      const rest = CADENCE_MS - (Date.now() - started)
      if (rest > 0) await sleep(rest)
    }
    const quiet = async (ms = 1500) => { await setLabel(''); await sleep(ms) }
    const scenario = async (name, body) => {
      await quiet()
      if (PROFILE_DIR) await cdp.send('Profiler.start')
      const tracing = TRACE_DIR ? await browser.newBrowserCDPSession() : null
      if (tracing) await tracing.send('Tracing.start', { transferMode: 'ReturnAsStream', traceConfig: { includedCategories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-devtools.timeline.frame', 'blink.user_timing', 'v8.execute', 'toplevel'] } })
      await setLabel(name)
      const startedAt = await page.evaluate(() => performance.now())
      await body()
      await sleep(400)
      const endedAt = await page.evaluate(() => performance.now())
      await setLabel('')
      if (tracing) {
        const done = new Promise((resolve) => tracing.once('Tracing.tracingComplete', resolve))
        await tracing.send('Tracing.end')
        const { stream } = await done
        const chunks = []
        for (let eof = false; !eof;) { const piece = await tracing.send('IO.read', { handle: stream }); chunks.push(piece.base64Encoded ? Buffer.from(piece.data, 'base64').toString('utf8') : piece.data); eof = piece.eof }
        await tracing.send('IO.close', { handle: stream })
        fs.writeFileSync(path.join(TRACE_DIR, `run${runIndex + 1}-${name}.json`), chunks.join(''))
        await tracing.detach()
      }
      if (PROFILE_DIR) {
        const { profile } = await cdp.send('Profiler.stop')
        fs.writeFileSync(path.join(PROFILE_DIR, `run${runIndex + 1}-${name}.cpuprofile`), JSON.stringify(profile))
      }
      return { startedAt, endedAt }
    }
    const typeText = async (text) => { for (const character of text) await measuredKey(character === '\n' ? 'Enter' : character) }

    // Warm-up (not measured): a few keys and their removal in the first paragraph.
    await input.focus()
    await page.keyboard.press('Control+Home')
    await page.keyboard.press('Control+ArrowDown')
    await setLabel('warmup')
    for (const character of 'Warm ') await measuredKey(character)
    for (let index = 0; index < 5; index += 1) await measuredKey('Backspace')

    // Start of the book: the first paragraph after the first chapter title.
    await scenario('type-start', async () => typeText(typingText(KEYS)))

    // Middle: chapter 16 from the binder, then into its first paragraph.
    await quiet(300)
    await page.locator('.wm-binder-title', { hasText: /^Kapitel 16$/u }).first().click()
    await sleep(600)
    await input.focus()
    await page.keyboard.press('Control+ArrowDown')
    await page.keyboard.press('Control+ArrowDown')
    await scenario('type-middle', async () => typeText(typingText(KEYS)))
    // Backspace: removes the last typed sentence again, key by key.
    await scenario('backspace', async () => { for (let index = 0; index < TYPED.length; index += 1) await measuredKey('Backspace') })
    // Enter: a new paragraph, then a short word in it (only the Enter keys count for this scenario).
    const ENTERS = 20
    await scenario('enter', async () => { for (let index = 0; index < ENTERS; index += 1) { await measuredKey('Enter'); await typeText(ENTER_WORD) } })

    // End of the book.
    await quiet(300)
    await page.keyboard.press('Control+End')
    await scenario('type-end', async () => typeText(typingText(KEYS)))
    // Paste a paragraph at the end.
    const PASTES = 12
    await scenario('paste', async () => { for (let index = 0; index < PASTES; index += 1) await measuredKey(`paste:${PASTED}`) })

    // Scroll smoothness: a mouse-wheel gesture from near the top, down through ~25 pages.
    const box = await scrollerBox()
    await page.evaluate(() => { document.querySelector('.wm-scroll').scrollTop = 1500 })
    await quiet(800)
    await setLabel('scroll')
    await page.evaluate(() => {
      const bench = window.__wmBench
      bench.frames = []
      const tick = (time) => { if (bench.frames) { bench.frames.push(time); requestAnimationFrame(tick) } }
      requestAnimationFrame(tick)
    })
    const scrollStarted = await page.evaluate(() => performance.now())
    const scrollTopBefore = await page.evaluate(() => document.querySelector('.wm-scroll').scrollTop)
    await cdp.send('Input.synthesizeScrollGesture', { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), yDistance: -20_000, speed: 2500, gestureSourceType: 'mouse', repeatCount: 0 })
    const scroll = await page.evaluate(() => {
      const frames = window.__wmBench.frames
      window.__wmBench.frames = null
      const intervals = frames.slice(1).map((time, index) => time - frames[index])
      return { intervals, scrolled: document.querySelector('.wm-scroll').scrollTop }
    })
    const scrollEnded = await page.evaluate(() => performance.now())
    await setLabel('')
    const scrolledPx = scroll.scrolled - scrollTopBefore
    const frameMs = quantile(scroll.intervals, 0.5) || 16.7
    result.scroll = {
      px: Math.round(scrolledPx),
      frames: scroll.intervals.length,
      fps: round(scroll.intervals.length / (scroll.intervals.reduce((sum, value) => sum + value, 0) / 1000), 1),
      frameP50: round(quantile(scroll.intervals, 0.5)),
      frameP95: round(quantile(scroll.intervals, 0.95)),
      frameMax: round(Math.max(...scroll.intervals)),
      // A frame interval of 1.5 vsyncs or more means at least one frame was not produced.
      dropped: scroll.intervals.reduce((sum, value) => sum + Math.max(0, Math.round(value / frameMs) - 1), 0),
      longFrames: scroll.intervals.filter((value) => value > 50).length,
      window: [scrollStarted, scrollEnded],
    }

    // Deep in the book (~85 %): jump there, scroll a bit with the wheel, click a line in view, type.
    await page.evaluate(() => { const element = document.querySelector('.wm-scroll'); element.scrollTop = element.scrollHeight * 0.85 })
    await sleep(300)
    await page.mouse.move(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2))
    for (let index = 0; index < 10; index += 1) { await page.mouse.wheel(0, 240); await sleep(30) }
    await sleep(500)
    const target = await page.evaluate(() => {
      const scroller = document.querySelector('.wm-scroll').getBoundingClientRect()
      const middle = scroller.top + scroller.height / 2
      const lines = [...document.querySelectorAll('.wm-line')].map((line) => ({ line, rect: line.getBoundingClientRect() }))
        .filter(({ line, rect }) => rect.top > scroller.top + 40 && rect.bottom < scroller.bottom - 40 && line.textContent.length > 40)
        .sort((a, b) => Math.abs(a.rect.top - middle) - Math.abs(b.rect.top - middle))
      const rect = lines[0]?.rect
      return rect ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, page: Number(lines[0].line.closest('.wm-page')?.dataset.page) } : null
    })
    assert.ok(target, 'no line in view deep in the book')
    result.deepPage = target.page
    await page.mouse.click(target.x, target.y)
    await page.keyboard.press('End')
    await scenario('type-deep', async () => typeText(typingText(KEYS)))

    // ── Collect ──
    const collected = await page.evaluate(() => ({ samples: window.__wmBench.samples, events: window.__wmBench.events, longTasks: window.__wmBench.longTasks }))
    const scenarioNames = ['type-start', 'type-middle', 'backspace', 'enter', 'type-end', 'paste', 'type-deep']
    for (const name of scenarioNames) {
      let samples = collected.samples.filter((sample) => sample.label === name)
      if (name === 'enter') samples = samples.filter((sample) => sample.key === 'Enter')
      if (name === 'paste') samples = samples.filter((sample) => sample.key === 'paste')
      const latencies = samples.map((sample) => sample.ms)
      const work = summarize(samples.map((sample) => sample.work))
      const tasks = collected.longTasks.filter((task) => task.label === name)
      const interactions = new Map()
      for (const entry of collected.events.filter((event) => event.label === name && event.interactionId)) interactions.set(entry.interactionId, Math.max(interactions.get(entry.interactionId) ?? 0, entry.duration))
      result.scenarios[name] = {
        ...summarize(latencies),
        over16: latencies.filter((value) => value > 16).length,
        work: { p50: work.p50, p95: work.p95, p99: work.p99 },
        longTasks: tasks.length,
        longTaskMs: round(tasks.reduce((sum, task) => sum + task.duration, 0), 0),
        longTaskMax: round(tasks.length ? Math.max(...tasks.map((task) => task.duration)) : 0, 0),
        // Event Timing: interactions whose duration (input → next paint presented) was ≥ 16 ms.
        eventTiming: { slow: interactions.size, p95: round(quantile([...interactions.values()], 0.95)), max: round(interactions.size ? Math.max(...interactions.values()) : 0) },
      }
    }
    const scrollTasks = collected.longTasks.filter((task) => task.label === 'scroll')
    result.scroll.longTasks = scrollTasks.length
    result.scroll.longTaskMax = round(scrollTasks.length ? Math.max(...scrollTasks.map((task) => task.duration)) : 0, 0)
    delete result.scroll.window

    // ── Close (saves) and check the files: nothing typed or generated is lost ──
    await page.locator('.wm-toolbar button').first().click()
    await page.locator('.wm-root').waitFor({ state: 'detached', timeout: 60_000 })
    const saved = fs.readdirSync(path.join(storyDir, 'scenes')).map((file) => JSON.parse(fs.readFileSync(path.join(storyDir, 'scenes', file), 'utf8')))
    const live = saved.flatMap((scene) => scene.paragraphs.filter((paragraph) => !paragraph.deleted))
    const text = live.map((paragraph) => paragraph.runs.map((run) => run.text).join('')).join('\n')
    const count = (needle) => text.split(needle).length - 1
    const perTyping = typingText(KEYS).length / TYPED.length
    // start, middle (minus the sentence Backspace removed), end, deep.
    assert.equal(count(TYPED.trim()), perTyping * 4 - 1, 'every typed sentence is saved (and the one deleted with Backspace is gone)')
    assert.equal(count(PASTED.trim()), PASTES, 'every paste is saved')
    // Each Enter splits the paragraph and the word goes at the start of the new one.
    assert.equal(live.filter((paragraph) => paragraph.runs.map((run) => run.text).join('').startsWith(ENTER_WORD)).length, ENTERS, 'every Enter made a paragraph with its word')
    const originals = new Map(novel.scenes.flatMap((scene) => scene.paragraphs.map((paragraph) => [paragraph.id, paragraph])))
    const savedIds = new Set(live.map((paragraph) => paragraph.id))
    const lost = [...originals.keys()].filter((paragraphId) => !savedIds.has(paragraphId))
    assert.deepEqual(lost, [], 'no generated paragraph is lost')
    result.verified = true
  } catch (error) {
    if (process.env.WRITING_PERF_SHOTS) await browser?.contexts()[0]?.pages()[0]?.screenshot({ path: path.join(process.env.WRITING_PERF_SHOTS, `failure-run${runIndex + 1}.png`) }).catch(() => undefined)
    throw error
  } finally {
    await browser?.close().catch(() => undefined)
    try { process.kill(-child.pid, 'SIGTERM') } catch { child.kill('SIGTERM') }
    await sleep(800)
    try { process.kill(-child.pid, 'SIGKILL') } catch { /* already gone */ }
    fs.rmSync(temporary, { recursive: true, force: true })
    load.after = os.loadavg().map((value) => round(value, 2))
  }
  return result
}

// ── Main ────────────────────────────────────────────────────────────────────
const runs = []
const watchdog = setTimeout(() => { console.error('writing mode perf: watchdog (run took too long)'); process.exit(1) }, (12 + 6 * RUNS) * 60_000 * Math.max(1, THROTTLE / 2))
watchdog.unref()
console.log(`writing mode perf: ${RUNS} run(s), CPU throttle ×${THROTTLE}${REDUCE_MOTION ? ', reduce motion on' : ''}, ${os.cpus().length} CPUs, load ${os.loadavg().map((value) => value.toFixed(2)).join(' ')}`)
for (let index = 0; index < RUNS; index += 1) {
  try {
    const result = await runOnce(index)
    runs.push(result)
    const line = Object.entries(result.scenarios).map(([name, s]) => `${name} ${s.p50}/${s.p95}/${s.p99}`).join(' · ')
    console.log(`run ${index + 1}: ${result.pages} pages, ${result.novel.words} words; open ${result.openMs} ms; ${line} (p50/p95/p99 ms); scroll ${result.scroll.fps} fps, ${result.scroll.dropped} dropped; load ${result.load.before.join(' ')} → ${result.load.after.join(' ')}`)
  } catch (error) {
    console.error(`FAIL run ${index + 1}: ${error.stack ?? error}`)
    process.exit(1)
  }
}

const names = Object.keys(runs[0].scenarios)
const summary = {
  date: new Date().toISOString(),
  host: { cpus: os.cpus().length, model: os.cpus()[0]?.model ?? '', platform: process.platform },
  throttle: THROTTLE,
  reduceMotion: REDUCE_MOTION,
  runs: runs.length,
  pages: runs[0].pages,
  words: runs[0].novel.words,
  openMs: round(median(runs.map((run) => run.openMs)), 0),
  scenarios: Object.fromEntries(names.map((name) => [name, {
    ...Object.fromEntries(['p50', 'p95', 'p99', 'max', 'over16', 'longTasks', 'longTaskMax'].map((key) => [key, round(median(runs.map((run) => run.scenarios[name][key])))])),
    work: Object.fromEntries(['p50', 'p95', 'p99'].map((key) => [key, round(median(runs.map((run) => run.scenarios[name].work[key])))])),
    eventTiming: Object.fromEntries(['slow', 'p95', 'max'].map((key) => [key, round(median(runs.map((run) => run.scenarios[name].eventTiming[key])))])),
  }])),
  scroll: Object.fromEntries(['fps', 'frameP50', 'frameP95', 'frameMax', 'dropped', 'longFrames', 'longTasks'].map((key) => [key, round(median(runs.map((run) => run.scroll[key])))])),
  load: runs.map((run) => run.load),
  each: runs,
}
console.log(`\nmedian of ${runs.length} run(s), throttle ×${THROTTLE}, ${summary.pages} pages:`)
console.log(`  open ${summary.openMs} ms`)
console.log('  input → paint (ms)                       | main-thread work (ms) | event timing ≥16 ms | long tasks')
console.log('  scenario      p50    p95    p99    max  >16 |   p50    p95    p99   |  count   p95   max  | count (max ms)')
const cell = (value, width = 6) => String(value ?? '–').padStart(width)
for (const name of names) {
  const s = summary.scenarios[name]
  console.log(`  ${name.padEnd(12)}${cell(s.p50)} ${cell(s.p95)} ${cell(s.p99)} ${cell(s.max)} ${cell(s.over16, 4)} | ${cell(s.work.p50)} ${cell(s.work.p95)} ${cell(s.work.p99)}  | ${cell(s.eventTiming.slow)} ${cell(s.eventTiming.p95)} ${cell(s.eventTiming.max)} | ${s.longTasks} (${s.longTaskMax})`)
}
console.log(`  scroll: ${summary.scroll.fps} fps, frame p50 ${summary.scroll.frameP50} / p95 ${summary.scroll.frameP95} / max ${summary.scroll.frameMax} ms, ${summary.scroll.dropped} dropped frames, ${summary.scroll.longTasks} long tasks`)
if (JSON_OUT) fs.writeFileSync(JSON_OUT, `${JSON.stringify(summary, null, 2)}\n`)

if (BASELINE && !fs.existsSync(BASELINE)) console.log(`no baseline at ${BASELINE} yet: numbers reported only`)
else if (BASELINE) {
  const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8'))
  if (baseline.throttle !== undefined && baseline.throttle !== THROTTLE) console.warn(`warning: the baseline was measured with throttle ×${baseline.throttle}, this run with ×${THROTTLE}`)
  const failures = []
  for (const [name, limits] of Object.entries(baseline.scenarios ?? {})) {
    const measured = summary.scenarios[name]?.p95
    if (measured === undefined || measured === null) { failures.push(`${name}: not measured`); continue }
    const allowed = limits.p95 * MAX_RATIO
    console.log(`${measured > allowed ? 'FAIL' : 'PASS'} ${name} p95 ${measured} ms ≤ ${round(allowed)} ms (${MAX_RATIO} × baseline ${limits.p95})`)
    if (measured > allowed) failures.push(name)
  }
  if (baseline.openMs) {
    const allowed = baseline.openMs * MAX_RATIO
    console.log(`${summary.openMs > allowed ? 'FAIL' : 'PASS'} open ${summary.openMs} ms ≤ ${round(allowed, 0)} ms (${MAX_RATIO} × baseline ${baseline.openMs})`)
    if (summary.openMs > allowed) failures.push('open')
  }
  if (baseline.scrollFrameP95) {
    const allowed = baseline.scrollFrameP95 * MAX_RATIO
    console.log(`${summary.scroll.frameP95 > allowed ? 'FAIL' : 'PASS'} scroll frame p95 ${summary.scroll.frameP95} ms ≤ ${round(allowed)} ms (${MAX_RATIO} × baseline ${baseline.scrollFrameP95})`)
    if (summary.scroll.frameP95 > allowed) failures.push('scroll')
  }
  if (failures.length) { console.error(`writing mode perf: regression in ${failures.join(', ')}`); process.exit(1) }
}
console.log('writing mode perf: done (typed text, pastes, new paragraphs and the generated novel verified on disk)')

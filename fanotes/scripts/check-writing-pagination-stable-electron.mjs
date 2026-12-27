// Writing mode: the page layout of a story at open does not depend on timing.
//
// Opens the generated ~600-page novel (scripts/lib/writing-novel.mjs) in the desktop app (Electron under Xvfb),
// once without CPU throttling (the reference) and then N times with Chromium's CPU throttling (×4, ×6 by default),
// each time in a fresh app and profile, so the bundled fonts and the hyphenation patterns load from scratch and race
// the first layout like on a slow machine. Each open must end with the reference's page count, the same text on the
// first line of every page and the same line breaks (a digest of every line's paragraph and text range). The first
// painted layout is reported too: it has the final page count unless the fonts or patterns took longer than the
// wait at open (WritingMode.tsx), and then the app lays the book out once more when they arrive.
// Before the fix (2026-12-12) the benchmark's open read 607 or 608 pages depending on whether the German
// hyphenation patterns had loaded before the first layout.
//
//   node scripts/check-writing-pagination-stable-electron.mjs [--runs N] [--throttle 4,6]
// Needs `vite build` (dist/), xvfb-run and playwright-core (PLAYWRIGHT_CORE=<path to index.mjs>).
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, electronBinary, launch, quit, root, sleep, stop } from './lib/desktop-flow.mjs'
import { writeNovel } from './lib/writing-novel.mjs'
import { spawnSync } from 'node:child_process'

const args = process.argv.slice(2)
const option = (name, fallback) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 && index + 1 < args.length ? args[index + 1] : fallback
}
const RUNS = Math.max(1, Number(option('runs', process.env.WRITING_STABLE_RUNS || 4)))
const THROTTLES = String(option('throttle', process.env.WRITING_STABLE_THROTTLE || '4,6')).split(',').map(Number).filter((value) => value >= 1)

const skip = (why) => { console.log(`writing pagination stable: skipped (${why})`); process.exit(77) }
if (!fs.existsSync(electronBinary)) skip('no electron')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')

/** One open in a fresh app: the first painted layout and the final one. */
const openOnce = async (throttle) => {
  const profile = createProfile('fanotes-writing-stable-')
  fs.writeFileSync(path.join(profile.vault, 'Ideen.md'), '# Ideen\n\nFigurenliste und offene Fragen.\n')
  writeNovel(profile.vault)
  const app = launch(profile)
  let browser
  try {
    const connected = await connect(app)
    browser = connected.browser
    const { page } = connected
    const cdp = await page.context().newCDPSession(page)
    if (throttle > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: throttle })
    const row = page.locator('.file-tree__row', { hasText: 'Roman' }).first()
    await row.waitFor({ timeout: 30_000 })
    const started = Date.now()
    await row.locator('.file-tree__entry-button').click()
    // The first frame with lines on a page: what the writer sees first.
    const first = await page.evaluate(() => new Promise((resolve, reject) => {
      const begun = performance.now()
      const poll = () => {
        if (document.querySelector('.wm-page .wm-line')) {
          const info = window.__fanotesWriting ?? null
          const faces = [...document.fonts].filter((face) => face.family.replace(/"/gu, '').startsWith('FaNotes '))
          resolve({ pages: info?.pages ?? null, hyphenation: info?.hyphenation ?? null, fonts: `${faces.filter((face) => face.status === 'loaded').length}/${faces.length}` })
        } else if (performance.now() - begun > 150_000) reject(new Error('the story did not open'))
        else requestAnimationFrame(poll)
      }
      poll()
    }))
    const openMs = Date.now() - started
    // Settled: fonts and hyphenation patterns are loaded and laid out (`settled`); a build without the flag gets a
    // quiet period instead (the comparison runs against main).
    const hasFlag = await page.evaluate(() => 'settled' in (window.__fanotesWriting ?? {}))
    if (hasFlag) await page.waitForFunction(() => window.__fanotesWriting?.settled === true, null, { timeout: 60_000 })
    else {
      let last = null
      let stableSince = Date.now()
      for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
        const pages = await page.evaluate(() => window.__fanotesWriting?.pages ?? null)
        if (pages !== last) { last = pages; stableSince = Date.now() }
        if (Date.now() - stableSince > 5000) break
        await sleep(250)
      }
    }
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
    const final = await page.evaluate(() => {
      const info = window.__fanotesWriting ?? null
      return { pages: info?.pages ?? null, hyphenation: info?.hyphenation ?? null, signature: info?.signature?.() ?? null }
    })
    await quit(app, page)
    return { throttle, openMs, first, final }
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}

const { ok, failed } = createReporter()
const describe = (run) => `×${run.throttle}: first paint ${run.first.pages} pages (fonts ${run.first.fonts}, hyphenation ${JSON.stringify(run.first.hyphenation)}) after ${run.openMs} ms, final ${run.final.pages} pages (hyphenation ${JSON.stringify(run.final.hyphenation)})`

const reference = await openOnce(1)
console.log(`reference ${describe(reference)}`)
ok('reference: the app reports the layout (pages, first lines, line-break digest)', reference.final.pages > 500 && reference.final.signature?.firstLines?.length === reference.final.pages && reference.final.signature?.breaks, JSON.stringify({ pages: reference.final.pages, signature: Boolean(reference.final.signature) }))
let firstPaintMatches = 0
for (let index = 0; index < RUNS; index += 1) {
  const throttle = THROTTLES[index % THROTTLES.length]
  const run = await openOnce(throttle)
  console.log(`run ${index + 1} ${describe(run)}`)
  if (run.first.pages === reference.final.pages) firstPaintMatches += 1
  ok(`run ${index + 1} (×${throttle}): same page count as the unthrottled open`, run.final.pages === reference.final.pages, `${run.final.pages} vs ${reference.final.pages}`)
  const lines = run.final.signature?.firstLines ?? []
  const differing = lines.findIndex((text, page) => text !== reference.final.signature?.firstLines?.[page])
  ok(`run ${index + 1} (×${throttle}): same first line on every page`, lines.length === reference.final.signature?.firstLines?.length && differing < 0, differing < 0 ? '' : `page ${differing + 1}: ${JSON.stringify(lines[differing])} vs ${JSON.stringify(reference.final.signature?.firstLines?.[differing])}`)
  ok(`run ${index + 1} (×${throttle}): same line breaks in every paragraph`, run.final.signature?.breaks === reference.final.signature?.breaks, `${run.final.signature?.breaks} vs ${reference.final.signature?.breaks}`)
}
console.log(`first paint already had the final page count in ${firstPaintMatches}/${RUNS} throttled opens`)
console.log(failed() ? `writing pagination stable: ${failed()} failure(s)` : 'writing pagination stable: ok')
process.exit(failed() ? 1 : 0)

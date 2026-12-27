// Real Electron: a Hyprland tile (half or a quarter of a 1080p screen) shows the whole app.
//   The window used to ask for 940x640 and the page for the same (body min-width/min-height), so a quarter tile of about
//   930x515 got its bottom cut off: no status bar, half a toast, no zoom controls. In a Hyprland session the window
//   minimum is 560x420 and the page follows the window. Any other session keeps the 940x640 minimum.
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
//   HYPRLAND_TILING_SHOTS=<dir> saves screenshots.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop } from './lib/desktop-flow.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`hyprland tiling electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('hyprland tiling electron: skipped (no playwright-core)'); process.exit(77) }
const reporter = createReporter()
const check = (name, pass, detail = '') => reporter.ok(name, pass, detail)
const shots = process.env.HYPRLAND_TILING_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

// The tiles of a 1920x1080 screen with Hyprland's default gaps (gaps_in 5, gaps_out 20, border 2).
const HALF = { width: 933, height: 1000 }
const QUARTER = { width: 933, height: 493 }
const THIRD = { width: 628, height: 1000 }

const run = async (desktop, theme) => {
  const profile = createProfile(`hyprland-tiling-${desktop}-`, { theme })
  const previous = process.env.XDG_CURRENT_DESKTOP
  process.env.XDG_CURRENT_DESKTOP = desktop
  const app = launch(profile)
  if (previous === undefined) delete process.env.XDG_CURRENT_DESKTOP; else process.env.XDG_CURRENT_DESKTOP = previous
  let browser = null
  const sizes = {}
  try {
    const connected = await connect(app)
    browser = connected.browser
    const page = connected.page
    await dismissNotices(page)
    for (const [name, size] of Object.entries({ half: HALF, quarter: QUARTER, third: THIRD })) {
      // The window minimum is enforced by Electron, so a request below it ends at the minimum (what a tile would get).
      await page.evaluate(({ width, height }) => window.resizeTo(width, height), size)
      await sleep(900)
      sizes[name] = await page.evaluate(() => {
        const bar = document.querySelector('.status-bar, .sidebar-footer, .file-tree-footer, footer')
        const rect = (element) => (element ? element.getBoundingClientRect() : null)
        const visible = (element) => { const box = rect(element); return Boolean(box && box.bottom <= window.innerHeight + 1 && box.right <= window.innerWidth + 1) }
        const tabs = rect(document.querySelector('.tab-strip, .tabs, [role="tablist"]'))
        return {
          innerWidth: window.innerWidth,
          innerHeight: window.innerHeight,
          bodyHeight: Math.round(document.body.getBoundingClientRect().height),
          bodyWidth: Math.round(document.body.getBoundingClientRect().width),
          footerVisible: bar ? visible(bar) : null,
          tabsTop: tabs ? Math.round(tabs.top) : null,
        }
      })
      if (shots) fs.writeFileSync(path.join(shots, `${desktop}-${theme}-${name}.png`), await page.screenshot())
    }
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
  return sizes
}

for (const theme of ['light', 'dark']) {
  const hypr = await run('Hyprland', theme)
  for (const [name, size] of Object.entries({ half: HALF, quarter: QUARTER })) {
    const got = hypr[name]
    check(`${theme}: Hyprland ${name} tile: the page is as high as the tile (no cut-off bottom)`, got.bodyHeight <= size.height && got.innerHeight <= size.height, JSON.stringify(got))
    check(`${theme}: Hyprland ${name} tile: the page is not wider than the tile`, got.bodyWidth <= size.width, JSON.stringify(got))
    if (got.footerVisible !== null) check(`${theme}: Hyprland ${name} tile: the bottom bar is inside the window`, got.footerVisible, JSON.stringify(got))
  }
  check(`${theme}: Hyprland third of the screen (628 px) still fits`, hypr.third.bodyWidth <= THIRD.width && hypr.third.innerWidth <= THIRD.width, JSON.stringify(hypr.third))
  if (theme === 'light') {
    const plain = await run('GNOME', theme)
    // Other desktops keep what they had: the minimum stays 940x640 and the page does not shrink below it.
    check('GNOME keeps its 940x640 minimum', plain.quarter.innerHeight >= 640 && plain.quarter.innerWidth >= 940, JSON.stringify(plain.quarter))
  }
}
const failed = reporter.failed()
console.log(failed ? `hyprland tiling electron: ${failed} of ${reporter.count()} checks failed` : `hyprland tiling electron: all ${reporter.count()} checks passed`)
process.exit(failed ? 1 : 0)

// Real Electron check for the "Desktop (Hyprland)" colour scheme (Linux only): a fake HOME holds an Omarchy theme
// directory; the app starts with the scheme selected, then the theme directory is swapped (the way Omarchy switches
// themes), then the Hyprland Lua dotfiles take over and their colours module is edited. Each time the app colours
// must change live, without a restart, and keep WCAG AA text contrast. Also checks the settings line "Erkannt: ...".
// Needs `vite build` (dist/), xvfb-run, playwright-core. FANOTES_HYPR_SHOTS=<dir> saves screenshots.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skip = (why) => { console.log(`hyprland-theme: skipped (${why})`); process.exit(0) }
if (process.platform !== 'linux') skip('Linux only')
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, stop, sleep, until, dismissNotices } = flow

const shots = process.env.FANOTES_HYPR_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const failures = []
const expect = (condition, message) => { if (!condition) { failures.push(message); console.log(`  FAIL ${message}`) } else console.log(`  ok   ${message}`) }

const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05)
const toHex = (css) => `#${(css.match(/\d+/gu) ?? []).slice(0, 3).map((n) => Number(n).toString(16).padStart(2, '0')).join('')}`

const profile = createProfile('hyprland-theme-', { theme: 'hyprland', whatsNewSeenVersion: '9999.1.1' })
const omarchy = path.join(profile.home, '.config', 'omarchy', 'current')
const writeOmarchy = (name, toml) => {
  const next = path.join(omarchy, 'next-theme')
  fs.rmSync(next, { recursive: true, force: true })
  fs.mkdirSync(next, { recursive: true })
  fs.writeFileSync(path.join(next, 'colors.toml'), toml)
  fs.rmSync(path.join(omarchy, 'theme'), { recursive: true, force: true })
  fs.renameSync(next, path.join(omarchy, 'theme'))
  fs.writeFileSync(path.join(omarchy, 'theme.name'), `${name}\n`)
}
fs.mkdirSync(omarchy, { recursive: true })
const TOKYO = 'accent = "#7aa2f7"\nforeground = "#a9b1d6"\nbackground = "#1a1b26"\ncolor1 = "#f7768e"\ncolor2 = "#9ece6a"\ncolor3 = "#e0af68"\n'
const ROSE = 'accent = "#b4637a"\nforeground = "#575279"\nbackground = "#faf4ed"\ncolor1 = "#b4637a"\ncolor2 = "#286983"\ncolor3 = "#ea9d34"\n'
writeOmarchy('tokyo-night', TOKYO)
fs.writeFileSync(path.join(profile.vault, 'Farben.md'), '# Farben\n\nEin Absatz mit **fett**, `code` und einem [Link](https://example.org).\n\n- [ ] Aufgabe\n')

const app = launch(profile)
let browser
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await sleep(1200)
  await dismissNotices(page)
  const snapshot = () => page.evaluate(() => {
    const shell = document.querySelector('.app-shell')
    const style = getComputedStyle(shell)
    return {
      cls: shell.className, bg: style.getPropertyValue('--bg').trim(), accent: style.getPropertyValue('--accent').trim(),
      text: style.getPropertyValue('--text').trim(), muted: style.getPropertyValue('--text-muted').trim(), panel: style.getPropertyValue('--panel').trim(),
      strong: style.getPropertyValue('--panel-strong').trim(), paint: getComputedStyle(document.querySelector('.sidebar') ?? shell).backgroundColor,
      scheme: document.documentElement.style.colorScheme,
    }
  })
  const shot = async (name) => { if (shots) { await sleep(400); await page.screenshot({ path: path.join(shots, `${name}.png`) }) } }
  const openNote = async () => {
    await page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: 'Farben' }).first().click()
    await page.waitForSelector('.cm-content'); await sleep(700)
  }
  const aa = (state, label) => {
    for (const key of ['text', 'muted']) for (const surface of ['bg', 'panel', 'strong']) {
      expect(contrast(state[key], state[surface]) >= 4.5, `${label}: ${key} on ${surface} reaches AA (${contrast(state[key], state[surface]).toFixed(2)}:1)`)
    }
  }

  console.log('Omarchy: Tokyo Night')
  await until(async () => (await snapshot()).bg === '#1a1b26', 'tokyo night colours applied', 20_000)
  let state = await snapshot()
  expect(state.cls.includes('theme-hyprland'), 'shell has the theme-hyprland class')
  expect(state.accent === '#7aa2f7', 'accent comes from the palette')
  expect(state.scheme === 'dark', 'dark palette uses the dark colour scheme')
  expect(toHex(state.paint) !== '#191919', 'sidebar is painted with the palette, not the default dark')
  aa(state, 'tokyo night')
  await openNote()
  await shot('omarchy-tokyo-night')

  console.log('Settings line')
  await page.locator('button', { hasText: 'Einstellungen' }).first().click({ timeout: 6000 })
  await page.waitForSelector('.settings-modal'); await sleep(500)
  await page.locator('.settings-nav nav button', { hasText: 'Darstellung' }).first().click(); await sleep(500)
  expect(await page.locator('.theme-choice-desktop.active').count() === 1, 'Desktop (Hyprland) choice is shown and selected')
  expect((await page.locator('.theme-desktop-source').innerText()).includes('Erkannt: Omarchy – Tokyo Night'), 'settings name the source "Erkannt: Omarchy – Tokyo Night"')
  const previewAccent = await page.locator('.theme-choice-desktop .theme-choice-preview b').evaluate((node) => getComputedStyle(node).backgroundColor)
  expect(toHex(previewAccent) === '#7aa2f7', 'preview swatch uses the detected accent')
  await shot('settings-omarchy-tokyo-night')

  console.log('Live: Omarchy swaps the theme directory (Rose Pine, light)')
  writeOmarchy('rose-pine', ROSE)
  await until(async () => (await snapshot()).bg === '#faf4ed', 'rose pine applied live', 15_000)
  state = await snapshot()
  expect(state.accent === '#b4637a' && state.scheme === 'light', 'accent and light scheme follow the new theme')
  expect(state.cls.includes('theme-hyprland-light'), 'light palette marks the shell as light')
  aa(state, 'rose pine')
  await until(async () => (await page.locator('.theme-desktop-source').innerText()).includes('Rose Pine'), 'settings line updates', 8000)
  await shot('settings-omarchy-rose-pine')
  await page.keyboard.press('Escape'); await sleep(400)
  await openNote()
  await shot('omarchy-rose-pine')

  console.log('Live: Hyprland Lua dotfiles take over (Omarchy removed), then the colours module is edited')
  fs.rmSync(path.join(profile.home, '.config', 'omarchy'), { recursive: true, force: true })
  const hypr = path.join(profile.configHome, 'hypr')
  fs.mkdirSync(path.join(hypr, 'modules'), { recursive: true })
  fs.writeFileSync(path.join(hypr, 'hyprland.lua'), 'local c = require("modules.colors")\nhl.config({ general = { col = { active_border = c.mauve, inactive_border = c.surface } }, decoration = { rounding = 12 } })\n')
  fs.writeFileSync(path.join(hypr, 'modules', 'colors.lua'), 'return { base = "#1e1e2e", text = "#cdd6f4", mauve = "#cba6f7", surface = "#45475a" }\n')
  await until(async () => (await snapshot()).bg === '#1e1e2e', 'lua dotfiles applied live', 15_000)
  state = await snapshot()
  expect(state.accent === '#cba6f7', 'accent comes from the Lua colours module')
  await page.locator('button', { hasText: 'Einstellungen' }).first().click({ timeout: 6000 })
  await page.waitForSelector('.settings-modal'); await sleep(400)
  await page.locator('.settings-nav nav button', { hasText: 'Darstellung' }).first().click(); await sleep(400)
  expect((await page.locator('.theme-desktop-source').innerText()).includes('Erkannt: Hyprland (Lua)'), 'settings name the source "Erkannt: Hyprland (Lua)"')
  await page.keyboard.press('Escape'); await sleep(300)
  fs.writeFileSync(path.join(hypr, 'modules', 'colors.lua'), 'return { base = "#2d1b1b", text = "#f5e0dc", mauve = "#f38ba8", surface = "#45475a" }\n')
  await until(async () => (await snapshot()).bg === '#2d1b1b', 'lua module edit applied live', 15_000)
  state = await snapshot()
  expect(state.accent === '#f38ba8', 'editing the Lua colours module re-colours the app')
  aa(state, 'lua')
  await openNote()
  await shot('hyprland-lua-catppuccin-edit')
} finally {
  await stop(app, browser)
  profile.dispose()
}
if (failures.length) { console.error(`hyprland-theme: ${failures.length} failure(s)`); process.exit(1) }
console.log('hyprland-theme: ok')

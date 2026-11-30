// Screenshot pass for the theme audit: launches the real Electron app (xvfb) once per theme on a synthetic vault and
// saves one PNG per screen, so a human can flip through every theme quickly (or build a contact sheet with `montage`).
//   THEME_SHOTS_DIR=<dir> [THEMES=light,dark,...] [SCREENS=note,find,...] node scripts/theme-screenshots.mjs
// Needs `vite build` (dist/), xvfb-run and playwright-core (PLAYWRIGHT_CORE=<path to index.mjs> when it is not installed).
// Files: <dir>/<theme>/<screen>.png. Screens that cannot be reached are reported and skipped, never fatal.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = process.env.THEME_SHOTS_DIR
if (!outDir) { console.log('theme-screenshots: set THEME_SHOTS_DIR'); process.exit(0) }
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) { console.log('theme-screenshots: no dist/ (run vite build)'); process.exit(0) }
const { createProfile, launch, connect, stop, sleep, makePdf, dismissNotices } = await import('./lib/desktop-flow.mjs')

const ALL_THEMES = ['light', 'dark', 'midnight', 'forest', 'aurora', 'sepia', 'snow', 'oled', 'hyprland']
const themes = (process.env.THEMES || ALL_THEMES.join(',')).split(',').filter(Boolean)
const only = process.env.SCREENS ? new Set(process.env.SCREENS.split(',')) : null
const wanted = (name) => !only || only.has(name)

const RICH_NOTE = `# Alle Elemente

Ein Absatz mit **fett**, *kursiv*, ~~durchgestrichen~~, \`inline code\`, einem [Link](https://example.org) und einem #tag.

> [!note] Hinweis
> Ein Callout mit Text.

> Ein Zitat.

- [ ] offene Aufgabe
- [x] erledigte Aufgabe

| Spalte A | Spalte B |
| --- | --- |
| eins | zwei |
| drei | vier |

\`\`\`js
const answer = 42
console.log(answer)
\`\`\`

Formel: $E = mc^2$

$$\\int_0^1 x^2\\,dx = \\tfrac13$$

---

Noch ein Absatz, in dem Text markiert wird.
`
const longNote = () => `# Lange Notiz\n\n${Array.from({ length: 140 }, (_, i) => `Absatz ${i + 1}: der Fuchs springt über den Zaun und sucht den Fuchsbau Nummer ${i + 1}.`).join('\n\n')}\n`

const runTheme = async (theme) => {
  const dir = path.join(outDir, theme)
  fs.mkdirSync(dir, { recursive: true })
  const profile = createProfile('theme-shots-', { theme })
  if (theme === 'hyprland') {
    // The scheme reads the desktop palette: give the fake HOME an Omarchy theme (Tokyo Night).
    const current = path.join(profile.home, '.config', 'omarchy', 'current')
    fs.mkdirSync(path.join(current, 'theme'), { recursive: true })
    fs.writeFileSync(path.join(current, 'theme.name'), 'tokyo-night\n')
    fs.writeFileSync(path.join(current, 'theme', 'colors.toml'), 'accent = "#7aa2f7"\nforeground = "#a9b1d6"\nbackground = "#1a1b26"\n')
  }
  fs.writeFileSync(path.join(profile.vault, 'Alle Elemente.md'), RICH_NOTE)
  fs.writeFileSync(path.join(profile.vault, 'Lange Notiz.md'), longNote())
  fs.writeFileSync(path.join(profile.vault, 'Blatt.pdf'), makePdf())
  const app = launch(profile)
  let browser
  const shot = async (page, name) => { await sleep(350); await page.screenshot({ path: path.join(dir, `${name}.png`) }); console.log(`  ${theme}/${name}`) }
  const step = async (page, name, run) => {
    if (!wanted(name)) return
    try { await run(); await shot(page, name) } catch (error) { console.log(`  ${theme}/${name} skipped: ${String(error.message).split('\n')[0]}`) }
    await page.keyboard.press('Escape').catch(() => {})
  }
  try {
    const connected = await connect(app)
    browser = connected.browser
    const page = connected.page
    await sleep(1200)
    await dismissNotices(page)
    const openRow = (text) => page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: text }).first().click({ timeout: 8000 })
    const scrollNote = (top) => page.evaluate((y) => {
      const roots = [...document.querySelectorAll('.unified-note-view, .paper-view, .markdown-editor, .cm-scroller')]
      const el = roots.find((node) => node.scrollHeight > node.clientHeight + 200 && /auto|scroll/u.test(getComputedStyle(node).overflowY))
      if (el) el.scrollTop = y
    }, top)

    await step(page, 'note', async () => {
      await openRow('Alle Elemente'); await page.waitForSelector('.cm-content'); await sleep(900)
      await page.click('.cm-content'); await page.keyboard.press('Control+End'); await page.keyboard.press('Shift+Home')
    })
    await step(page, 'note-menu', async () => { await page.click('.cm-content', { button: 'right', position: { x: 160, y: 60 } }) })
    await step(page, 'tree-menu', async () => { await page.locator('.file-tree__row').first().click({ button: 'right' }) })
    await step(page, 'palette', async () => { await page.keyboard.press('Control+p'); await page.locator('.command-palette input').first().fill('Notiz') })
    await step(page, 'find-light-top', async () => {
      await openRow('Lange Notiz'); await page.waitForSelector('.cm-content'); await sleep(700)
      await page.click('.cm-content'); await page.keyboard.press('Control+f'); await page.keyboard.type('Fuchs')
    })
    await step(page, 'find', async () => {
      await page.keyboard.press('Escape'); await scrollNote(3200); await sleep(300)
      await page.click('.cm-content', { position: { x: 200, y: 200 } }).catch(() => {})
      await page.keyboard.press('Control+h'); await page.keyboard.type('Fuchs'); await page.keyboard.press('Tab'); await page.keyboard.type('Wolf')
    })
    for (const [name, label] of [['search', 'Suchen'], ['tasks', 'Aufgaben'], ['calendar', 'Kalender']]) {
      await step(page, name, async () => { await page.locator('.ribbon button, header button', { hasText: label }).first().click({ timeout: 6000 }); await sleep(900) })
    }
    await step(page, 'notes-tab', async () => { await page.locator('.ribbon button, header button', { hasText: 'Notizen' }).first().click({ timeout: 6000 }) })
    await step(page, 'pdf', async () => { await openRow('Blatt'); await sleep(2500) })
    await step(page, 'pdf-search', async () => { await page.locator('.pdf-note-view').first().click({ position: { x: 40, y: 40 } }).catch(() => {}); await page.keyboard.press('Control+f'); await page.keyboard.type('Seite'); await sleep(600) })
    await step(page, 'dialog', async () => { await page.keyboard.press('Control+p'); await page.locator('.command-palette input').first().fill('Fehler melden'); await sleep(300); await page.keyboard.press('Enter'); await sleep(800) })
    await page.keyboard.press('Escape').catch(() => {})
    if (wanted('settings')) {
      try {
        await page.locator('button', { hasText: 'Einstellungen' }).first().click({ timeout: 6000 })
        await page.waitForSelector('.settings-modal'); await sleep(600)
        const count = await page.locator('.settings-nav nav button').count()
        for (let index = 0; index < count; index += 1) {
          const button = page.locator('.settings-nav nav button').nth(index)
          const label = (await button.getAttribute('aria-label')) || `page${index}`
          await button.click(); await sleep(450)
          await shot(page, `settings-${String(index).padStart(2, '0')}-${label.toLowerCase().replace(/[^a-z0-9]+/gu, '-')}`)
        }
      } catch (error) { console.log(`  ${theme}/settings skipped: ${String(error.message).split('\n')[0]}`) }
    }
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}

for (const theme of themes) await runTheme(theme)
console.log(`theme-screenshots: ${themes.length} themes in ${outDir}`)

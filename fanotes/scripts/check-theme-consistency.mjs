// Fails when new hard-coded colours appear in the UI stylesheets or in inline React styles.
// Colours belong in the theme variables (--bg, --panel, --panel-strong, --border, --text, --accent, ...).
//
// What is allowed without a baseline entry:
//   - custom property definitions (`--x: #fff;`): theme definitions and component palettes
//   - neutral black/white overlays (rgba(0,0,0,a) / rgba(255,255,255,a)): shadows and scrims
//   - data: URIs (paper ruling, icons), `transparent`, `currentColor`
//   - a colour with a var() fallback, e.g. `var(--panel-strong, #fff)`
//   - lines marked `/* theme-ok */` (ink, pen, user content colours that must not follow the theme)
//   - selectors for surfaces that are deliberately not themed: the white note sheet, PDF pages, worksheets, ink/pen UI
// Everything else is compared with scripts/theme-consistency-baseline.json (known legacy lines, matched by file and
// trimmed text, so moving a line is fine). A new offending line fails; fixing one shrinks the baseline:
//   node scripts/check-theme-consistency.mjs --update   rewrites the baseline (review the diff)
import { readFileSync, readdirSync, statSync, writeFileSync, existsSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const baselinePath = join(root, 'scripts', 'theme-consistency-baseline.json')
const update = process.argv.includes('--update')

const COLOR = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/u
const NEUTRAL = /rgba?\(\s*(?:0\s*,\s*0\s*,\s*0|255\s*,\s*255\s*,\s*255)\s*(?:,|\))/u
const strip = (line) => line
  .replace(/url\((['"]?)data:[^)]*\)/gu, '')
  .replace(/var\(--[\w-]+\s*,\s*(?:#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\))\s*\)/gu, 'var()')
  .replace(/rgba?\(\s*(?:0\s*,\s*0\s*,\s*0|255\s*,\s*255\s*,\s*255)\s*(?:,[^)]*)?\)/gu, 'neutral()')
  .replace(/rgba\(var\(--[\w-]+\)[^)]*\)/gu, 'themed()')
// Surfaces that stay light (or ink-coloured) in every theme.
const UNTHEMED_SELECTOR = /unified-paper|paper-sheet|paper-ruling|paper-picker|paper-(?:blank|dots|squares|grid|lines|millimeter)|worksheet|sheet-image|pdf-note-(?:page|canvas|thumb|text|highlight|outline|password|error|status|search|toolbar|pager)|note-text-field|study-|lw-(?:canvas|draw|ink|pen|color|palette)|drawing|ink|pen-|stamp|handwriting|glyphenwerk|tth-|math-ink|katex|cm-live|markdown-preview|scribble|tablet|recognition|beautify|cursive|diagram|whiteboard|paper-mode/u

const files = []
const walk = (dir) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) walk(full)
    else if (/\.css$/u.test(name)) files.push(full)
    else if (/\.tsx$/u.test(name) && !/DrawingBoard|Harness/u.test(name)) files.push(full)
  }
}
walk(join(root, 'src'))

const offenders = new Map()
const add = (file, text) => {
  const key = `${relative(root, file)}::${text}`
  offenders.set(key, (offenders.get(key) ?? 0) + 1)
}

for (const file of files) {
  const lines = readFileSync(file, 'utf8').split('\n')
  const css = file.endsWith('.css')
  let selector = ''
  let comment = false
  for (const raw of lines) {
    let line = raw
    if (comment) { if (line.includes('*/')) comment = false; continue }
    if (/^\s*\/\*/u.test(line) && !line.includes('*/')) { comment = true; continue }
    const trimmed = line.trim()
    if (css) {
      if (trimmed.endsWith('{') || /\{\s*$/u.test(trimmed) || /^[^{}]*\{.*\}\s*$/u.test(trimmed) && !trimmed.startsWith('--')) {
        const head = trimmed.split('{')[0]
        if (head && !head.startsWith('@')) selector = head
      }
      if (/^\s*--[\w-]+\s*:/u.test(line)) continue
    } else {
      if (!/style=\{\{/u.test(line)) continue
    }
    if (/theme-ok/u.test(line)) continue
    if (!COLOR.test(line)) continue
    const rest = strip(line.replace(/\/\*.*?\*\//gu, ''))
    if (!COLOR.test(rest)) continue
    if (css && UNTHEMED_SELECTOR.test(selector + ' ' + trimmed.split('{')[0])) continue
    if (!css && /pen|ink|stroke|swatch/iu.test(trimmed)) continue
    add(file, trimmed.slice(0, 240))
  }
}

if (update) {
  const sorted = Object.fromEntries([...offenders].sort(([a], [b]) => a.localeCompare(b)))
  writeFileSync(baselinePath, `${JSON.stringify(sorted, null, 1)}\n`)
  console.log(`theme-consistency: baseline written, ${offenders.size} known lines`)
  process.exit(0)
}

// The "Desktop (Hyprland)" scheme takes every colour from inline variables, so its CSS must stay variable-only and
// the light variant must be wired into the places that special-case light themes.
{
  const styles = readFileSync(join(root, 'src', 'styles.css'), 'utf8')
  const settings = readFileSync(join(root, 'src', 'components', 'SettingsModal.tsx'), 'utf8')
  const problems = []
  if (!/\.app-shell\.theme-hyprland, body\.app-theme-hyprland \{ color: var\(--text\); \}/u.test(styles)) problems.push('styles.css: .theme-hyprland rule missing')
  if (!/\.theme-hyprland-light \.sidebar-search/u.test(styles)) problems.push('styles.css: light variant of the sidebar search missing')
  if (/theme-hyprland[^{]*\{[^}]*(?:#[0-9a-f]{3,8}\b|rgba?\()/iu.test(styles.replace(/\.theme-hyprland-light \.(?:sidebar-search|toggle)[^\n]*/gu, ''))) problems.push('styles.css: hard-coded colour in a theme-hyprland rule')
  if (!/theme-choice-desktop/u.test(settings) || !/Desktop \(Hyprland\)/u.test(settings)) problems.push('SettingsModal: the Desktop (Hyprland) scheme choice is missing')
  if (problems.length) { for (const problem of problems) console.error(`theme-consistency: ${problem}`); process.exit(1) }
}

const baseline = existsSync(baselinePath) ? JSON.parse(readFileSync(baselinePath, 'utf8')) : {}
const fresh = [...offenders].filter(([key, count]) => count > (baseline[key] ?? 0))
if (fresh.length) {
  console.error('theme-consistency: new hard-coded colours (use theme variables, or add /* theme-ok */ for ink and user content):')
  for (const [key] of fresh.slice(0, 40)) console.error(`  ${key}`)
  if (fresh.length > 40) console.error(`  ... and ${fresh.length - 40} more`)
  process.exit(1)
}
const stale = Object.keys(baseline).filter((key) => !offenders.has(key)).length
console.log(`theme-consistency ok (${offenders.size} known legacy lines${stale ? `, ${stale} baseline entries no longer needed: run --update` : ''})`)

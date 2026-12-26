// Keeps corner sizes, layers and animation lengths on the shared values in src/styles.css (:root).
//
//   corners     --radius-xs/sm/md/card/panel/dialog/pill   (3 to 20 px and pills; 0 to 2 px and percentages stay as they are)
//   layers      --layer-*                                  (from 20 on; small numbers only order the parts of one component)
//   animations  --dur-1/2/3                                (hover, menus, dialogs: 80 to 250 ms; longer ones are decoration)
//
// Colours have their own check: check-theme-consistency.mjs.
//
//   node scripts/check-style-tokens.mjs           fails when a loose value stands where a shared one belongs, or when a
//                                                 value turns up that is neither shared nor in style-tokens-known.json
//   node scripts/check-style-tokens.mjs --fix     puts the shared values in (also the quick way out of a merge conflict:
//                                                 take the other side, then run this)
//   node scripts/check-style-tokens.mjs --update  rewrites the list of known exceptions (review the diff)
//
// A line with /* token-ok */ is left alone.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(fileURLToPath(new URL('.', import.meta.url)), '..')
const knownPath = join(root, 'scripts', 'style-tokens-known.json')
const fix = process.argv.includes('--fix')
const update = process.argv.includes('--update')

const styles = readFileSync(join(root, 'src/styles.css'), 'utf8')
const layers = new Map([...styles.matchAll(/^\s*--layer-([\w-]+):\s*(\d+);/gmu)].map((m) => [Number(m[2]), m[1]]))

/** The shared corner for a size in px, or null when the size is not one of the usual ones. */
export const cornerFor = (px) => px >= 3 && px <= 4 ? 'xs' : px > 4 && px <= 6 ? 'sm' : px > 6 && px <= 8 ? 'md'
  : px > 8 && px <= 11 ? 'card' : px > 11 && px <= 14 ? 'panel' : px >= 17 && px <= 20 ? 'dialog' : px === 99 || px === 999 ? 'pill' : null
/** The shared animation length for a time in ms, or null. */
export const durationFor = (ms) => ms >= 80 && ms <= 140 ? 1 : ms > 140 && ms <= 180 ? 2 : ms > 180 && ms <= 250 ? 3 : null

const corners = (value) => /var\(|calc\(/u.test(value) ? value
  : value.split(/\s+/u).map((part) => {
    const token = /^[\d.]+px$/u.test(part) ? cornerFor(parseFloat(part)) : null
    return token ? `var(--radius-${token})` : part
  }).join(' ')

const TIME = /(?<![\w.-])(\d*\.?\d+)(ms|s)\b/u
// The first time in each part is the length, a second one the delay. A part that already uses a variable is done.
const times = (value) => value.split(/,(?![^(]*\))/u).map((part) => {
  const time = TIME.exec(part)
  if (!time || /var\(--(?:dur|motion)/u.test(part.slice(0, time.index)) || /\binfinite\b/u.test(part)) return part
  const token = durationFor(Number(time[1]) * (time[2] === 's' ? 1000 : 1))
  return token ? `${part.slice(0, time.index)}var(--dur-${token})${part.slice(time.index + time[0].length)}` : part
}).join(',')

const END = String.raw`(?=\s*(?:!important\s*)?(?:[;}]|$))`
const CORNER = new RegExp(String.raw`(border(?:-(?:top|bottom)-(?:left|right))?-radius:\s*)([^;}\x60"']+?)${END}`, 'gu')
const LAYER = new RegExp(String.raw`(z-index:\s*)(\d+)${END}`, 'gu')
const MOTION = /((?:transition|animation)(?:-duration)?:\s*)([^;}`]+)/gu

export const shared = (line) => /^\s*--[\w-]+\s*:/u.test(line) || line.includes('token-ok') ? line : line
  .replace(CORNER, (_, head, value) => head + corners(value))
  .replace(LAYER, (all, head, value) => layers.has(Number(value)) ? `${head}var(--layer-${layers.get(Number(value))})` : all)
  .replace(MOTION, (_, head, value) => head + times(value))

/** Values that stay loose after the shared ones are in: they need an entry in the list of known exceptions. */
const loose = (line) => {
  if (/^\s*--[\w-]+\s*:/u.test(line) || line.includes('token-ok')) return []
  const found = []
  for (const [, , value] of line.matchAll(CORNER)) {
    if (value.replace(/var\([^)]*\)/gu, '').match(/[\d.]+px/gu)?.some((px) => parseFloat(px) > 2)) found.push(`border-radius: ${value}`)
  }
  for (const [, , value] of line.matchAll(LAYER)) if (Number(value) >= 20) found.push(`z-index: ${value}`)
  return found
}

// The rules themselves, on made-up lines.
assert.equal(shared('.a { border-radius: 7px 7px 0 0; z-index: 3; }'), '.a { border-radius: var(--radius-md) var(--radius-md) 0 0; z-index: 3; }')
assert.equal(shared('.a { transition: opacity .15s ease .3s, color 120ms; }'), '.a { transition: opacity var(--dur-2) ease .3s, color var(--dur-1); }')
assert.equal(shared('.a { animation: spin .2s linear infinite; }'), '.a { animation: spin .2s linear infinite; }')
assert.equal(shared('.a { z-index: 400 !important }'), '.a { z-index: var(--layer-toast) !important }')
assert.equal(shared('  --radius-md: 8px;'), '  --radius-md: 8px;')

const files = []
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path)
    else if (/\.(?:css|tsx)$/u.test(entry.name)) files.push(path)
  }
}
walk(join(root, 'src'))

const known = update ? {} : JSON.parse(readFileSync(knownPath, 'utf8'))
const counts = {}
const problems = []
let changed = 0
for (const path of files) {
  const file = relative(root, path)
  const text = readFileSync(path, 'utf8')
  const lines = text.split('\n').map((line, index) => {
    const next = shared(line)
    if (next !== line) {
      changed += 1
      if (!fix) problems.push(`${file}:${index + 1}  use the shared value:\n    ${next.trim().slice(0, 220)}`)
    }
    for (const value of loose(next)) {
      const key = `${file}::${value}`
      counts[key] = (counts[key] ?? 0) + 1
      if (!update && counts[key] > (known[key] ?? 0)) problems.push(`${file}:${index + 1}  ${value} is not a shared value`)
    }
    return next
  })
  if (fix && lines.join('\n') !== text) writeFileSync(path, lines.join('\n'))
}

for (const match of files.map((path) => readFileSync(path, 'utf8')).join('\n').matchAll(/var\(--((?:layer|radius|dur)-[\w-]+)/gu)) {
  if (!new RegExp(`^\\s*--${match[1]}:`, 'mu').test(styles)) problems.push(`--${match[1]} is used but not defined in src/styles.css`)
}

if (update) writeFileSync(knownPath, `${JSON.stringify(Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a < b ? -1 : 1)), null, 1)}\n`)
if (fix) console.log(`${changed} lines now use the shared values`)
if (problems.length) {
  console.error(problems.slice(0, 60).join('\n'))
  console.error(`\n${problems.length} loose values. "node scripts/check-style-tokens.mjs --fix" puts the shared ones in; see the top of this file.`)
  process.exit(1)
}
console.log(`Shared corners, layers and animation lengths: ${files.length} files, ${layers.size} layers, ${Object.keys(counts).length} known exceptions`)

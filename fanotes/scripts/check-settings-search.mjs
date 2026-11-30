// Every settings row/toggle label shown on the settings pages must be reachable through the settings search
// (SETTINGS_SEARCH_ITEMS in SettingsModal.tsx): searching for the label's words has to find an entry. Static check.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = fs.readFileSync(path.join(root, 'src/components/SettingsModal.tsx'), 'utf8')
const normalizeSource = source.match(/const normalizeSearch = \(value: string\) => value([\s\S]*?)\n\n/u)?.[1] ?? ''
if (!normalizeSource) throw new Error('normalizeSearch not found in SettingsModal.tsx')
// eslint-disable-next-line no-new-func
const normalizeSearch = new Function('value', `return value${normalizeSource}`)

const block = source.slice(source.indexOf('const SETTINGS_SEARCH_ITEMS'), source.indexOf('\n]\n', source.indexOf('const SETTINGS_SEARCH_ITEMS')))
const items = [...block.matchAll(/\{ label: '((?:[^'\\]|\\.)*)', detail: '((?:[^'\\]|\\.)*)'.*?keywords: '((?:[^'\\]|\\.)*)' \}/gu)]
  .map((m) => normalizeSearch(`${m[1]} ${m[2]} ${m[3]}`))
if (items.length < 40) throw new Error(`parsed only ${items.length} search items`)

const labels = new Set()
for (const m of source.matchAll(/<SettingRow title="([^"]+)"/gu)) labels.add(m[1])
for (const m of source.matchAll(/<Toggle label="([^"]+)"/gu)) labels.add(m[1])
for (const m of source.matchAll(/role="switch"[^>]*aria-label="([^"]+)"/gu)) labels.add(m[1])

const reachable = (label) => {
  const terms = normalizeSearch(label).split(/\s+/u).filter(Boolean)
  return terms.length > 0 && items.some((haystack) => terms.every((term) => haystack.includes(term)))
}
const missing = [...labels].filter((label) => !reachable(label))
if (missing.length) {
  console.error(`settings-search: ${missing.length} label(s) not reachable by search (add an entry or keywords to SETTINGS_SEARCH_ITEMS):\n  ${missing.join('\n  ')}`)
  process.exit(1)
}
console.log(`settings-search: ok (${labels.size} labels, ${items.length} search entries)`)

// What differs between two versions of a .fanote, for the message of a check that expected none: entries, manifest
// fields, and for famd entries the payload fields. Names, sizes and short values only.
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const store = require('../../electron/fanote-store.cjs')
const famd = require('../../electron/famd.cjs')

const short = (value) => (value === undefined ? 'none' : String(JSON.stringify(value)).slice(0, 60))
const digest = (data) => (data ? `${data.length} B ${createHash('sha256').update(data).digest('hex').slice(0, 8)}` : 'none')
const changed = (before, after, name) => [...new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])]
  .filter((key) => JSON.stringify(before?.[key]) !== JSON.stringify(after?.[key]))
  .flatMap((key) => (key === 'ink' && before?.ink && after?.ink ? changed(before.ink, after.ink, `${name}.ink`)
    : [`${name}.${key} ${key === 'pageStats' ? 'differs' : `${short(before?.[key])} -> ${short(after?.[key])}`}`]))

/** `before` and `after`: the bytes of the archive. An empty string when they are the same. */
export const archiveDiff = async (before, after) => {
  if (Buffer.compare(Buffer.from(before), Buffer.from(after)) === 0) return ''
  const [left, right] = await Promise.all([before, after].map(async (bytes) => {
    const archive = await store.core.openFanote(new Uint8Array(bytes))
    return { manifest: archive.manifest, entries: await archive.readAll() }
  }))
  const lines = []
  for (const name of new Set([...left.entries.keys(), ...right.entries.keys()])) {
    const [was, is] = [left.entries.get(name), right.entries.get(name)]
    if (digest(was) === digest(is)) continue
    if (!was || !is || !name.endsWith('.famd')) { lines.push(`${name} ${digest(was)} -> ${digest(is)}`); continue }
    const [from, to] = [was, is].map((data) => famd.parseFamd(new TextDecoder().decode(data)))
    if (from.markdown !== to.markdown) lines.push(`${name}: the Markdown differs`)
    lines.push(...changed(from.payload, to.payload, name))
  }
  const { entries: _before, ...from } = left.manifest
  const { entries: _after, ...to } = right.manifest
  return [...lines, ...changed(from, to, 'manifest')].join('; ') || 'only the zip container differs'
}

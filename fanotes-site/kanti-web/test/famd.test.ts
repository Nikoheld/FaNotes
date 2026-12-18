import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { readFamd, stripPayload } from '../src/lib/famd'

// The shared .famd outcomes: the desktop (famd-format.test.cjs) and Android (FamdSharedOutcomesTest) suites read the
// same files, so the web reader cuts the note text and finds the drawing exactly where the apps do.
const dir = fileURLToPath(new URL('../../../android/core/src/test/resources/famd/shared/', import.meta.url))
type Outcome = { outcome: 'payload' | 'damaged' | 'text'; markdown: string }
const files = (JSON.parse(readFileSync(`${dir}outcomes.json`, 'utf8')) as { files: Record<string, Outcome> }).files

describe('famd shared outcomes', () => {
  it('lists the fixtures', () => { expect(Object.keys(files).length).toBeGreaterThanOrEqual(40) })

  for (const [name, expected] of Object.entries(files)) {
    it(`${name} reads as ${expected.outcome}`, () => {
      const source = readFileSync(`${dir}${name}`, 'utf8')
      expect(stripPayload(source)).toBe(expected.markdown)
      const read = readFamd(source)
      expect(read.markdown).toBe(expected.markdown)
      // A damaged or text note never shows a drawing; a good one always does.
      if (expected.outcome === 'payload') expect(read.payload).not.toBeNull()
      else expect(read.payload).toBeNull()
    })
  }
})

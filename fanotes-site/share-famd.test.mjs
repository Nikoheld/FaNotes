import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import test from 'node:test'

// The share page reads a note's text with the same header rules as desktop, Android and Kanti+ web:
// the shared .famd fixtures hold all four to the same answers. The reader is a classic browser script,
// so it runs here the way the page loads it.
const fixtures = new URL('../android/core/src/test/resources/famd/shared/', import.meta.url)
const sandbox = { TextEncoder }
sandbox.window = sandbox
runInNewContext(readFileSync(new URL('./public/share/share-famd.js', import.meta.url), 'utf8'), sandbox)
const { readFamd } = sandbox.FANOTES_SHARE_FAMD
const files = JSON.parse(readFileSync(new URL('outcomes.json', fixtures), 'utf8')).files

test('lists the shared fixtures', () => { assert.ok(Object.keys(files).length >= 40) })

for (const [name, expected] of Object.entries(files)) {
  test(`share reader: ${name} reads as ${expected.outcome}`, () => {
    const read = readFamd(readFileSync(new URL(name, fixtures), 'utf8'))
    assert.equal(read.markdown, expected.markdown)
    // Only a damaged payload is flagged; a good one or plain text is not.
    assert.equal(read.damaged, expected.outcome === 'damaged')
  })
}

test('the app ships the same share reader and page as the site', () => {
  for (const file of ['share-famd.js', 'share.js', 'index.html']) {
    assert.equal(readFileSync(new URL(`../fanotes/public/share/${file}`, import.meta.url), 'utf8'), readFileSync(new URL(`./public/share/${file}`, import.meta.url), 'utf8'), file)
  }
})

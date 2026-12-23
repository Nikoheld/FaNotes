// A save of a note while its file is being renamed or moved used to bring the file back under its old name (an autosave of
// what somebody else typed into a shared note). Saves and renames of one note wait for each other; other notes do not wait.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { noFileWatcher } from './lib/vite-no-watch.mjs'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({ root: appRoot, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false }, optimizeDeps: { noDiscovery: true }, plugins: [noFileWatcher()] })
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })
try {
  const { PlaceChanges } = await vite.ssrLoadModule('/src/lib/placeChanges.ts')
  const places = new PlaceChanges()
  const order = []

  // A save has begun: the rename waits for it. A failed one ends the wait too.
  const begun = places.saving('Bio/X.md', sleep(60).then(() => { order.push('saved') }))
  const failing = places.saving('Bio/X.md', sleep(20).then(() => { throw new Error('full') })).catch(() => { order.push('failed') })
  const end = await places.begin('Bio/X.md', 5_000)
  order.push('renaming')
  await Promise.all([begun, failing])
  assert.deepEqual(order, ['failed', 'saved', 'renaming'])

  // A save that begins now waits until the rename has ended; code that follows `end()` directly runs first.
  const change = places.of('Bio/X.md')
  assert.ok(change, 'the rename is known')
  assert.equal(places.of('Bio/X.md.md') ?? places.of('Bio/Y.md') ?? places.of('Bio'), undefined, 'other entries do not wait')
  const late = change.then(() => { order.push('late save') })
  await sleep(10)
  end()
  order.push('paths changed')
  await late
  assert.deepEqual(order.slice(3), ['paths changed', 'late save'])
  assert.equal(places.of('Bio/X.md'), undefined)

  // A folder: the notes in it wait. A save that hangs does not hold the rename for ever, and other notes do not hold it at all.
  void places.saving('Chemie/Z.md', new Promise(() => {}))
  let at = Date.now()
  const endFolder = await places.begin('Bio', 5_000)
  assert.ok(Date.now() - at < 1_000)
  assert.ok(places.of('Bio/X.md'))
  endFolder()
  at = Date.now()
  ;(await places.begin('Chemie', 100))()
  assert.ok(Date.now() - at < 2_000)
  assert.equal(places.of('Chemie/Z.md'), undefined)

  // Every save goes through it, and both ways an entry gets another place do.
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.equal(app.match(/window\.fanotes\.(?:renameEntry|moveEntry)\(/gu).length, app.match(/placeChangesRef\.current\.begin\(/gu)?.length, 'every rename and move waits for the saves')
  assert.equal(app.match(/trackActivity\('save', saveContentUntracked\(/gu).length, 1)
  assert.match(app, /placeChangesRef\.current\.saving\(path, trackActivity\('save', saveContentUntracked\(/u)
  console.log('place changes: ok')
} finally {
  await vite.close()
}
process.exit(0)

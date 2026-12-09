// The list of public share links (settings, share.ts rememberShare) keeps each link's owner key; without it a link
// cannot be stopped from the app. The list is capped, but only stopped links may fall off: a live link never loses its key.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { rememberShare, markShareStopped, emptyShareDirectory } = await vite.ssrLoadModule('/src/lib/sync/share.ts')
  const record = (id, stopped = false) => ({ id, link: `https://x/${id}`, title: id, rootPath: '', mode: 'copy', kind: 'note', createdAt: '', stopped, ownerKey: `key-${id}`.padEnd(32, 'k') })
  let directory = emptyShareDirectory()
  for (let index = 0; index < 40; index += 1) directory = rememberShare(directory, record(`live${index}`))
  assert.equal(directory.shares.length, 40, 'every live link stays, past the cap')
  assert.ok(directory.shares.every((share) => share.ownerKey), 'every live link keeps its owner key')
  assert.equal(directory.shares[0].id, 'live39', 'newest first')
  for (let index = 0; index < 35; index += 1) directory = markShareStopped(directory, `live${index}`)
  directory = rememberShare(directory, record('fresh'))
  const live = directory.shares.filter((share) => !share.stopped)
  assert.deepEqual(live.map((share) => share.id).sort(), ['fresh', 'live35', 'live36', 'live37', 'live38', 'live39'].sort(), 'live links all stay')
  assert.ok(directory.shares.length <= 30, `stopped links fill the cap only (got ${directory.shares.length})`)
  assert.equal(directory.shares.filter((share) => share.stopped).length, 24, 'the newest stopped links stay')
  assert.equal(directory.shares[1].id, 'live39', 'order is kept')
  let small = emptyShareDirectory()
  small = rememberShare(small, record('a'))
  small = rememberShare(small, record('b'))
  small = rememberShare(small, record('a'))
  assert.deepEqual(small.shares.map((share) => share.id), ['a', 'b'], 'a link is listed once, newest first')
  // Settings refetch the editor names of open edit shares; a failed read (null) must not clear the saved names.
  const { fetchedEditorNames } = await vite.ssrLoadModule('/src/lib/sync/shareEdit.ts')
  assert.equal(fetchedEditorNames(null), null, 'a failed read keeps the saved names')
  assert.equal(fetchedEditorNames(undefined), null)
  assert.equal(fetchedEditorNames({}), null, 'an answer without a list is not "nobody"')
  assert.deepEqual(fetchedEditorNames({ editors: ['Ada'] }), ['Ada'])
  assert.deepEqual(fetchedEditorNames({ editors: [] }), [], 'an empty list from the server clears the names')
  console.log('check-sync-share-directory: ok')
} finally {
  await vite.close()
}
process.exit(0)

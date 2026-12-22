// After a failed trash or a half made duplicate, the window may record a delete for the server only for an entry that is
// certainly gone, and only for the vault it asked about (src/lib/goneEntry.ts).
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({ root, configFile: false, logLevel: 'silent', server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
try {
  const { certainlyGone, trashLeftover } = await vite.ssrLoadModule('/src/lib/goneEntry.ts')
  const yes = async () => true
  const no = async () => false
  const fails = async () => { throw new Error('refused') }

  assert.equal(await certainlyGone('a', yes, () => true), true)
  assert.equal(await certainlyGone('a', no, () => true), false, 'there or out of reach: no delete')
  assert.equal(await certainlyGone('a', fails, () => true), false, 'no answer: no delete')

  // The vault is switched while main answers: the check is made after the answer, not before the question.
  let vault = 1
  const switching = async () => { await null; vault = 2; return true }
  assert.equal(await certainlyGone('a', switching, () => vault === 1), false)

  // Half made duplicate.
  assert.equal(await trashLeftover('copy', { trashEntry: yes, entryMissing: no }, () => true), true, 'trashed: record it')
  assert.equal(await trashLeftover('copy', { trashEntry: fails, entryMissing: no }, () => true), false, 'the copy still exists: no delete')
  assert.equal(await trashLeftover('copy', { trashEntry: fails, entryMissing: yes }, () => true), true, 'refused, yet certainly gone')
  assert.equal(await trashLeftover('copy', { trashEntry: yes, entryMissing: no }, () => false), false, 'another vault: no delete')
  console.log('gone entry: ok')
} finally {
  await vite.close()
}

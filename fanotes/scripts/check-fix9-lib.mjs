// Pure regression checks for the beta8 "lib" low-severity fixes (no Electron): too-long selections, `$` patterns in
// text-box formatting, live channel seed retry, emptied live text box, joinRuns seams, replace-all / autosave guards,
// comment resolve merge and the live share refresh.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import * as Y from 'yjs'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const load = (path) => vite.ssrLoadModule(path)
try {
  // 61: a selection over the edit limit is refused instead of being cut (the tail would show as a removed hunk).
  const flow = await load('/src/lib/aiActions/flow.ts')
  const actions = await load('/src/lib/aiActions/actions.ts')
  const fix = (actions.ACTIONS ?? actions.AI_ACTIONS ?? Object.values(actions).find(Array.isArray)).find((item) => item.id === 'fix')
  const base = { source: 'note', editable: true, scope: 'selection', title: 'T', def: fix }
  assert.equal(flow.prepareRun({ ...base, text: 'x'.repeat(flow.MAX_EDIT_CHARS + 1) }).error, 'too-long', '61: long selection refused')
  assert.equal(flow.prepareRun({ ...base, text: 'x'.repeat(flow.MAX_EDIT_CHARS) }).error, undefined, '61: selection at the limit is fine')

  // 62: `$` sequences in the selection survive being wrapped.
  const format = await load('/src/lib/noteTextFieldFormat.ts')
  const math = '$$\nx^2\n$$'
  assert.equal(format.formatTextFieldText(math, 0, math.length, 'codeBlock').text, `\n\`\`\`\n${math}\n\`\`\`\n`, '62: $$ kept')
  for (const sel of ["a $& b", "a $' b", '$`x']) assert.ok(format.formatTextFieldText(sel, 0, sel.length, 'codeBlock').text.includes(sel), `62: ${sel}`)

  // 66: joinRuns merges only identical marker runs.
  const { joinRuns } = await load('/src/lib/markdownRuns.ts')
  assert.equal(joinRuns(['*a*', '**b**']), '*a***b**', '66: italic then bold')
  assert.equal(joinRuns(['*a*', '***b***']), '*a****b***', '66: italic then bold-italic')
  assert.equal(joinRuns(['**a**', '**b**']), '**ab**')
  assert.equal(joinRuns(['*a*', '*b*']), '*ab*')
  assert.equal(joinRuns(['~~a~~', '~~b~~']), '~~ab~~')

  // 69 + 72: writing editor guards.
  const guards = await load('/src/writing/saveGuards.ts')
  assert.equal(await guards.snapshotsSucceeded([async () => 1, async () => { throw new Error('disk full') }]), false, '69: failed snapshot')
  assert.equal(await guards.snapshotsSucceeded([async () => 1]), true)
  assert.equal(await guards.snapshotsSucceeded([]), true)
  assert.equal(guards.journalAfterSave(true, () => 'J'), 'J', '72: typing during the save keeps the journal')
  assert.equal(guards.journalAfterSave(false, () => 'J'), null)

  // 70: a resolved comment is not reverted by an untouched copy.
  const sync = await load('/src/writing/syncMerge.ts')
  const para = (text, v) => ({ id: 'para000001', key: 'a0', v: { laptop: v }, style: 'body', runs: [{ text }] })
  const scene = (p, comments) => ({ format: 'fanotes-story-scene-v1', id: 'scene000001', paragraphs: [p], comments })
  const open = { id: 'cm00000001', author: 'F', at: '2026-11-15', text: 'Gut' }
  for (const [l, r] of [[{ ...open, resolved: true }, open], [open, { ...open, resolved: true }]]) {
    const out = sync.mergeSceneVersions(scene(para('a', 1), { cm00000001: l }), scene(para('b', 2), { cm00000001: r }))
    assert.equal(out.scene.comments.cm00000001.resolved, true, '70: resolve kept')
  }
  const edited = sync.mergeSceneVersions(scene(para('a', 1), { cm00000001: { ...open, resolved: true } }), scene(para('a', 1), { cm00000001: { ...open, text: 'Zusatz' } }))
  assert.equal(edited.scene.comments.cm00000001.text, 'Zusatz', '70: a real edit still decides by the old rule')

  // 71: a missing note does not blank its live page.
  const share = await load('/src/lib/sync/share.ts')
  const sent = []
  const port = { exchange: async (req) => { sent.push(req); return { status: 200, body: '{}' } } }
  const directory = { shares: [{ id: 'abcdefabcdef', mode: 'live', rootPath: 'Gone.md', ownerKey: 'k', vaultId: 'a'.repeat(32), stopped: false }] }
  await share.refreshLiveShares({ entries: [{ path: 'Other.md', kind: 'file', content: 'x' }], directory, port, origin: 'https://example.invalid', vaultId: null })
  assert.equal(sent.length, 0, '71: nothing uploaded for a missing note')
  await share.refreshLiveShares({ entries: [{ path: 'Gone.md', kind: 'file', content: 'hello' }], directory, port, origin: 'https://example.invalid', vaultId: null })
  assert.equal(sent.length, 1, '71: a present note is still uploaded')

  // 64: an emptied box stays empty after a remote change and a re-attach.
  const { LiveFields } = await load('/src/lib/collab/liveFields.ts')
  const docA = new Y.Doc()
  const docB = new Y.Doc()
  docA.on('update', (u, o) => { if (o !== 'peer') Y.applyUpdate(docB, u, 'peer') })
  docB.on('update', (u, o) => { if (o !== 'peer') Y.applyUpdate(docA, u, 'peer') })
  const a = new LiveFields(docA, () => undefined)
  a.attach([{ id: 'box1', text: 'abc', updatedAt: 1 }])
  a.push([{ id: 'box1', text: '', updatedAt: 2 }])
  const bRemote = new LiveFields(docB, () => undefined)
  assert.deepEqual(bRemote.current().map((f) => f.text), [''], '64: the clearing reaches the share')
  const fresh = new LiveFields(new Y.Doc(), () => undefined)
  assert.equal(fresh.attach([{ id: 'new', text: '', updatedAt: 1 }]).length, 1)
  fresh.push([{ id: 'new', text: '', updatedAt: 1 }])
  assert.equal(fresh.current().length, 0, '64: a never-filled empty box is still not shared')

  // 63: a failed first send leaves the seed queued for the retry.
  crypto_: {
    const crypto = await load('/src/lib/sync/crypto.ts')
    const { LiveChannel } = await load('/src/lib/collab/liveChannel.ts')
    const keys = await crypto.deriveShareKeys(crypto.newShareKey())
    const sends = []
    let failInit = true
    const port2 = {
      async send(body) {
        sends.push(body)
        if (body.k === 'i' && failInit) { throw Object.assign(new Error('boom'), { status: 500 }) }
        return { q: sends.length, seq: sends.length }
      },
      async fetch() { return { seq: 0, snapshot: null, updates: [] } },
    }
    const live = new LiveChannel({ port: port2, keys, channel: 'c1', deviceId: 'a', canWrite: true })
    const opened = await live.open('hello', false)
    assert.equal(opened.ok, true)
    assert.equal(live.hasUnsent, true, '63: the seed is queued after a failed initial send')
    failInit = false
    await live.flush()
    const carried = sends.filter((s) => s.k === 'u')
    assert.ok(carried.length >= 1, '63: the seed goes out as an update')
    const check = new Y.Doc()
    for (const s of carried) Y.applyUpdate(check, await crypto.decryptBytes(keys, 'live:c1:u', crypto.fromBase64(s.d)))
    assert.equal(check.getText('text').toString(), 'hello', '63: the server can rebuild the seed text')
    await live.close()
    break crypto_
  }
  console.log('check-fix9-lib: ok')
} finally {
  await vite.close()
}

// Toolbar profiles (src/lib/toolbar): the registry, profile resolution (nearest assigned ancestor), the diff storage
// that survives app updates, unknown ids, folder renames and moves (renderer and main process), lazy clean-up and the
// metadata merge of `.fanotes/toolbar.json` (also covered by the shared vectors: scripts/meta-merge-vectors.mjs).
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const require = createRequire(import.meta.url)
const appRoot = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, watch: null } })
const profiles = await vite.ssrLoadModule('/src/lib/toolbar/profiles.ts')
const registry = await vite.ssrLoadModule('/src/lib/toolbar/registry.ts')
const merge = await vite.ssrLoadModule('/src/lib/sync/metaMerge.ts')
const main = require('../electron/toolbar-profiles.cjs')

let passed = 0
const test = (name, run) => {
  try { run(); passed += 1 } catch (error) { console.error(`FAIL ${name}`); throw error }
}
const NOW = new Date('2026-12-03T10:00:00.000Z')

test('registry: ids are unique per surface and every item can live somewhere', () => {
  for (const surface of registry.TOOLBAR_SURFACES) {
    const ids = surface.items.map((item) => item.id)
    assert.equal(new Set(ids).size, ids.length, `${surface.id} has duplicate ids`)
    for (const item of surface.items) assert.ok(item.placement === 'hidden' || registry.toolbarItemAllowed(item).includes(item.placement), `${surface.id}.${item.id} default not allowed`)
  }
  assert.deepEqual(registry.TOOLBAR_SURFACES.map((surface) => surface.id).sort(), ['format', 'ink', 'main', 'pdf'])
})

test('default layout: registry order, default placement', () => {
  const format = profiles.defaultSurface('format')
  assert.equal(format.bar[0], 'heading')
  assert.ok(format.bar.includes('quote') && !format.bar.includes('subscript'))
  assert.ok(format.more.includes('subscript') && format.more.includes('table'))
  assert.deepEqual(format.hidden, [])
  const main = profiles.defaultSurface('main')
  assert.ok(main.bar.includes('ai') && main.more.includes('history'))
})

test('profile for a path: nearest assigned ancestor wins, default otherwise', () => {
  let doc = { version: 1 }
  const created = profiles.createProfile(doc, 'Mathe', undefined, 'pm', NOW)
  doc = created.doc
  doc = profiles.createProfile(doc, 'Sprachen', undefined, 'ps', NOW).doc
  doc = profiles.assignFolder(doc, 'Schule', 'pm', NOW)
  doc = profiles.assignFolder(doc, 'Schule/Sprachen/Franz', 'ps', NOW)
  assert.equal(profiles.profileForPath(doc, 'Notiz.md').id, 'default')
  assert.equal(profiles.profileForPath(doc, 'Schule/a.md').id, 'pm')
  assert.equal(profiles.profileForPath(doc, 'Schule/Sprachen/b.md').id, 'pm')
  assert.equal(profiles.profileForPath(doc, 'Schule/Sprachen/Franz/c/d/e.md').id, 'ps')
  assert.equal(profiles.profileForPath(doc, 'Schule/Sprachen/Franz/c/d/e.md').folder, 'Schule/Sprachen/Franz')
  assert.equal(profiles.profileForPath(doc, 'Schule/Sprachen/Franz', { includeSelf: true }).id, 'ps')
  assert.equal(profiles.profileForPath(doc, 'Schule/Sprachen/Franz').id, 'pm')
  assert.equal(profiles.profileForPath(doc, 'SchuleX/a.md').id, 'default', 'a folder name prefix is not an ancestor')
  doc = profiles.assignFolder(doc, 'Schule/Frei', profiles.DEFAULT_PROFILE_ID, NOW)
  assert.equal(profiles.profileForPath(doc, 'Schule/Frei/a.md').id, 'default', 'an explicit default breaks out of an inherited profile')
  doc = profiles.assignFolder(doc, 'Schule/Sprachen/Franz', null, NOW)
  assert.equal(profiles.profileForPath(doc, 'Schule/Sprachen/Franz/c.md').id, 'pm', 'inheriting again')
  doc = profiles.deleteProfile(doc, 'pm')
  assert.equal(profiles.profileForPath(doc, 'Schule/a.md').id, 'default', 'deleting a profile frees its folders')
  assert.equal(Object.keys(doc.folders).includes('Schule'), false)
  // An assignment that points to a missing profile (synced before the profile) is skipped.
  assert.equal(profiles.profileForPath({ version: 1, folders: { A: { profile: 'zz' } } }, 'A/x.md').id, 'default')
})

test('diff storage: only differences from the default', () => {
  const surface = 'format'
  let state = profiles.stateOf(profiles.defaultSurface(surface))
  assert.deepEqual(profiles.diffFromLayout(surface, state), {}, 'the default layout stores nothing')
  state = profiles.moveLayoutItem(surface, state, 'strike', 'hidden', null, true)
  state = profiles.moveLayoutItem(surface, state, 'quote', 'more', null, true)
  assert.deepEqual(profiles.diffFromLayout(surface, state), { hidden: ['strike'], more: ['quote'] }, 'a change of place alone stores no order')
  state = profiles.moveLayoutItem(surface, state, 'strike', 'bar', null, true)
  assert.equal(profiles.diffFromLayout(surface, state).hidden, undefined, 'showing it again leaves no trace')
  state = profiles.moveLayoutItem(surface, state, 'strike', 'hidden', null, true)
  state = profiles.moveLayoutItem(surface, state, 'subscript', 'bar', 'bold')
  state = profiles.moveLayoutItem(surface, state, 'link', 'bar', 'heading')
  const diff = profiles.diffFromLayout(surface, state)
  assert.deepEqual(diff.hidden, ['strike'])
  assert.deepEqual(diff.more, ['quote'])
  assert.deepEqual(diff.bar, ['subscript'])
  assert.ok(Array.isArray(diff.order))
  const back = profiles.resolveSurface(surface, diff)
  assert.deepEqual(back.bar.slice(0, 4), ['link', 'heading', 'subscript', 'bold'])
  assert.ok(back.hidden.includes('strike') && back.more.includes('quote') && !back.bar.includes('strike'))
  assert.deepEqual(profiles.diffFromLayout(surface, profiles.stateOf(back), diff), diff, 'resolve and diff round-trip')
})

test('items that cannot live in a place are refused', () => {
  const state = profiles.stateOf(profiles.defaultSurface('format'))
  assert.equal(profiles.moveLayoutItem('format', state, 'table', 'bar'), state, 'the table grid has no bar form')
  const main = profiles.stateOf(profiles.defaultSurface('main'))
  assert.equal(profiles.moveLayoutItem('main', main, 'tags', 'more'), main)
  assert.equal(profiles.moveLayoutItem('main', main, 'tags', 'hidden').placement.tags, 'hidden')
  // A hand-edited file that puts such an item there anyway falls back to an allowed place.
  assert.equal(profiles.resolveSurface('format', { bar: ['table'] }).placement.table, 'more')
})

test('nudge moves an item inside its group', () => {
  const state = profiles.stateOf(profiles.defaultSurface('format'))
  const next = profiles.nudgeLayoutItem(state, 'italic', -1)
  assert.deepEqual(profiles.resolveSurface('format', profiles.diffFromLayout('format', next)).bar.slice(0, 3), ['heading', 'italic', 'bold'])
  assert.equal(profiles.nudgeLayoutItem(state, 'heading', -1), state)
})

test('new items of a later version appear at their default place, hidden ones stay hidden', () => {
  // The user's profile was written when the surface had fewer items: simulate with an order that lacks some ids.
  const diff = { order: ['bold', 'heading', 'italic'], hidden: ['strike'] }
  const resolved = profiles.resolveSurface('format', diff)
  assert.deepEqual(resolved.order.slice(0, 5), ['bold', 'heading', 'italic', 'underline', 'strike'], 'missing items sit after their default predecessor')
  assert.ok(resolved.hidden.includes('strike') && !resolved.bar.includes('strike'))
  assert.equal(resolved.order.length, registry.toolbarSurface('format').items.length)
  // A new item has never been hidden: it shows up where it belongs even when the user hid its neighbours.
  const withNeighboursHidden = profiles.resolveSurface('pdf', { hidden: ['search', 'thumbs'], order: ['search', 'thumbs'] })
  assert.ok(withNeighboursHidden.bar.includes('sidePages') && withNeighboursHidden.bar.includes('markSelection'))
  // Items that are hidden by default stay hidden, and showing one is stored as a difference.
  assert.deepEqual(profiles.defaultSurface('pdf').hidden, ['fitWidth', 'fitPage'])
  const shown = profiles.moveLayoutItem('pdf', profiles.stateOf(profiles.defaultSurface('pdf')), 'fitWidth', 'bar', null, true)
  assert.deepEqual(profiles.diffFromLayout('pdf', shown), { bar: ['fitWidth'] })
  assert.ok(profiles.resolveSurface('pdf', { bar: ['fitWidth'] }).bar.includes('fitWidth'))
})

test('unknown ids and surfaces are kept and ignored', () => {
  const raw = { version: 1, default: { surfaces: { format: { order: ['future', 'bold'], hidden: ['future2', 'strike'], bar: ['future3'] }, hologram: { hidden: ['x'] } } }, folders: { A: { profile: 'default' } } }
  const doc = profiles.normalizeToolbarDoc(JSON.parse(JSON.stringify(raw)))
  const resolved = profiles.resolveSurface('format', doc.default.surfaces.format)
  assert.ok(!resolved.order.includes('future') && resolved.hidden.join() === 'strike')
  // Saving a layout keeps the ids this build does not know.
  const state = profiles.moveLayoutItem('format', profiles.stateOf(resolved), 'bold', 'hidden')
  const diff = profiles.diffFromLayout('format', state, doc.default.surfaces.format)
  assert.ok(diff.order.includes('future') && diff.hidden.includes('future2') && diff.bar.includes('future3'))
  assert.deepEqual(profiles.normalizeToolbarDoc(raw).default.surfaces.hologram, { hidden: ['x'] }, 'an unknown surface survives a round trip')
  // Garbage is dropped, not thrown.
  assert.deepEqual(profiles.normalizeToolbarDoc('nope'), { version: 1 })
  assert.deepEqual(profiles.normalizeToolbarDoc({ profiles: { default: { name: 'x' }, ok: { name: 'y' }, bad: 3 }, folders: { A: 5, B: { profile: 'ok' } } }), { version: 1, profiles: { ok: { name: 'y' } }, folders: { B: { profile: 'ok' } } })
})

test('set, reset and create from the current layout', () => {
  let doc = profiles.setProfileSurface({ version: 1 }, 'default', 'pdf', { hidden: ['rotate'] }, NOW)
  assert.deepEqual(doc.default.surfaces.pdf, { hidden: ['rotate'] })
  const made = profiles.createProfile(doc, '  Mathe  ', doc.default, 'pm', NOW)
  assert.equal(made.doc.profiles.pm.name, 'Mathe')
  assert.deepEqual(made.doc.profiles.pm.surfaces.pdf, { hidden: ['rotate'] })
  made.doc.profiles.pm.surfaces.pdf.hidden.push('x')
  assert.deepEqual(doc.default.surfaces.pdf.hidden, ['rotate'], 'a copy, not a shared reference')
  doc = profiles.setProfileSurface(made.doc, 'pm', 'pdf', {}, NOW)
  assert.equal(doc.profiles.pm.surfaces.pdf, undefined, 'an empty diff goes back to the default')
  doc = profiles.resetProfile(profiles.setProfileSurface(doc, 'default', 'ink', { hidden: ['laser'] }, NOW), 'default', undefined, NOW)
  assert.deepEqual(doc.default.surfaces, {})
  assert.equal(profiles.renameProfile(doc, 'pm', '  ', NOW), doc)
  assert.equal(profiles.renameProfile(doc, 'pm', 'Mathematik', NOW).profiles.pm.name, 'Mathematik')
})

test('folder rename and move follow in the renderer logic and in the main process', () => {
  const doc = { version: 1, folders: { Schule: { profile: 'a' }, 'Schule/Mathe': { profile: 'b' }, SchuleX: { profile: 'c' }, Anderes: { profile: 'a' } } }
  for (const retarget of [profiles.retargetFolders, main.retargetToolbarFolders]) {
    const renamed = retarget(doc, 'Schule', 'Uni')
    assert.deepEqual(Object.keys(renamed.folders).sort(), ['Anderes', 'SchuleX', 'Uni', 'Uni/Mathe'])
    assert.equal(renamed.folders['Uni/Mathe'].profile, 'b')
    const moved = retarget(doc, 'Schule/Mathe', 'Archiv/2026/Mathe')
    assert.deepEqual(Object.keys(moved.folders).sort(), ['Anderes', 'Archiv/2026/Mathe', 'Schule', 'SchuleX'])
    assert.equal(retarget(doc, 'Nichts', 'Egal'), doc, 'nothing to do returns the same object')
    assert.deepEqual(Object.keys(retarget(doc, 'Schule', null).folders).sort(), ['Anderes', 'SchuleX'])
  }
  assert.deepEqual(main.parseToolbarDocument('{bad'), { version: 1 })
  assert.equal(main.retargetToolbarFolders({ version: 1, extra: 1, folders: { A: { profile: 'p' } } }, 'A', 'B').extra, 1, 'unknown keys pass through')
})

test('lazy clean-up drops assignments of missing folders, but not young ones', () => {
  const old = '2026-01-01T00:00:00.000Z'
  const young = '2026-12-02T00:00:00.000Z'
  const doc = { version: 1, folders: { Weg: { profile: 'a', updatedAt: old }, Da: { profile: 'a', updatedAt: old }, Neu: { profile: 'a', updatedAt: young }, Undatiert: { profile: 'a' } } }
  const pruned = profiles.pruneFolders(doc, (folder) => folder === 'Da', NOW)
  assert.deepEqual(Object.keys(pruned.folders).sort(), ['Da', 'Neu'])
  assert.equal(profiles.pruneFolders(doc, () => true, NOW), doc)
})

const encode = (value) => new TextEncoder().encode(JSON.stringify(value, null, 2))
const decode = (bytes) => JSON.parse(new TextDecoder().decode(bytes))
const tie = { localMtimeMs: 2000, remoteMtimeMs: 1000, localDevice: 'a', remoteDevice: 'b' }

test('metadata merge: .fanotes/toolbar.json is a merge file, two desktops keep both edits', () => {
  assert.equal(merge.metaSyncPolicy('.fanotes/toolbar.json'), 'merge')
  const base = { version: 1, default: { surfaces: { format: { hidden: ['strike'] } } }, folders: { Mathe: { profile: 'p1' } } }
  const local = { version: 1, default: { surfaces: { format: { hidden: ['strike', 'quote'] } } }, folders: { Mathe: { profile: 'p1' } } }
  const remote = { version: 1, default: { surfaces: { format: { hidden: ['strike'] }, pdf: { hidden: ['rotate'] } } }, folders: { Mathe: { profile: 'p1' }, Physik: { profile: 'p2' } } }
  const merged = decode(merge.mergeMetaJson(encode(base), encode(local), encode(remote), tie))
  assert.deepEqual(merged.default.surfaces.format.hidden, ['strike', 'quote'])
  assert.deepEqual(merged.default.surfaces.pdf, { hidden: ['rotate'] })
  assert.deepEqual(Object.keys(merged.folders).sort(), ['Mathe', 'Physik'])
  // The merged file is still a valid document for the app.
  assert.deepEqual(profiles.normalizeToolbarDoc(merged).folders.Physik, { profile: 'p2' })
})

await vite.close()
console.log(`toolbar profiles: ${passed} checks passed`)

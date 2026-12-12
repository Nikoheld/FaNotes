// Toolbar profiles (src/lib/toolbar): the registry, profile resolution (nearest assigned ancestor), the diff storage
// that survives app updates, unknown ids, folder renames and moves (renderer and main process), lazy clean-up and the
// metadata merge of `.fanotes/toolbar.json` (also covered by the shared vectors: scripts/meta-merge-vectors.mjs).
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { noFileWatcher } from './lib/vite-no-watch.mjs'

const require = createRequire(import.meta.url)
const appRoot = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false }, plugins: [noFileWatcher()] })
const profiles = await vite.ssrLoadModule('/src/lib/toolbar/profiles.ts')
const registry = await vite.ssrLoadModule('/src/lib/toolbar/registry.ts')
const subjects = await vite.ssrLoadModule('/src/lib/toolbar/subjects.ts')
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

test('subject names: German and English names, abbreviations, accents, case', () => {
  const id = subjects.subjectProfileIdForFolder
  for (const [name, expected] of [
    ['Mathematik', 'builtin:math'], ['Mathe', 'builtin:math'], ['MATHE', 'builtin:math'], ['math', 'builtin:math'], ['Mathematics', 'builtin:math'], ['M', 'builtin:math'], ['AMAT', 'builtin:math'],
    ['Physik', 'builtin:physics'], ['Physics', 'builtin:physics'], ['Phys', 'builtin:physics'],
    ['Chemie', 'builtin:chemistry'], ['Chem', 'builtin:chemistry'], ['Chemistry', 'builtin:chemistry'],
    ['Biologie', 'builtin:biology'], ['bio', 'builtin:biology'], ['Biology', 'builtin:biology'],
    ['Deutsch', 'builtin:languages'], ['Deu', 'builtin:languages'], ['D', 'builtin:languages'], ['German', 'builtin:languages'], ['Englisch', 'builtin:languages'], ['E', 'builtin:languages'], ['English', 'builtin:languages'],
    ['Französisch', 'builtin:languages'], ['Franzoesisch'.replace('oe', 'ö'), 'builtin:languages'], ['FRANZOSISCH', 'builtin:languages'], ['Franz', 'builtin:languages'], ['F', 'builtin:languages'], ['French', 'builtin:languages'],
    ['Italienisch', 'builtin:languages'], ['Spanisch', 'builtin:languages'], ['Latein', 'builtin:languages'], ['Latin', 'builtin:languages'],
    ['Geschichte', 'builtin:humanities'], ['Gesch', 'builtin:humanities'], ['History', 'builtin:humanities'], ['Geografie', 'builtin:humanities'], ['Geographie', 'builtin:humanities'], ['Geo', 'builtin:humanities'],
    ['Wirtschaft', 'builtin:humanities'], ['Wirtschaft & Recht', 'builtin:humanities'], ['Wirtschaft und Recht', 'builtin:humanities'], ['W&R', 'builtin:humanities'], ['Philosophie', 'builtin:humanities'],
    ['Informatik', 'builtin:computing'], ['Info', 'builtin:computing'], ['Computer Science', 'builtin:computing'],
    ['Bildnerisches Gestalten', 'builtin:arts'], ['BG', 'builtin:arts'], ['Musik', 'builtin:arts'], ['Music', 'builtin:arts'],
    ['Mathe 3a', 'builtin:math'], ['Mathe 2026', 'builtin:math'], ['Mathe 2025/26', 'builtin:math'], ['2026 Physik', 'builtin:physics'], ['Deutsch 10b 2026', 'builtin:languages'], ['05 Deutsch', 'builtin:languages'], ['Bio-2', 'builtin:biology'], ['  Mathe  ', 'builtin:math'], ['Mathe_', 'builtin:math'],
  ]) assert.equal(id(name), expected, name)
})

test('subject names: no false positives on substrings, short codes or other folders', () => {
  const id = subjects.subjectProfileIdForFolder
  for (const name of [
    'Meetings', 'Mathe-Nachhilfe', 'Mathematikum', 'Biografie', 'Biologiebuch', 'Informationen', 'Infos fuer Eltern', 'Deutschland', 'Englischer Garten', 'Ed', 'Mo', 'Dx', 'Fo', 'Em', 'Mathe Klausur', 'Archiv', 'Projekte', 'Persönlich',
    'Geometrisch', 'Chemiker', 'Physiotherapie', 'Musikvideos', 'Art Deco Projekt', 'Bio Markt Einkauf', 'Wirtschaftsprüfung', 'Italien Reise', 'M3U', '2026', '', '   ', '.', 'a/b',
  ]) assert.equal(id(name), null, name)
  // Aliases are unique: no name selects two profiles.
  const seen = new Map()
  for (const profile of subjects.BUILTIN_PROFILES) for (const alias of profile.aliases) {
    assert.equal(subjects.normalizeFolderName(alias), alias, `alias ${alias} is normalized`)
    assert.ok(!seen.has(alias), `alias ${alias} in two profiles`)
    seen.set(alias, profile.id)
  }
})

test('built-in profiles: ids that exist, one slim bar, geometry only where it belongs', () => {
  for (const info of subjects.BUILTIN_PROFILES) {
    const profile = subjects.builtinProfile(info.id)
    assert.ok(info.id.startsWith('builtin:') && profile.name === info.name)
    for (const [surface, spec] of Object.entries(info.surfaces)) {
      const known = new Set(registry.toolbarSurface(surface).items.map((item) => item.id))
      for (const id of [...spec.bar, ...(spec.more ?? [])]) assert.ok(known.has(id), `${info.id}.${surface}: unknown item ${id}`)
      const resolved = profiles.resolveSurface(surface, profile.surfaces[surface])
      assert.deepEqual(resolved.bar.filter((id) => spec.bar.includes(id)), [...spec.bar], `${info.id}.${surface}: listed items sit on the bar in order`)
      assert.ok(resolved.bar.length <= 10, `${info.id}.${surface}: bar of ${resolved.bar.length} items is not slim`)
      assert.deepEqual(resolved.hidden, registry.toolbarSurface(surface).items.filter((item) => item.placement === 'hidden').map((item) => item.id), 'nothing is hidden by a built-in')
    }
  }
  const bar = (id, surface) => profiles.resolveSurface(surface, subjects.builtinProfile(id).surfaces[surface]).bar
  const menu = (id, surface) => profiles.resolveSurface(surface, subjects.builtinProfile(id).surfaces[surface]).more
  assert.ok(bar('builtin:math', 'ink').includes('ruler') && bar('builtin:math', 'ink').includes('setSquare') && bar('builtin:math', 'ink').includes('draw') && !menu('builtin:math', 'ink').includes('draw') && bar('builtin:math', 'format').includes('superscript'))
  assert.ok(menu('builtin:math', 'ink').includes('fill') && menu('builtin:math', 'ink').includes('midpoint'))
  assert.ok(!bar('builtin:languages', 'ink').includes('ruler') && menu('builtin:languages', 'ink').includes('ruler'))
  assert.ok(bar('builtin:languages', 'format').includes('highlight') && !bar('builtin:languages', 'format').includes('superscript'))
  assert.ok(bar('builtin:computing', 'format').includes('codeBlock') && !bar('builtin:math', 'format').includes('codeBlock'))
  assert.ok(bar('builtin:biology', 'ink').includes('draw') && bar('builtin:arts', 'ink').includes('fill'))
  assert.ok(bar('builtin:chemistry', 'format').includes('subscript'))
  // Built-ins never store anything in toolbar.json by themselves.
  assert.deepEqual(profiles.emptyToolbarDoc(), { version: 1 })
})

test('precedence: explicit assignment beats the subject profile beats the default', () => {
  let doc = { version: 1 }
  assert.deepEqual([profiles.profileForPath(doc, 'Mathe/a.md').id, profiles.profileForPath(doc, 'Mathe/a.md').source], ['builtin:math', 'auto'])
  assert.equal(profiles.profileForPath(doc, 'Mathe/a.md').folder, 'Mathe')
  assert.equal(profiles.profileForPath(doc, 'Mathe/Algebra/Tief/a.md').id, 'builtin:math', 'everything inside the subject folder')
  assert.deepEqual([profiles.profileForPath(doc, 'Notiz.md').id, profiles.profileForPath(doc, 'Notiz.md').source], ['default', 'default'], 'a note at the root')
  assert.equal(profiles.profileForPath(doc, 'Projekte/Mathe/a.md').id, 'default', 'only TOP-LEVEL folders are subjects')
  assert.equal(profiles.profileForPath(doc, 'Meetings/a.md').id, 'default')
  assert.equal(profiles.profileForPath(doc, 'Mathe', { includeSelf: true }).id, 'builtin:math', 'the folder itself')
  assert.equal(profiles.profileForPath(doc, 'Mathe/a.md', { auto: false }).id, 'default', 'the web build skips the subject step')
  // A user profile on the folder or an ancestor wins.
  doc = profiles.createProfile(doc, 'Meins', undefined, 'pm', NOW).doc
  const own = profiles.assignFolder(doc, 'Mathe', 'pm', NOW)
  assert.deepEqual([profiles.profileForPath(own, 'Mathe/a.md').id, profiles.profileForPath(own, 'Mathe/a.md').source], ['pm', 'explicit'])
  const sub = profiles.assignFolder(doc, 'Mathe/Algebra', 'pm', NOW)
  assert.equal(profiles.profileForPath(sub, 'Mathe/a.md').id, 'builtin:math', 'an assignment deeper down only covers its folder')
  assert.equal(profiles.profileForPath(sub, 'Mathe/Algebra/b.md').id, 'pm', 'the nearest assignment wins over the subject of the top folder')
  const standard = profiles.assignFolder(doc, 'Mathe', profiles.DEFAULT_PROFILE_ID, NOW)
  assert.deepEqual([profiles.profileForPath(standard, 'Mathe/a.md').id, profiles.profileForPath(standard, 'Mathe/a.md').source], ['default', 'explicit'], 'an explicit Standard turns the automatic profile off for that folder')
  const other = profiles.assignFolder(doc, 'Mathe', 'builtin:physics', NOW)
  assert.equal(profiles.profileForPath(other, 'Mathe/a.md').id, 'builtin:physics', 'any built-in can be assigned by hand')
  assert.equal(profiles.profileForPath(profiles.assignFolder(doc, 'Notizen', 'builtin:biology', NOW), 'Notizen/x/a.md').source, 'explicit')
  // An assignment to a missing profile is skipped: the subject profile then applies.
  assert.equal(profiles.profileForPath({ version: 1, folders: { Mathe: { profile: 'gone' } } }, 'Mathe/a.md').id, 'builtin:math')
  // Back to inheriting: the automatic profile returns.
  assert.equal(profiles.profileForPath(profiles.assignFolder(own, 'Mathe', null, NOW), 'Mathe/a.md').source, 'auto')
  // Renaming the folder moves the explicit assignment; the automatic profile follows the new name.
  const renamed = profiles.retargetFolders(profiles.assignFolder(doc, 'Zeug', 'pm', NOW), 'Zeug', 'Deutsch')
  assert.equal(profiles.profileForPath(renamed, 'Deutsch/a.md').id, 'pm')
  assert.equal(profiles.profileForPath({ version: 1 }, 'Deutsch/a.md').id, 'builtin:languages')
})

test('the toggle: off stores one flag, on stores nothing', () => {
  let doc = { version: 1 }
  assert.equal(profiles.autoSubjectsEnabled(doc), true)
  assert.equal(profiles.setAutoSubjects(doc, true), doc, 'already on: nothing changes')
  doc = profiles.setAutoSubjects(doc, false)
  assert.deepEqual(doc, { version: 1, autoSubjects: false })
  assert.equal(profiles.profileForPath(doc, 'Mathe/a.md').id, 'default')
  assert.equal(profiles.profileForPath(doc, 'Mathe/a.md').source, 'default')
  // Explicit assignments still apply with the toggle off, including a built-in assigned by hand.
  assert.equal(profiles.profileForPath(profiles.assignFolder(doc, 'Mathe', 'builtin:math', NOW), 'Mathe/a.md').id, 'builtin:math')
  assert.deepEqual(profiles.normalizeToolbarDoc(JSON.parse(JSON.stringify(doc))), doc, 'survives a round trip')
  assert.equal(profiles.toolbarDocIsEmpty(doc), false)
  assert.deepEqual(profiles.setAutoSubjects(doc, true), { version: 1 })
  assert.equal(profiles.toolbarDocIsEmpty({ version: 1 }), true)
  assert.deepEqual(profiles.normalizeToolbarDoc({ version: 1, autoSubjects: 'no' }), { version: 1 }, 'only false turns it off')
})

test('a user override of a built-in: edits are stored whole, reset restores the built-in', () => {
  let doc = { version: 1 }
  const shipped = subjects.builtinProfile('builtin:math')
  const state = profiles.moveLayoutItem('ink', profiles.stateOf(profiles.resolveSurface('ink', shipped.surfaces.ink)), 'ruler', 'hidden', null, true)
  doc = profiles.setProfileSurface(doc, 'builtin:math', 'ink', profiles.diffFromLayout('ink', state, shipped.surfaces.ink), NOW)
  assert.ok(doc.profiles['builtin:math'], 'the override is stored under the built-in id')
  assert.equal(doc.profiles['builtin:math'].name, 'Mathematik')
  assert.deepEqual(doc.profiles['builtin:math'].surfaces.format, shipped.surfaces.format, 'untouched surfaces are copied from the built-in')
  assert.ok(profiles.resolveSurface('ink', profiles.profileForPath(doc, 'Mathe/a.md').profile.surfaces.ink).hidden.includes('ruler'), 'the folder now uses the override')
  assert.ok(!profiles.resolveSurface('ink', subjects.builtinProfile('builtin:math').surfaces.ink).hidden.includes('ruler'), 'the shipped profile is not modified')
  assert.equal(profiles.profileForPath(doc, 'Mathe/a.md').source, 'auto')
  assert.equal(profiles.profileForPath(doc, 'Physik/a.md').id, 'builtin:physics', 'other built-ins are untouched')
  // Reset one surface, then everything.
  const surfaceBack = profiles.resetProfile(doc, 'builtin:math', 'ink', NOW)
  assert.deepEqual(surfaceBack.profiles['builtin:math'].surfaces.ink, shipped.surfaces.ink)
  const allBack = profiles.resetProfile(doc, 'builtin:math', undefined, NOW)
  assert.equal(allBack.profiles?.['builtin:math'], undefined)
  assert.deepEqual(profiles.profileForPath(allBack, 'Mathe/a.md').profile, shipped)
  // Deleting the override keeps the folders that were assigned to the built-in.
  const assigned = profiles.assignFolder(doc, 'Kurs', 'builtin:math', NOW)
  assert.equal(profiles.deleteProfile(assigned, 'builtin:math').folders.Kurs.profile, 'builtin:math')
  // Duplicating a built-in makes a user profile with its layout.
  const copy = profiles.createProfile({ version: 1 }, 'Mathe plus', shipped, 'pc', NOW)
  assert.deepEqual(copy.doc.profiles.pc.surfaces, shipped.surfaces)
  assert.notEqual(copy.doc.profiles.pc.surfaces, shipped.surfaces)
})

test('storage compatibility: unknown fields survive, older readers skip what they do not know', () => {
  const raw = { version: 1, autoSubjects: false, futureFlag: { a: 1 }, profiles: { 'builtin:math': { name: 'Mathematik', surfaces: {}, future: [1], updatedAt: '2026-12-03T10:00:00.000Z' } }, folders: { Mathe: { profile: 'builtin:math' } } }
  const doc = profiles.normalizeToolbarDoc(JSON.parse(JSON.stringify(raw)))
  assert.deepEqual(doc.futureFlag, { a: 1 })
  assert.deepEqual(doc.profiles['builtin:math'].future, [1])
  assert.deepEqual(JSON.parse(JSON.stringify(profiles.assignFolder(doc, 'X', 'default', NOW))).futureFlag, { a: 1 }, 'edits keep unknown fields')
  // An older build (no subject profiles) resolves the pre-subject way: unknown profile id in a folder assignment is skipped.
  const older = { version: 1, folders: { Mathe: { profile: 'builtin:math' } } }
  assert.equal(main.retargetToolbarFolders(older, 'Mathe', 'Mathematik').folders.Mathematik.profile, 'builtin:math')
  // The shipped file never contains a built-in layout unless the user changed it.
  assert.equal(JSON.stringify(profiles.emptyToolbarDoc()), '{"version":1}')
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

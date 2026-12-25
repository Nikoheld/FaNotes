// Tasks and calendar kept as `.fanote` archives: read and written in place, nothing else in the archive touched,
// never a second file, never a write over something that was not read. Made-up data.
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openFanote, writeFanote } from '@fanote/archive'
import { sha256Hex } from '@fanote/sha256'
import { canonicalJson } from '@fanote/canonicalJson'
import { FANOTE_MIME_TYPE, type FanoteGenerator } from '@fanote/manifest'
import { METHOD_STORED, writeZip, type ZipWriteEntry } from '@fanote/zip'
import { createOwnActions } from '../src/vault/actions'
import { MemoryBackend, type VaultBackend } from '../src/vault/backend'
import { VaultClient } from '../src/vault/client'
import { CLIENT_HEADER } from '../src/vault/format'
import { createMemoryStore } from '../src/vault/keystore'
import { ManagedArchiveError, changeArchiveNote, newArchiveNote, readArchiveNote } from '../src/vault/managedArchive'
import { buildTextIndex, libraryNotes, searchLimits } from '../src/vault/notes'
import { openArchiveView } from '../src/vault/archiveView'
import { saveNoteText } from '../src/vault/noteSave'
import { emptyOwn, loadOwn, type OwnData } from '../src/vault/own'
import { uploadFiles } from '../src/vault/upload'
import { guardWrites } from '../src/vault/writeGuard'
import { desktopArchive, desktopRead } from './helpers/desktop'
import { derive, registerAccount, startSyncServer, type TestServer } from './helpers/syncServer'

/** The merge the desktop and web sync runs when a note changed on two devices (fanotes/src/lib/sync/fanoteMerge.ts). */
interface Merge {
  buildFanoteBase: (archive: Uint8Array, sha256: string) => Uint8Array | null
  parseFanoteBase: (bytes: Uint8Array, sha256: string) => unknown
  mergeFanote: (input: { base: unknown; local: Uint8Array; remote: Uint8Array; generator: FanoteGenerator; now: Date }) => Promise<{ kind: 'merged'; bytes: Uint8Array } | { kind: 'remote' } | null>
  PLACEHOLDER_PREVIEWS: ReadonlySet<string>
  withPreviewOf: (local: Uint8Array, remote: Uint8Array, generator: FanoteGenerator) => Promise<Uint8Array | null>
}
const merging = () => import(/* @vite-ignore */ new URL('../../../fanotes/src/lib/sync/fanoteMerge.ts', import.meta.url).pathname) as Promise<Merge>

const utf8 = (text: string) => new TextEncoder().encode(text)
const textFrom = (bytes: Uint8Array | null) => new TextDecoder().decode(bytes ?? new Uint8Array())
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`../../../fanotes/scripts/fixtures/fanote/${name}.fanote`, import.meta.url)))

const MARK = { id: 'old', deletedAt: '2026-01-05T10:00:00.000Z' }
const TASK = { id: 'a', title: 'Alt', notes: '', subject: '', dueDate: null, dueTime: null, done: false, kind: 'homework', priority: 'normal', createdAt: '2026-01-01T08:00:00.000Z', updatedAt: '2026-01-01T08:00:00.000Z', fromAddon: { keep: true } }
const markdown = (tasks: unknown[], extra: Record<string, unknown> = { deletedTasks: [MARK] }) => `# Hausaufgaben\n\nMein Text davor.\n\n<!-- fanotes-homework-v1\n${JSON.stringify({ version: 1, tasks, ...extra })}\n-->\n\nUnd danach.\n`
const TASKS = markdown([TASK])
const block = (text: string) => JSON.parse(text.slice(text.indexOf('\n', text.indexOf('<!-- fanotes-homework-v1')) + 1, text.indexOf('\n-->'))) as { tasks: Record<string, unknown>[]; deletedTasks?: { id: string; deletedAt: string }[] }

/** Ink, a picture, an asset, an attachment, an entry no version knows and a manifest key no version knows. */
const rich = () => desktopArchive('Hausaufgaben', TASKS, {
  'note.famd': utf8('made-up ink'), 'pictures/0f3c9a.png': new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), 'assets/foto.jpg': new Uint8Array([0xff, 0xd8, 9]),
  'attachments/blatt.pdf': utf8('%PDF-1.4 made up'), 'x-addon/data.bin': new Uint8Array([0, 255, 7]),
}, { futureField: { nested: [1, 2] } })

const contents = async (bytes: Uint8Array) => {
  const archive = openFanote(bytes)
  const entries = await archive.readAll()
  return { manifest: archive.manifest, names: archive.names, unknownKeys: archive.unknownKeys, entries: new Map([...entries].map(([name, data]) => [name, Buffer.from(data).toString('base64')])) }
}

/** The tablet's placeholder page of FANOTE_FORMAT.md 6.2a: 615 bytes, not rendered from anything. */
const PLACEHOLDER_SHA256 = '69a0ef702cc45fc559ea46f7618c36f27a8f574901290443b11b2e5f2c7614a7'
const UNRENDERED = '0'.repeat(64)
const expectPlaceholder = async (bytes: Uint8Array) => {
  const archive = openFanote(bytes)
  const page = (await archive.readAll()).get('preview.pdf')!
  expect([page.byteLength, await sha256Hex(page)]).toEqual([615, PLACEHOLDER_SHA256])
  expect(archive.manifest.preview).toEqual({ path: 'preview.pdf', source: UNRENDERED, stale: true })
  // The desktop's own reader, and its merge: by the bytes this is no rendered preview.
  expect((await desktopRead(bytes)).warnings).toEqual([])
  const entry = archive.directory.byName.get('preview.pdf')!
  expect((await merging()).PLACEHOLDER_PREVIEWS.has(`${entry.crc32}:${entry.size}`)).toBe(true)
}

/** What a save may change and what it must not. */
const expectOnlyNoteChanged = async (before: Uint8Array, after: Uint8Array) => {
  const [old, now] = [await contents(before), await contents(after)]
  // A preview that is there stays byte for byte, with what it was rendered from; only an archive without one gets the placeholder.
  const added = old.names.includes('preview.pdf') ? [] : ['preview.pdf']
  expect([...now.names].sort()).toEqual([...old.names, ...added].sort())
  for (const name of old.names) if (name !== 'note.md') expect(now.entries.get(name), name).toBe(old.entries.get(name))
  expect(now.unknownKeys).toEqual(old.unknownKeys)
  expect([now.manifest.title, now.manifest.created, now.manifest.kind, now.manifest.legacyExtension]).toEqual([old.manifest.title, old.manifest.created, old.manifest.kind, old.manifest.legacyExtension])
  if (added.length) await expectPlaceholder(after)
  else expect(now.manifest.preview?.source).toBe(old.manifest.preview?.source)
  expect(now.manifest.generator).toEqual({ app: 'kanti-web', version: '1.0.0', platform: 'web' })
  // The desktop's reader and its checks of a written archive, and the manifest's own hashes.
  const desktop = await desktopRead(after)
  expect(desktop.readOnly).toBe(false)
  expect(desktop.warnings).toEqual([])
}

/** `bytes` as another device stores it after rendering `page` from its content. */
const desktopRendered = async (bytes: Uint8Array, page: Uint8Array) => {
  const archive = openFanote(bytes)
  const { title, created, modified, generator, contentHash } = archive.manifest
  const entries = new Map(await archive.readAll()).set('preview.pdf', page)
  return (await writeFanote({ kind: 'markdown', title, created, modified, generator, entries, preview: { source: contentHash }, unknownKeys: archive.unknownKeys })).bytes
}

const actionsOn = (backend: VaultBackend, failures: unknown[] = []) => {
  let own: OwnData = emptyOwn()
  return createOwnActions(() => backend, (next) => { own = next }, () => own, { slot: '', onFailure: (problem) => failures.push(problem) })
}
const names = (backend: MemoryBackend) => [...backend.files.keys()].sort()
const converted = (initial: Record<string, string | Uint8Array> = {}) => { const memory = new MemoryBackend(initial); memory.state = 'converted'; return memory }
const bytesAt = (memory: MemoryBackend, path: string) => memory.files.get(path)!.bytes
const event = { id: 'e1', calendarId: 'personal', title: 'Training', start: '2026-11-02T18:00', end: '2026-11-02T19:00', allDay: false, location: '', notes: '', notePath: '', recurrence: 'none' as const, recurrenceUntil: null, exceptionDates: [] }

describe('a save in a task list kept as an archive', () => {
  it('changes note.md and the manifest only: an archive with ink, pictures, a PDF and unknown things, written by the desktop', async () => {
    const before = await rich()
    const memory = converted({ 'Hausaufgaben.fanote': before })
    expect(await actionsOn(guardWrites(memory)).saveTask({ title: 'Neu' })).toBe(true)
    expect(names(memory)).toEqual(['Hausaufgaben.fanote'])
    const after = bytesAt(memory, 'Hausaufgaben.fanote')
    await expectOnlyNoteChanged(before, after)
    const text = await readArchiveNote(after)
    expect(block(text).tasks.map((task) => task.title)).toEqual(['Alt', 'Neu'])
    // As in the `.md`: deletion marks, fields this app does not know and the text around the block stay.
    expect(block(text).deletedTasks).toEqual([MARK])
    expect(block(text).tasks[0].fromAddon).toEqual({ keep: true })
    expect(text).toContain('Mein Text davor.')
    expect(text).toContain('Und danach.')
    expect((await contents(after)).manifest.preview?.stale).toBe(true)
  })

  it.each(['markdown-basic', 'markdown-legacy-no-preview', 'hand-edited', 'foreign-tool'])('keeps every other entry of the shared fixture %s (Kotlin writes the same bytes)', async (name) => {
    const before = fixture(name)
    const after = await changeArchiveNote(before, (text) => `${text}\nNoch eine Zeile.\n`, new Date())
    await expectOnlyNoteChanged(before, after!)
    // The archive without a preview loads the placeholder code on the way: about 1 s on an idle machine, over 5 s on a loaded one.
  }, 30_000)

  it('an archive without a preview gets the placeholder with its next save, and the desktop takes a rendered one over it', async () => {
    const before = await newArchiveNote('Hausaufgaben', TASKS, new Date())
    const bare = (await writeFanote({ kind: 'markdown', title: 'Hausaufgaben', created: '2026-03-02T07:00:00.000Z', modified: '2026-03-02T07:00:00.000Z', generator: openFanote(before).manifest.generator, entries: new Map([['note.md', utf8(TASKS)]]), preview: null })).bytes
    const memory = converted({ 'Hausaufgaben.fanote': bare })
    expect(await actionsOn(guardWrites(memory)).saveTask({ title: 'Neu' })).toBe(true)
    const after = bytesAt(memory, 'Hausaufgaben.fanote')
    await expectOnlyNoteChanged(bare, after)
    await expectPlaceholder(after)
    // Another device has rendered this note: the desktop's sync puts that page in place of the placeholder.
    const page = utf8('%PDF-1.4 made-up rendered page')
    const rendered = await desktopRendered(after, page)
    const taken = await (await merging()).withPreviewOf(after, rendered, { app: 'FaNotes', version: '1.2.3', platform: 'linux' })
    expect(textFrom((await openFanote(taken!).readAll()).get('preview.pdf')!)).toBe(textFrom(page))
  })

  it('never puts the placeholder over a rendered preview, a current one or a stale one', async () => {
    const page = utf8('%PDF-1.4 made-up rendered page')
    const current = await desktopRendered(await rich(), page)
    const once = (await changeArchiveNote(current, () => markdown([{ ...TASK, title: 'Eins' }]), new Date()))!
    const twice = (await changeArchiveNote(once, () => markdown([{ ...TASK, title: 'Zwei' }]), new Date()))!
    for (const [before, after] of [[current, once], [once, twice]]) {
      await expectOnlyNoteChanged(before, after)
      const kept = openFanote(after)
      expect(textFrom((await kept.readAll()).get('preview.pdf')!)).toBe(textFrom(page))
      expect(kept.manifest.preview).toEqual({ path: 'preview.pdf', source: openFanote(current).manifest.contentHash, stale: true })
    }
  })

  it('shows the list and writes nothing when nothing changes', async () => {
    const before = await rich()
    const memory = converted({ 'Hausaufgaben.fanote': before })
    expect(await loadOwn(guardWrites(memory), '')).toMatchObject({ tasksReadable: true, tasksSecondFile: false, tasks: [{ title: 'Alt' }] })
    expect(await actionsOn(guardWrites(memory)).deleteTask('nobody')).toBe(true)
    expect(memory.writes).toBe(0)
    expect(await changeArchiveNote(before, (text) => text, new Date())).toBeNull()
  })

  it('a second device that merges it sees a changed note.md and nothing else', async () => {
    const { buildFanoteBase, mergeFanote, parseFanoteBase } = await merging()
    const base = await rich()
    const web = (await changeArchiveNote(base, () => markdown([{ ...TASK, title: 'Web' }]), new Date()))!
    const record = parseFanoteBase(buildFanoteBase(base, await sha256Hex(base))!, await sha256Hex(base))
    expect(record).not.toBeNull()
    const generator = { app: 'FaNotes', version: '1.2.3', platform: 'linux' }
    // The device left the note alone: it takes the web's version.
    const untouched = await mergeFanote({ base: record, local: base, remote: web, generator, now: new Date() })
    expect(untouched?.kind).toBe('remote')
    // It drew on the note meanwhile: both changes are kept, without a conflict copy.
    const drawn = await desktopArchive('Hausaufgaben', TASKS, Object.fromEntries([...(await openFanote(base).readAll())].filter(([name]) => name !== 'note.md' && name !== 'preview.pdf').map(([name, data]) => [name, name === 'note.famd' ? utf8('new ink') : data])), { futureField: { nested: [1, 2] } })
    const merged = await mergeFanote({ base: record, local: drawn, remote: web, generator, now: new Date() })
    expect(merged?.kind).toBe('merged')
    const entries = await openFanote((merged as { bytes: Uint8Array }).bytes).readAll()
    expect(textFrom(entries.get('note.md')!)).toContain('"Web"')
    expect(textFrom(entries.get('note.famd')!)).toBe('new ink')
  })

  it('writes the calendar the same way', async () => {
    const before = await desktopArchive('Kalender', '# Kalender\n', { 'x-addon/data.bin': new Uint8Array([4]) })
    const memory = converted({ 'Kalender.fanote': before })
    expect(await actionsOn(guardWrites(memory)).saveEvent(event, null)).toBe(true)
    await expectOnlyNoteChanged(before, bytesAt(memory, 'Kalender.fanote'))
    expect((await loadOwn(guardWrites(memory), '')).calendar.events.map((item) => item.title)).toEqual(['Training'])
    expect(names(memory)).toEqual(['Kalender.fanote'])
  })

  it('keeps the archive when the account is still unconverted', async () => {
    const memory = new MemoryBackend({ 'Hausaufgaben.fanote': await rich() })
    expect(await actionsOn(guardWrites(memory)).setTaskDone('a', true)).toBe(true)
    expect(names(memory)).toEqual(['Hausaufgaben.fanote'])
  })
})

describe('which file holds the data', () => {
  it('both files: only the archive is shown and written, the .md stays as it was, and the page is told', async () => {
    const md = markdown([{ ...TASK, id: 'b', title: 'Nur im md' }])
    const memory = converted({ 'Hausaufgaben.fanote': await rich(), 'Hausaufgaben.md': md })
    const own = await loadOwn(guardWrites(memory), '')
    expect(own).toMatchObject({ tasksSecondFile: true, tasks: [{ title: 'Alt' }] })
    expect(await actionsOn(guardWrites(memory)).saveTask({ title: 'Neu' })).toBe(true)
    expect(textFrom(bytesAt(memory, 'Hausaufgaben.md'))).toBe(md)
    expect(memory.files.get('Hausaufgaben.md')!.revision).toBe(1)
    await expect(guardWrites(memory).update('Hausaufgaben.md', () => utf8('x'))).rejects.toThrow('.fanote')
  })

  it('a converted account that has only the .md (an Android tablet made it) writes that .md', async () => {
    const memory = converted({ 'Hausaufgaben.md': TASKS })
    expect(await actionsOn(guardWrites(memory)).saveTask({ title: 'Neu' })).toBe(true)
    expect(names(memory)).toEqual(['Hausaufgaben.md'])
  })

  it('no list yet in a converted account: the first one is an archive with the placeholder preview', async () => {
    const memory = converted()
    expect(await loadOwn(guardWrites(memory), '')).toMatchObject({ tasks: [], tasksReadable: true })
    const actions = actionsOn(guardWrites(memory))
    expect(await actions.saveTask({ title: 'Erste' })).toBe(true)
    expect(await actions.saveEvent(event, null)).toBe(true)
    expect(names(memory)).toEqual(['Hausaufgaben.fanote', 'Kalender.fanote'])
    const written = await contents(bytesAt(memory, 'Hausaufgaben.fanote'))
    expect(written.manifest).toMatchObject({ kind: 'markdown', title: 'Hausaufgaben' })
    expect([...written.names].sort()).toEqual(['note.md', 'preview.pdf'])
    for (const path of ['Hausaufgaben.fanote', 'Kalender.fanote']) await expectPlaceholder(bytesAt(memory, path))
    expect(await readArchiveNote(await newArchiveNote('Kalender', 'x', new Date()))).toBe('x')
  })

  it.each(['none', 'pending'] as const)('an account in state %s saves the .md, byte for byte as before', async (state) => {
    const memory = new MemoryBackend({ 'Hausaufgaben.md': TASKS })
    memory.state = state
    const plain = new MemoryBackend({ 'Hausaufgaben.md': TASKS })
    const at = new Date().toISOString()
    for (const backend of [guardWrites(memory), plain]) expect(await actionsOn(backend).setTaskDone('a', true)).toBe(true)
    const stamped = (bytes: Uint8Array) => textFrom(bytes).replace(/"updatedAt":"[^"]+"/gu, at)
    expect(stamped(bytesAt(memory, 'Hausaufgaben.md'))).toBe(stamped(bytesAt(plain, 'Hausaufgaben.md')))
    const fresh = new MemoryBackend()
    fresh.state = state
    expect(await actionsOn(guardWrites(fresh)).saveTask({ title: 'Neu' })).toBe(true)
    expect(names(fresh)).toEqual(['Hausaufgaben.md'])
  })

  it.each(['leader-leased', 'converting', 'reverting'] as const)('nothing is read or written while the account is %s', async (state) => {
    const memory = new MemoryBackend({ 'Hausaufgaben.md': TASKS, 'Kalender.fanote': await desktopArchive('Kalender', '# Kalender\n') })
    memory.state = state
    const backend = guardWrites(memory)
    await expect(loadOwn(backend, '')).rejects.toMatchObject({ code: 'converting' })
    const failures: unknown[] = []
    const actions = actionsOn(backend, failures)
    expect([await actions.saveTask({ title: 'Neu' }), await actions.saveEvent(event, null), await actions.saveOwnGrade({ id: 'g', courseId: 'm', title: 'T', mark: 5, weight: 1, date: '2026-01-01' })]).toEqual([false, false, false])
    await expect(saveNoteText(backend, 'Hausaufgaben.md', TASKS, 'x')).rejects.toMatchObject({ code: 'converting' })
    expect((await uploadFiles(backend, [new File(['x'], 'neu.md')], '', [])).failed).toEqual(['neu.md'])
    expect(failures).toHaveLength(3)
    expect(memory.writes).toBe(0)
    expect(names(memory)).toEqual(['Hausaufgaben.md', 'Kalender.fanote'])
  })

  it('a conversion between read and write leaves one file', async () => {
    const memory = new MemoryBackend({ 'Hausaufgaben.md': TASKS })
    const archive = await rich()
    // Between the change being built and the upload: the leader writes the archive and removes the .md.
    memory.beforeWrite = () => { memory.beforeWrite = null; memory.state = 'converted'; memory.put('Hausaufgaben.fanote', archive); memory.files.delete('Hausaufgaben.md') }
    expect(await actionsOn(guardWrites(memory)).saveTask({ title: 'Neu' })).toBe(true)
    expect(names(memory)).toEqual(['Hausaufgaben.fanote'])
    expect(block(await readArchiveNote(bytesAt(memory, 'Hausaufgaben.fanote'))).tasks.map((task) => task.title)).toEqual(['Alt', 'Neu'])
  })

  it('an undone conversion between read and write leaves one file', async () => {
    const memory = converted({ 'Hausaufgaben.fanote': await rich() })
    memory.beforeWrite = () => { memory.beforeWrite = null; memory.state = 'none'; memory.files.delete('Hausaufgaben.fanote'); memory.put('Hausaufgaben.md', utf8(TASKS)) }
    expect(await actionsOn(guardWrites(memory)).saveTask({ title: 'Neu' })).toBe(true)
    expect(names(memory)).toEqual(['Hausaufgaben.md'])
  })

  it('a save against an older revision reads again and applies the change to what is there', async () => {
    const memory = converted({ 'Hausaufgaben.fanote': await rich() })
    const other = (await changeArchiveNote(bytesAt(memory, 'Hausaufgaben.fanote'), () => markdown([TASK, { ...TASK, id: 'b', title: 'Vom Handy' }]), new Date()))!
    memory.beforeWrite = () => { memory.beforeWrite = null; memory.put('Hausaufgaben.fanote', other) }
    expect(await actionsOn(guardWrites(memory)).saveTask({ title: 'Neu' })).toBe(true)
    expect(block(await readArchiveNote(bytesAt(memory, 'Hausaufgaben.fanote'))).tasks.map((task) => task.title)).toEqual(['Alt', 'Vom Handy', 'Neu'])
  })
})

describe('an archive that must not be written', () => {
  const newer = async () => {
    const { manifest, entries } = await (async () => { const archive = openFanote(await rich()); return { manifest: archive.manifest, entries: await archive.readAll() } })()
    return (patch: Record<string, unknown>) => writeZip(([
      { name: 'mimetype', data: utf8(FANOTE_MIME_TYPE), method: METHOD_STORED },
      { name: 'manifest.json', data: utf8(canonicalJson({ ...manifest, ...patch })), method: METHOD_STORED },
      ...[...entries].map(([name, data]) => ({ name, data, method: METHOD_STORED })),
    ] as ZipWriteEntry[]))
  }

  const refused = async (bytes: Uint8Array, problem: 'damaged' | 'newer' | 'other') => {
    const memory = converted({ 'Hausaufgaben.fanote': bytes })
    const own = await loadOwn(guardWrites(memory), '')
    expect(own).toMatchObject({ tasks: [], tasksReadable: false, tasksProblem: problem })
    const failures: unknown[] = []
    const actions = actionsOn(guardWrites(memory), failures)
    expect([await actions.saveTask({ title: 'Neu' }), await actions.setTaskDone('a', true), await actions.deleteTask('a')]).toEqual([false, false, false])
    expect(failures).toEqual([expect.any(ManagedArchiveError), expect.any(ManagedArchiveError), expect.any(ManagedArchiveError)])
    expect(memory.writes).toBe(0)
    expect(names(memory)).toEqual(['Hausaufgaben.fanote'])
  }

  it('a newer format version or reader version', async () => {
    const build = await newer()
    await refused(build({ formatVersion: 2 }), 'newer')
    await refused(build({ minReaderVersion: 2 }), 'newer')
    await refused(build({ kind: 'spreadsheet' }), 'newer')
  })

  it('damaged: not a ZIP, a broken entry, a lost entry', async () => {
    await refused(utf8('PK made-up'), 'damaged')
    await refused(fixture('bad-crc'), 'damaged')
    await refused(fixture('bad-manifest-json'), 'damaged')
    const build = await newer()
    const whole = openFanote(build({}))
    await refused(build({ entries: { ...whole.manifest.entries, 'pictures/gone.png': { sha256: '0'.repeat(64), size: 3 } } }), 'damaged')
  })

  it('another kind of note under the name of the list: said as that, listed with the notes, never written', async () => {
    await refused(fixture('famd-sheet'), 'other')
    const { bytes } = await writeFanote({ kind: 'pdf', title: 'Kalender', created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z', generator: { app: 'FaNotes', version: '1', platform: 'linux' }, entries: { 'document.pdf': utf8('%PDF-1.4 x') } })
    const memory = converted({ 'Kalender.fanote': bytes })
    expect(await loadOwn(guardWrites(memory), '')).toMatchObject({ calendarReadable: false, calendarProblem: 'other' })
    expect(await actionsOn(guardWrites(memory)).addExam({ id: '1', title: 'P', start: '2027-01-01T08:00', end: '2027-01-01T09:00', room: '', comment: '' })).toBe('failed')
    expect(memory.writes).toBe(0)
    expect(libraryNotes(await memory.list())).toEqual([])
    expect(libraryNotes(await memory.list(), ['Kalender.fanote']).map((note) => note.path)).toEqual(['Kalender.fanote'])
  })

  it('too large for a browser', async () => {
    await expect(changeArchiveNote(new Uint8Array(33 * 1024 * 1024), () => 'x', new Date())).rejects.toMatchObject({ problem: 'too-large' })
  })

  it('a note.md whose marker block does not parse is not rewritten either', async () => {
    const memory = converted({ 'Hausaufgaben.fanote': await desktopArchive('Hausaufgaben', '<!-- fanotes-homework-v1\n{broken\n-->\n') })
    expect(await loadOwn(guardWrites(memory), '')).toMatchObject({ tasksReadable: false, tasksProblem: '' })
    expect(await actionsOn(guardWrites(memory)).saveTask({ title: 'Neu' })).toBe(false)
    expect(memory.writes).toBe(0)
  })
})

describe('the change made last wins, also against a clock that is ahead', () => {
  const ahead = '2031-05-05T05:05:05.005Z'
  const later = '2031-05-05T05:05:05.006Z'
  const start = () => new MemoryBackend({ 'Hausaufgaben.md': markdown([{ ...TASK, updatedAt: ahead }], {}) })

  it('stamps a tick, an edit and a deletion 1 ms after the newest stamp the task has', async () => {
    for (const change of [(actions: ReturnType<typeof actionsOn>) => actions.setTaskDone('a', true), (actions: ReturnType<typeof actionsOn>) => actions.saveTask({ title: 'Neu' }, 'a')]) {
      const memory = start()
      expect(await change(actionsOn(memory))).toBe(true)
      expect(block(textFrom(bytesAt(memory, 'Hausaufgaben.md'))).tasks[0].updatedAt).toBe(later)
    }
    const memory = start()
    expect(await actionsOn(memory).deleteTask('a')).toBe(true)
    expect(block(textFrom(bytesAt(memory, 'Hausaufgaben.md'))).deletedTasks).toEqual([{ id: 'a', deletedAt: later }])
  })

  it('a task saved again after its deletion is stamped after the mark; a blank stamp counts as none', async () => {
    const memory = new MemoryBackend({ 'Hausaufgaben.md': markdown([], { deletedTasks: [{ id: 'a', deletedAt: ahead }] }) })
    expect(await actionsOn(memory).saveTask({ title: 'Wieder da' }, 'a')).toBe(true)
    expect(block(textFrom(bytesAt(memory, 'Hausaufgaben.md'))).tasks[0].updatedAt).toBe(later)
    const blank = new MemoryBackend({ 'Hausaufgaben.md': markdown([{ ...TASK, updatedAt: '' }], {}) })
    const before = Date.now()
    await actionsOn(blank).setTaskDone('a', true)
    expect(Date.parse(String(block(textFrom(bytesAt(blank, 'Hausaufgaben.md'))).tasks[0].updatedAt))).toBeGreaterThanOrEqual(before)
  })
})

describe('notes of a converted account', () => {
  it('lists archives as notes and hides the task list and the calendar', () => {
    const entry = (path: string) => ({ id: path, path, revision: 1, size: 10, mtimeMs: 1 })
    expect(libraryNotes(['Hausaufgaben.fanote', 'Kalender.fanote', 'Physik/Optik.fanote', 'Hausaufgaben.md'].map(entry)).map((note) => [note.name, note.kind])).toEqual([['Optik', 'fanote']])
  })

  it('reads the text, ink and pictures of an archive, and shows a damaged one as damaged', async () => {
    const view = await openArchiveView(await desktopArchive('Optik', '# Optik\n\n![Bild](.fanotes/worksheets/blatt.png)\n', { 'note.famd': utf8('ink'), 'pictures/blatt.png': new Uint8Array([1]) }))
    expect(view).toMatchObject({ kind: 'markdown', famd: 'ink' })
    expect(view.kind === 'markdown' && view.pictures.find('.fanotes/worksheets/blatt.png')).toBe('pictures/blatt.png')
    expect(await openArchiveView(fixture('pdf-note'))).toMatchObject({ kind: 'pdf' })
    expect(await openArchiveView(fixture('famd-sheet'))).toMatchObject({ kind: 'famd' })
    expect(await openArchiveView(utf8('PK'))).toEqual({ kind: 'damaged' })
  })

  it('a note that is gone (converted or deleted) is not written back, even when it was empty', async () => {
    const memory = converted({ 'Leer.fanote': await desktopArchive('Leer', '') })
    await expect(saveNoteText(guardWrites(memory), 'Leer.md', '', '')).rejects.toMatchObject({ code: 'gone' })
    await expect(saveNoteText(guardWrites(memory), 'Leer.md', '', 'Neuer Text')).rejects.toMatchObject({ code: 'gone' })
    expect(names(memory)).toEqual(['Leer.fanote'])
    const unconverted = new MemoryBackend({ 'Leer.md': '' })
    await saveNoteText(guardWrites(unconverted), 'Leer.md', '', 'Text')
    expect(textFrom(bytesAt(unconverted, 'Leer.md'))).toBe('Text')
  })

  it('an upload never joins an archive of the same name', async () => {
    const memory = converted({ 'Optik.fanote': await desktopArchive('Optik', 'x') })
    const summary = await uploadFiles(guardWrites(memory), [new File(['x'], 'Optik.md'), new File(['x'], 'Optik.pdf')], '', ['Optik.fanote'])
    expect(summary.uploaded).toBe(2)
    expect(names(memory)).toEqual(['Optik 2.md', 'Optik 3.pdf', 'Optik.fanote'])
    // Also when the archive appeared after the page had listed the files.
    memory.put('Licht.fanote', utf8('x'))
    expect((await uploadFiles(guardWrites(memory), [new File(['x'], 'Licht.md')], '', [])).uploaded).toBe(1)
    expect(names(memory)).toContain('Licht 2.md')
  })
})

describe('against the real sync server', () => {
  const EMAIL = 'fanote-test@example.test'
  const PASSWORD = 'synthetic-test-password'
  let server: TestServer
  const sent: (string | null)[] = []
  const original = globalThis.fetch
  /** Requests as another app of the account sends them. */
  const asDesktop: typeof fetch = (input, init) => {
    const headers = new Headers(init?.headers)
    headers.set('X-FaNotes-Client', 'desktop/1.0.0 (linux); formats=fanote1')
    return original(input, { ...init, headers })
  }
  const signIn = async (fetchImpl?: typeof fetch) => {
    const keys = await derive(server.origin, EMAIL, PASSWORD)
    return VaultClient.login({ email: EMAIL, ...keys, deviceName: 'Test' }, { origin: server.origin, store: createMemoryStore(), fetchImpl })
  }
  const step = async (client: VaultClient, name: string, body: object = {}) => {
    const { token, accountId } = (client as unknown as { session: { token: string; accountId: string } }).session
    const answer = await asDesktop(`${server.origin}/api/v1/sync/formats/fanote/${name}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'X-FaNotes-Account': accountId, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    expect(answer.status, await answer.clone().text()).toBe(200)
  }

  beforeAll(async () => {
    process.env.FANOTES_FANOTE_MIGRATION = '1'
    server = await startSyncServer()
    globalThis.fetch = asDesktop
    try { await registerAccount(server.origin, EMAIL, PASSWORD) } finally { globalThis.fetch = original }
  }, 60_000)
  afterAll(async () => {
    globalThis.fetch = original
    delete process.env.FANOTES_FANOTE_MIGRATION
    await server.close()
  })

  it('the browser names itself on every request, and the account can then convert, convert back and be read', async () => {
    const spy: typeof fetch = (input, init) => { sent.push(new Headers(init?.headers).get('X-FaNotes-Client')); return original(input, init) }
    const page = await signIn(spy)
    await page.create('Hausaufgaben.md', utf8(TASKS))
    expect(new Set(sent)).toEqual(new Set([CLIENT_HEADER]))
    expect(CLIENT_HEADER).toBe('kanti-web/1.0.0 (web); formats=fanote1')
    const stateOf = async () => { await page.sync(); return page.formatState() }
    expect(await stateOf()).toBe('none')

    // The browser is not what keeps the account from converting.
    const desktop = await signIn(asDesktop)
    await step(desktop, 'claim')
    expect(await stateOf()).toBe('leader-leased')
    const failures: unknown[] = []
    expect(await actionsOn(guardWrites(page), failures).saveTask({ title: 'Zu früh' })).toBe(false)
    expect(failures).toEqual([expect.objectContaining({ code: 'converting' })])

    await step(desktop, 'progress', { done: 0, total: 1 })
    expect(await stateOf()).toBe('converting')
    await desktop.create('Hausaufgaben.fanote', await desktopArchive('Hausaufgaben', TASKS))
    await desktop.remove('Hausaufgaben.md')
    await step(desktop, 'done')

    expect(await stateOf()).toBe('converted')
    // This tab signed in before the conversion and reads it without a new sign-in.
    expect(await loadOwn(guardWrites(page), '')).toMatchObject({ tasksReadable: true, tasks: [{ title: 'Alt' }] })
    expect(await actionsOn(guardWrites(page)).saveTask({ title: 'Neu' })).toBe(true)
    await desktop.sync()
    expect((await desktop.list()).map((entry) => entry.path)).toEqual(['Hausaufgaben.fanote'])
    expect(block(await readArchiveNote((await desktop.read('Hausaufgaben.fanote')).bytes!)).tasks.map((task) => task.title)).toEqual(['Alt', 'Neu'])

    // A tab that still runs the previous build sends no header: the server refuses it, as before.
    const older = await signIn((input, init) => { const headers = new Headers(init?.headers); headers.delete('X-FaNotes-Client'); return original(input, { ...init, headers }) })
    await expect(older.create('Hausaufgaben.md', utf8('x'))).rejects.toMatchObject({ code: 'refused' })
  }, 90_000)

  /** An account of its own with one signed-in desktop app. */
  const account = async (name: string) => {
    const email = `fanote-${name}@example.test`
    globalThis.fetch = asDesktop
    try { await registerAccount(server.origin, email, PASSWORD) } finally { globalThis.fetch = original }
    const keys = await derive(server.origin, email, PASSWORD)
    const login = (fetchImpl: typeof fetch) => VaultClient.login({ email, ...keys, deviceName: 'Test' }, { origin: server.origin, store: createMemoryStore(), fetchImpl })
    return { login, desktop: await login(asDesktop) }
  }
  /** A page whose requests are recorded and whose `/changes` answers pass through `change`. */
  type Answer = { more: boolean; fanote?: { state: string; epoch: number } }
  const watched = (change: (answer: Answer) => void = () => {}) => {
    const sent: string[] = []
    const run: typeof fetch = async (input, init) => {
      const url = new URL(String(input))
      sent.push(`${init?.method ?? 'GET'} ${url.pathname.replace('/api/v1/sync', '')}${url.search}`)
      const response = await original(input, init)
      if (url.pathname !== '/api/v1/sync/changes' || !response.ok) return response
      const answer = await response.json() as Answer
      change(answer)
      return new Response(JSON.stringify(answer), { headers: { 'Content-Type': 'application/json' } })
    }
    return { run, sent, puts: () => sent.filter((line) => line.startsWith('PUT ')) }
  }

  it.each([['without a state', undefined], ['with a state this build does not know', { state: 'moved', epoch: 0 }]] as const)('a /changes answer %s: the data is read, nothing is written', async (_name, said) => {
    const { login, desktop } = await account(said ? 'strange' : 'silent')
    await desktop.create('Hausaufgaben.md', utf8(TASKS))
    await desktop.create('Leer.md', utf8(''))
    let silent = true
    const net = watched((answer) => { if (!silent) return; if (said) answer.fanote = said; else delete answer.fanote })
    const page = guardWrites(await login(net.run))
    expect(await loadOwn(page, '')).toMatchObject({ savingBlocked: true, tasksReadable: true, tasks: [{ title: 'Alt' }] })
    const failures: unknown[] = []
    const actions = actionsOn(page, failures)
    expect([await actions.saveTask({ title: 'Neu' }), await actions.setTaskDone('a', true), await actions.saveEvent(event, null)]).toEqual([false, false, false])
    expect(failures).toEqual([1, 2, 3].map(() => expect.objectContaining({ code: 'unconfirmed' })))
    await expect(saveNoteText(page, 'Leer.md', '', 'x')).rejects.toMatchObject({ code: 'unconfirmed' })
    expect((await uploadFiles(page, [new File(['x'], 'neu.md')], '', [])).failed).toEqual(['neu.md'])
    expect(net.puts()).toEqual([])
    expect(net.sent.filter((line) => line.includes('/formats'))).toEqual([])
    // The answer is complete again: the same page saves.
    silent = false
    expect(await actions.saveTask({ title: 'Neu' })).toBe(true)
    expect(await loadOwn(page, '')).toMatchObject({ savingBlocked: false })
  }, 90_000)

  it('a conversion that starts between the read and the write stops the write', async () => {
    const { login, desktop } = await account('between')
    await desktop.create('Hausaufgaben.md', utf8(TASKS))
    let armed = false
    const net = watched()
    const page = await login(async (input, init) => {
      const response = await net.run(input, init)
      // The page has just read the task list: now a desktop starts to convert the account.
      if (armed && String(input).includes('/files/')) { armed = false; await step(desktop, 'claim') }
      return response
    })
    await page.sync()
    armed = true
    const failures: unknown[] = []
    expect(await actionsOn(guardWrites(page), failures).saveTask({ title: 'Neu' })).toBe(false)
    expect(failures).toEqual([expect.objectContaining({ code: 'converting' })])
    expect(net.puts()).toEqual([])
    expect(textFrom((await desktop.read('Hausaufgaben.md')).bytes)).toBe(TASKS)
  }, 90_000)

  it('a converted account with no list yet gets an archive, never a .md', async () => {
    const { login, desktop } = await account('empty')
    const page = await login(watched().run)
    await page.sync()
    await step(desktop, 'claim')
    await step(desktop, 'progress', { done: 0, total: 0 })
    await step(desktop, 'done')
    expect(await actionsOn(guardWrites(page)).saveTask({ title: 'Erste' })).toBe(true)
    expect((await desktop.list()).map((entry) => entry.path)).toEqual(['Hausaufgaben.fanote'])
  }, 90_000)

  const paths = async (client: VaultClient) => (await client.list()).map((entry) => entry.path).sort()
  const convertedState = async (desktop: VaultClient) => { await step(desktop, 'claim'); await step(desktop, 'progress', { done: 0, total: 0 }); await step(desktop, 'done') }
  /** Converts the account as a desktop would: the archive appears, the plain file goes. */
  const convert = async (desktop: VaultClient, name: string, text: string) => {
    await step(desktop, 'claim')
    await step(desktop, 'progress', { done: 0, total: 1 })
    await desktop.create(`${name}.fanote`, await desktopArchive(name.slice(name.lastIndexOf('/') + 1), text))
    await desktop.remove(`${name}.md`)
    await step(desktop, 'done')
  }
  /** `hook` runs once, between everything the page asked before an upload and the upload itself. */
  const beforeUpload = (hook: () => Promise<void>): typeof fetch => {
    let done = false
    return async (input, init) => {
      if (init?.method === 'PUT' && !done) { done = true; await hook() }
      return original(input, init)
    }
  }
  const event = { id: 'e1', calendarId: 'personal', title: 'Training', start: '2027-01-05T18:00', end: '2027-01-05T19:00', allDay: false, location: '', notes: '', notePath: '', recurrence: 'none' as const, recurrenceUntil: null, exceptionDates: [] }
  const titles = (bytes: Uint8Array | null) => block(textFrom(bytes)).tasks.map((task) => task.title)
  const listIn = async (client: VaultClient) => (await readArchiveNote((await client.read('Hausaufgaben.fanote')).bytes!))

  it('a note saved while the account converts: nothing is written, the note does not come back', async () => {
    const { login, desktop } = await account('cross-note')
    await desktop.create('Optik.md', utf8('alt'))
    const page = await login(beforeUpload(() => convert(desktop, 'Optik', 'alt')))
    await expect(saveNoteText(guardWrites(page), 'Optik.md', 'alt', 'neu')).rejects.toMatchObject({ code: 'gone' })
    expect(await paths(desktop)).toEqual(['Optik.fanote'])
  }, 90_000)

  it('a note deleted elsewhere while it is saved stays deleted', async () => {
    const { login, desktop } = await account('cross-deleted')
    await desktop.create('Weg.md', utf8('alt'))
    const page = await login(beforeUpload(() => desktop.remove('Weg.md')))
    await expect(saveNoteText(guardWrites(page), 'Weg.md', 'alt', 'neu')).rejects.toMatchObject({ code: 'gone' })
    expect(await paths(desktop)).toEqual([])
  }, 90_000)

  it('a task saved while the account converts goes into the archive, no .md comes back', async () => {
    const { login, desktop } = await account('cross-list')
    await desktop.create('Hausaufgaben.md', utf8(TASKS))
    const page = guardWrites(await login(beforeUpload(() => convert(desktop, 'Hausaufgaben', TASKS))))
    expect(await actionsOn(page).saveTask({ title: 'Neu' })).toBe(true)
    await desktop.sync()
    expect(await paths(desktop)).toEqual(['Hausaufgaben.fanote'])
    expect(block(await listIn(desktop)).tasks.map((task) => task.title)).toEqual(['Alt', 'Neu'])
  }, 90_000)

  it('the calendar likewise', async () => {
    const { login, desktop } = await account('cross-calendar')
    const calendar = '<!-- fanotes-calendar-v1\n{"version":1,"calendars":[{"id":"personal","name":"P","color":"#000000","visible":true}],"events":[]}\n-->\n'
    await desktop.create('Kalender.md', utf8(calendar))
    const page = guardWrites(await login(beforeUpload(() => convert(desktop, 'Kalender', calendar))))
    expect(await actionsOn(page).saveEvent(event, null)).toBe(true)
    await desktop.sync()
    expect(await paths(desktop)).toEqual(['Kalender.fanote'])
    expect(await readArchiveNote((await desktop.read('Kalender.fanote')).bytes!)).toContain('Training')
  }, 90_000)

  it('a task saved while the conversion is undone goes into the .md, the archive does not come back', async () => {
    const { login, desktop } = await account('cross-undo')
    await convertedState(desktop)
    await desktop.create('Hausaufgaben.fanote', await desktopArchive('Hausaufgaben', TASKS))
    const page = guardWrites(await login(beforeUpload(async () => {
      await step(desktop, 'revert')
      await desktop.create('Hausaufgaben.md', utf8(TASKS))
      await desktop.remove('Hausaufgaben.fanote')
      await step(desktop, 'done')
    })))
    expect(await actionsOn(page).saveTask({ title: 'Neu' })).toBe(true)
    await desktop.sync()
    expect(await paths(desktop)).toEqual(['Hausaufgaben.md'])
    expect(titles((await desktop.read('Hausaufgaben.md')).bytes)).toEqual(['Alt', 'Neu'])
  }, 90_000)

  it('a late file converted in an already converted account, under an open save: no second file', async () => {
    const { login, desktop } = await account('cross-straggler')
    await convertedState(desktop)
    await desktop.create('Optik.md', utf8('alt'))
    // Converted while the save asks the server, before the upload is built.
    let armed = false
    const page = await login(async (input, init) => {
      if (armed && String(input).includes('/changes')) {
        armed = false
        await desktop.create('Optik.fanote', await desktopArchive('Optik', 'alt'))
        await desktop.remove('Optik.md')
      }
      return original(input, init)
    })
    await page.sync()
    armed = true
    await expect(saveNoteText(guardWrites(page), 'Optik.md', 'alt', 'neu')).rejects.toMatchObject({ code: 'gone' })
    expect(await paths(desktop)).toEqual(['Optik.fanote'])
  }, 90_000)

  it('a list deleted elsewhere can be started again, also when it was much larger (archive and .md)', async () => {
    const { login, desktop } = await account('again-archive')
    await convertedState(desktop)
    await desktop.create('Hausaufgaben.fanote', await desktopArchive('Hausaufgaben', TASKS, { 'pictures/a.png': crypto.getRandomValues(new Uint8Array(30_000)) }))
    await desktop.remove('Hausaufgaben.fanote')
    expect(await actionsOn(guardWrites(await login(original))).saveTask({ title: 'Neu' })).toBe(true)
    await desktop.sync()
    expect(block(await listIn(desktop)).tasks.map((task) => task.title)).toEqual(['Neu'])

    const plain = await account('again-md')
    await plain.desktop.create('Hausaufgaben.md', utf8(`${TASKS}${'Viel Text. '.repeat(3000)}`))
    await plain.desktop.remove('Hausaufgaben.md')
    expect(await actionsOn(guardWrites(await plain.login(original))).saveTask({ title: 'Neu' })).toBe(true)
    await plain.desktop.sync()
    expect(titles((await plain.desktop.read('Hausaufgaben.md')).bytes)).toEqual(['Neu'])
  }, 90_000)

  it('an upload whose answer was lost: sent again it meets itself and counts as saved, pressed again it changes nothing twice', async () => {
    const { login, desktop } = await account('lost')
    await desktop.create('Hausaufgaben.md', utf8(TASKS))
    await desktop.create('Optik.md', utf8('alt'))
    let mode: 'fine' | 'resent' | 'lost' = 'fine'
    let puts = 0
    const page = guardWrites(await login(async (input, init) => {
      if (init?.method !== 'PUT') return original(input, init)
      puts += 1
      const how = mode
      mode = 'fine'
      if (how === 'fine') return original(input, init)
      await original(input, init)
      // A browser may send an upload again by itself; or the page only learns that the network failed.
      if (how === 'resent') return original(input, init)
      throw new TypeError('network')
    }))
    mode = 'resent'
    const failures: unknown[] = []
    expect(await actionsOn(page, failures).saveTask({ title: 'Einmal' }, 'form-1')).toBe(true)
    mode = 'lost'
    expect(await actionsOn(page, failures).saveTask({ title: 'Zweimal' }, 'form-2')).toBe(false)
    expect(await actionsOn(page).saveTask({ title: 'Zweimal' }, 'form-2')).toBe(true)
    await desktop.sync()
    expect(titles((await desktop.read('Hausaufgaben.md')).bytes)).toEqual(['Alt', 'Einmal', 'Zweimal'])

    mode = 'lost'
    await expect(saveNoteText(page, 'Optik.md', 'alt', 'neu')).rejects.toMatchObject({ code: 'offline' })
    const sent = puts
    await saveNoteText(page, 'Optik.md', 'alt', 'neu')
    expect(puts).toBe(sent)

    // A tick that is there already is not written again.
    expect(await actionsOn(page).setTaskDone('a', true)).toBe(true)
    const ticked = puts
    expect(await actionsOn(page).setTaskDone('a', true)).toBe(true)
    expect(puts).toBe(ticked)
  }, 90_000)

  it('a server that does not say it takes exact uploads: the data is read, nothing is written', async () => {
    const { login, desktop } = await account('inexact')
    await desktop.create('Hausaufgaben.md', utf8(TASKS))
    const net = watched((answer) => { delete (answer as { exactBase?: boolean }).exactBase })
    const page = guardWrites(await login(net.run))
    expect(await loadOwn(page, '')).toMatchObject({ savingBlocked: true, tasks: [{ title: 'Alt' }] })
    expect(await actionsOn(page).saveTask({ title: 'Neu' })).toBe(false)
    expect(net.puts()).toEqual([])
  }, 90_000)

  it('every upload asks for the exact base', async () => {
    const { login } = await account('header')
    const seen: (string | null)[] = []
    const page = await login((input, init) => { if (init?.method === 'PUT') seen.push(new Headers(init.headers).get('X-FaNotes-Exact-Base')); return original(input, init) })
    await page.create('a.md', utf8('1'))
    await saveNoteText(page, 'a.md', '1', '2')
    expect(seen).toEqual(['1', '1'])
  }, 90_000)

  it('reads the changes again when the state differs between two pages, and gives up rather than guess', async () => {
    const { login, desktop } = await account('pages')
    await desktop.create('Hausaufgaben.md', utf8(TASKS))
    let call = 0
    let script: (answer: Answer) => void = () => {}
    const net = watched((answer) => script(answer))
    const page = await login(net.run)
    // First page: more to come. Second page: another state. Then the server's own answers.
    script = (answer) => { call += 1; if (call === 1) answer.more = true; if (call === 2) answer.fanote = { state: 'converting', epoch: 1 } }
    await page.sync()
    expect(await page.formatState()).toBe('none')
    const rounds = net.sent.filter((line) => line.startsWith('GET /changes'))
    expect(rounds).toHaveLength(3)
    expect(rounds[2]).toBe(rounds[0])
    // It never agrees.
    let turn = 0
    script = (answer) => { turn += 1; answer.more = turn % 2 === 1; answer.fanote = { state: 'none', epoch: turn % 2 } }
    await desktop.create('Notiz.md', utf8('x'))
    await desktop.create('Zwei.md', utf8('y'))
    await expect(page.sync()).rejects.toMatchObject({ code: 'unavailable' })
    expect(await page.formatState()).toBe('unknown')
  }, 90_000)
})

describe('what else a long-lived tab meets', () => {
  it('both lists missing at the first look, because a file was converted in between: looked at once more', async () => {
    const memory = new MemoryBackend({ 'Hausaufgaben.md': TASKS })
    memory.state = 'converted'
    const archive = await desktopArchive('Hausaufgaben', TASKS)
    const read = memory.read.bind(memory)
    memory.read = async (path) => {
      const found = await read(path)
      if (path === 'Hausaufgaben.fanote' && found.bytes === null && memory.files.has('Hausaufgaben.md')) { memory.put(path, archive); await memory.remove('Hausaufgaben.md') }
      return found
    }
    expect(await loadOwn(guardWrites(memory), '')).toMatchObject({ tasksReadable: true, tasks: [{ title: 'Alt' }] })
  })

  it('a stamp at the far end of what a date holds does not make a tick fail', async () => {
    const memory = new MemoryBackend({ 'Hausaufgaben.md': markdown([{ ...TASK, updatedAt: '+275760-09-13T00:00:00.000Z' }]) })
    expect(await actionsOn(memory).setTaskDone('a', true)).toBe(true)
    expect(await actionsOn(memory).deleteTask('a')).toBe(true)
  })

  it('search unpacks only the main entry, and not one that is too large', async () => {
    const build = async (text: string, extra: Record<string, Uint8Array> = {}) => (await writeFanote({ kind: 'markdown', title: 'x', created: 'a', modified: 'a', generator: { app: 'F', version: '1', platform: 'l' }, entries: { 'note.md': utf8(text), ...extra } })).bytes
    const limits = { archive: 1_000_000, unpacked: 1000, atOnce: 1 }
    const memory = new MemoryBackend({ 'klein.fanote': await build('Optik', { 'note.famd': new Uint8Array(5_000_000).fill(97) }), 'gross.fanote': await build('Optik '.repeat(1000)) })
    const texts = new Map<string, string>()
    await buildTextIndex(memory, libraryNotes(await memory.list()), texts, () => false, limits)
    expect(Object.fromEntries(texts)).toEqual({ 'klein.fanote': 'Optik', 'gross.fanote': '' })
    expect(searchLimits(true).unpacked).toBeLessThan(searchLimits(false).unpacked)
  })

  it('knows when an archive holds more than is shown', async () => {
    const generator = { app: 'F', version: '1', platform: 'l' }
    const more = async (kind: 'markdown' | 'pdf', entries: Record<string, Uint8Array>) => (await openArchiveView((await writeFanote({ kind, title: 'x', created: 'a', modified: 'a', generator, entries })).bytes)).more
    expect(await more('markdown', { 'note.md': utf8('x'), 'pictures/a.png': utf8('p') })).toBe(false)
    expect(await more('markdown', { 'note.md': utf8('x'), 'pictures/a.svg': utf8('<svg/>') })).toBe(true)
    expect(await more('markdown', { 'note.md': utf8('x'), 'files/blatt.docx': utf8('d') })).toBe(true)
    expect(await more('pdf', { 'document.pdf': utf8('%PDF'), 'side-pages.famd': utf8('ink') })).toBe(true)
    expect(await more('pdf', { 'document.pdf': utf8('%PDF') })).toBe(false)
  })
})

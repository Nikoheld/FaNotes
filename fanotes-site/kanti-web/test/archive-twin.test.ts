// A vault that keeps tasks and calendar as `.fanote` archives: the web app cannot read them yet, so it must neither
// show an empty list as if there were none nor write a `.md` beside them. Made-up data.
import { describe, expect, it } from 'vitest'
import { createOwnActions } from '../src/vault/actions'
import { guardArchivedNotes } from '../src/vault/archiveGuard'
import { MemoryBackend, type VaultBackend } from '../src/vault/backend'
import { VaultClient } from '../src/vault/client'
import { createMemoryStore } from '../src/vault/keystore'
import { emptyOwn, loadOwn, type OwnData } from '../src/vault/own'
import { uploadFiles } from '../src/vault/upload'
import { derive, registerAccount, startSyncServer } from './helpers/syncServer'

const bytes = (text: string) => new TextEncoder().encode(text)
const ARCHIVE = bytes('PK made-up archive')
const TASKS = '# Hausaufgaben\n\n<!-- fanotes-homework-v1\n{"version":1,"tasks":[{"id":"a","title":"Alt"}]}\n-->\n'
const exam = { id: 'x1', title: 'Prüfung', start: '2026-11-20T08:00', end: '2026-11-20T09:00', room: '', comment: '' }
const event = { id: 'e1', calendarId: 'personal', title: 'Training', start: '2026-11-02T18:00', end: '2026-11-02T19:00', allDay: false, location: '', notes: '', notePath: '', recurrence: 'none' as const, recurrenceUntil: null, exceptionDates: [] }
const school = { id: 'h1', courseId: 'm', courseName: 'Mathematik', title: 'Blatt', description: '', dueDate: '2026-11-20', assignedDate: '' } as never

const actionsOn = (backend: VaultBackend) => {
  let own: OwnData = emptyOwn()
  return createOwnActions(() => backend, (next) => { own = next }, () => own, { slot: '' })
}
/** Every change the pages can make to tasks and calendar. */
const writeEverything = async (backend: VaultBackend) => {
  const actions = actionsOn(backend)
  return [
    await actions.saveTask({ title: 'Neu' }), await actions.saveTask({ title: 'Geändert' }, 'a'), await actions.setTaskDone('a', true), await actions.deleteTask('a'),
    (await actions.addSchoolHomework(school)) !== 'failed', await actions.saveEvent(event, null), await actions.deleteEvent('e1'), await actions.skipOccurrence('e1', '2026-11-02'),
    (await actions.addExam(exam)) !== 'failed',
  ]
}
const names = (backend: MemoryBackend) => [...backend.files.keys()].sort()

describe('tasks and calendar kept as .fanote archives', () => {
  it('are shown as not readable instead of as empty', async () => {
    const own = await loadOwn(new MemoryBackend({ 'Hausaufgaben.fanote': ARCHIVE, 'Kalender.fanote': ARCHIVE }), '')
    expect(own).toMatchObject({ tasks: [], tasksReadable: false, calendarReadable: false })
  })

  it('are never joined by a .md, whatever the page tries to save', async () => {
    const memory = new MemoryBackend({ 'Hausaufgaben.fanote': ARCHIVE, 'Kalender.fanote': ARCHIVE })
    expect(await writeEverything(guardArchivedNotes(memory))).not.toContain(true)
    expect(names(memory)).toEqual(['Hausaufgaben.fanote', 'Kalender.fanote'])
    expect(memory.writes).toBe(0)
  })

  it('a .md left beside an archive is neither shown nor changed', async () => {
    const memory = new MemoryBackend({ 'Hausaufgaben.fanote': ARCHIVE, 'Hausaufgaben.md': TASKS })
    expect(await loadOwn(memory, '')).toMatchObject({ tasks: [], tasksReadable: false, calendarReadable: true })
    await actionsOn(guardArchivedNotes(memory)).setTaskDone('a', true)
    expect(memory.writes).toBe(0)
  })

  it('an upload named like the .md gets another name', async () => {
    const memory = new MemoryBackend({ 'Hausaufgaben.fanote': ARCHIVE })
    const summary = await uploadFiles(guardArchivedNotes(memory), [new File(['x'], 'Hausaufgaben.md')], '', ['Hausaufgaben.fanote'])
    expect(summary.uploaded).toBe(1)
    expect(names(memory)).toEqual(['Hausaufgaben 2.md', 'Hausaufgaben.fanote'])
    await expect(guardArchivedNotes(memory).create('Hausaufgaben.md', bytes('x'))).rejects.toThrow('.fanote')
  })

  it('an archive that appears between the read and the upload is seen on the second try', async () => {
    const memory = new MemoryBackend({ 'Hausaufgaben.md': TASKS })
    memory.beforeWrite = () => { memory.beforeWrite = null; memory.put('Hausaufgaben.fanote', ARCHIVE); memory.files.delete('Hausaufgaben.md') }
    expect(await actionsOn(guardArchivedNotes(memory)).saveTask({ title: 'Neu' })).toBe(false)
    expect(names(memory)).toEqual(['Hausaufgaben.fanote'])
  })

  it('an archive another device made since this page loaded is seen before the save (real sync server)', async () => {
    const server = await startSyncServer()
    try {
      await registerAccount(server.origin, 'twin@example.test', 'synthetic-test-password')
      const signIn = async () => {
        const keys = await derive(server.origin, 'twin@example.test', 'synthetic-test-password')
        return VaultClient.login({ email: 'twin@example.test', ...keys, deviceName: 'Test' }, { origin: server.origin, store: createMemoryStore() })
      }
      const page = await signIn()
      const other = await signIn()
      await page.sync()
      await other.create('Hausaufgaben.fanote', ARCHIVE)
      expect(await actionsOn(guardArchivedNotes(page)).saveTask({ title: 'Neu' })).toBe(false)
      expect((await other.list()).map((entry) => entry.path)).toEqual(['Hausaufgaben.fanote'])
    } finally { await server.close() }
  }, 60_000)

  it('a vault without archives saves as before', async () => {
    const memory = new MemoryBackend({ 'Hausaufgaben.md': TASKS })
    const actions = actionsOn(guardArchivedNotes(memory))
    expect(await actions.saveTask({ title: 'Neu' })).toBe(true)
    expect(await actions.saveEvent(event, null)).toBe(true)
    expect(names(memory)).toEqual(['Hausaufgaben.md', 'Kalender.md'])
  })
})

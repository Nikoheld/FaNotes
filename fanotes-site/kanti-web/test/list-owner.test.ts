// The lists of the app's first connection belong to one school: another school there never sees or writes them.
import { describe, expect, it } from 'vitest'
import { sameSchool } from '@shared/schulnetz-logic'
import { MemoryBackend } from '../src/vault/backend'
import { createOwnActions } from '../src/vault/actions'
import { emptyOwn, loadOwn, type OwnData } from '../src/vault/own'
import { COLORS_PATH, HYPOTHETICAL_PATH, textOf } from '../src/vault/files'
import { LIST_OWNER_DIR, recordedListSchool, schoolFolder } from '../src/vault/listOwner'

const A = 'https://www.schulnetz-ag.ch/aksa'
const B = 'https://www.schulnetz-ag.ch/kks'
const a = schoolFolder(A)
const b = schoolFolder(B)
const record = (school: string) => `${LIST_OWNER_DIR}${school}.json`
const lists = (title: string) => JSON.stringify({ version: 1, grades: [{ id: title, courseId: 'm', title, mark: 5, weight: 1 }] })
const titles = async (backend: MemoryBackend, school: string, slot: string | null = '') =>
  (await loadOwn(backend, slot, school)).hypothetical.map((grade) => grade.title)

const setup = (files: Record<string, string>, school: string, slot = '') => {
  const backend = new MemoryBackend(files)
  let own: OwnData = emptyOwn()
  const failures: unknown[] = []
  const actions = createOwnActions(() => backend, (next) => { own = next }, () => own, { slot, school, onFailure: (problem) => failures.push(problem) })
  return { backend, actions, failures, own: () => own, text: (path: string) => textOf(backend.files.get(path)?.bytes ?? null) }
}

describe('the school the first lists belong to', () => {
  it('writes one name for one school, however its address is written', () => {
    const spellings = [A, `${A}/`, 'https://schulnetz-ag.ch/aksa', 'HTTPS://Schulnetz-AG.ch/AKSA', 'https://www.schulnetz-ag.ch//aksa/index.php']
    for (const spelling of spellings) {
      expect(sameSchool(spelling, A)).toBe(true)
      expect(schoolFolder(spelling)).toBe('schulnetz-ag.ch_aksa')
    }
    expect(schoolFolder(B)).not.toBe(a)
    expect(schoolFolder('https://intranet.tam.ch/bmz')).toBe('intranet.tam.ch_bmz')
    expect(schoolFolder('')).toBe('')
  })

  it('shows another school its own lists only, and the first one finds its own again', async () => {
    const root = lists('of A')
    const { backend, actions, own, text } = setup({ [record(a)]: '{"version":1,"since":5}', [HYPOTHETICAL_PATH]: root, [COLORS_PATH]: '{"math":"#111111"}' }, b)
    expect(await titles(backend, b)).toEqual([])
    expect((await loadOwn(backend, '', b)).colors).toEqual({})
    expect(await actions.addHypothetical('m', 'of B', 4, 1)).toBe(true)
    expect(own().hypothetical.map((grade) => grade.title)).toEqual(['of B'])
    expect(text(HYPOTHETICAL_PATH)).toBe(root)
    expect(text(`.fanotes/schulnetz/schools/${b}/hypothetical.json`)).toContain('of B')
    expect(await titles(backend, a)).toEqual(['of A'])
  })

  it('leaves lists without a record where they are and does not record them itself', async () => {
    const { backend, actions } = setup({ [HYPOTHETICAL_PATH]: lists('old') }, b)
    expect(await titles(backend, b)).toEqual(['old'])
    await actions.addHypothetical('m', 'new', 4, 1)
    expect(await recordedListSchool(backend)).toBeNull()
  })

  it('records the school before the first list is written', async () => {
    const { backend, actions } = setup({}, a)
    await titles(backend, a)
    expect(await recordedListSchool(backend)).toBeNull()
    await actions.addHypothetical('m', 'first', 4, 1)
    expect(await recordedListSchool(backend)).toBe(a)
    expect(backend.files.has(HYPOTHETICAL_PATH)).toBe(true)
  })

  it('takes the older of two records, and still knows the school of a damaged one', async () => {
    const two = new MemoryBackend({ [record(a)]: '{"version":1,"since":9}', [record(b)]: '{"version":1,"since":5}' })
    expect(await recordedListSchool(two)).toBe(b)
    const damaged = new MemoryBackend({ [record(a)]: '{"vers', [`${LIST_OWNER_DIR}${b} (conflict).json`]: '{"since":1}' })
    expect(await recordedListSchool(damaged)).toBe(a)
    const oneDamaged = new MemoryBackend({ [record(a)]: '', [record(b)]: '{"version":1,"since":5}' })
    expect(await recordedListSchool(oneDamaged)).toBe(b)
  })

  it('reads a list that arrived before its record from the right place once the record is there', async () => {
    const { backend } = setup({ [HYPOTHETICAL_PATH]: lists('of A') }, b)
    expect(await titles(backend, b)).toEqual(['of A'])
    await backend.create(record(a), new TextEncoder().encode('{"version":1,"since":5}'))
    expect(await titles(backend, b)).toEqual([])
    expect(await titles(backend, a)).toEqual(['of A'])
  })

  it('leaves a further connection and a page without a school as before', async () => {
    const further = setup({ [record(a)]: '{"version":1,"since":5}' }, b, 'cabc123def')
    await further.actions.addHypothetical('m', 'x', 4, 1)
    expect(further.backend.files.has('.fanotes/schulnetz/connections/cabc123def/hypothetical.json')).toBe(true)
    const unknown = setup({ [record(a)]: '{"version":1,"since":5}', [HYPOTHETICAL_PATH]: lists('of A') }, '')
    expect(await titles(unknown.backend, '')).toEqual(['of A'])
  })
})

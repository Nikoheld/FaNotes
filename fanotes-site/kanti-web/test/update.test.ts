// A tab left open over a website update: when it reloads by itself, when it only offers to, and never in a loop.
import { describe, expect, it, vi } from 'vitest'
import { createApi } from '../src/lib/api'
import { lookForUpdate, noteReload, reloadHeld, holdReload, type UpdatePage } from '../src/lib/update'
import { MemoryBackend } from '../src/vault/backend'
import { guardWrites } from '../src/vault/writeGuard'

const storage = () => {
  const kept = new Map<string, string>()
  return { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { kept.set(key, value) } }
}
const page = (patch: Partial<UpdatePage> & { served?: string } = {}) => {
  const memory = storage()
  const reload = vi.fn()
  const served = patch.served ?? 'new'
  return { reload, page: { running: 'old', latest: async () => served, busy: () => false, reload, memory: () => memory, ...patch } satisfies UpdatePage }
}

describe('a newer version of the website', () => {
  it('is loaded by itself when nothing is open', async () => {
    const tab = page()
    expect(await lookForUpdate(tab.page)).toBe('')
    expect(tab.reload).toHaveBeenCalledTimes(1)
  })

  it('is left alone after a reload that did not bring it, until there is another one', async () => {
    let served = 'new'
    const tab = page({ latest: async () => served })
    await lookForUpdate(tab.page)
    // The reloaded page still runs "old".
    expect(await lookForUpdate(tab.page)).toBe('')
    expect(tab.reload).toHaveBeenCalledTimes(1)
    served = 'newer'
    await lookForUpdate(tab.page)
    expect(tab.reload).toHaveBeenCalledTimes(2)
    // Two servers answering in turns do not reload in turns.
    served = 'new'
    await lookForUpdate(tab.page)
    expect(tab.reload).toHaveBeenCalledTimes(2)
  })

  it('is only offered while something is open', async () => {
    const tab = page({ busy: () => true })
    expect(await lookForUpdate(tab.page)).toBe('new')
    expect(tab.reload).not.toHaveBeenCalled()
  })

  it('is only offered when the browser cannot remember the reload', async () => {
    const broken = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') } }
    for (const memory of [() => null, () => broken]) {
      const tab = page({ memory })
      expect(await lookForUpdate(tab.page)).toBe('new')
      expect(tab.reload).not.toHaveBeenCalled()
    }
    expect(noteReload(null, 'new')).toBe(false)
  })

  it('says nothing for the running commit, an unknown one, or a server that cannot be asked', async () => {
    for (const patch of [{ served: 'old' }, { served: '' }, { running: '' }, { latest: async () => { throw new Error('offline') } }]) {
      const tab = page(patch)
      expect(await lookForUpdate(tab.page)).toBe('')
      expect(tab.reload).not.toHaveBeenCalled()
    }
  })
})

describe('writes on their way hold the reload', () => {
  /** A promise that is settled from outside. */
  const gate = () => { let open = () => {}; const passed = new Promise<void>((resolve) => { open = resolve }); return { passed, open } }

  it('a save of own data, also when it fails', async () => {
    const backend = new MemoryBackend()
    const wait = gate()
    const create = backend.create.bind(backend)
    backend.create = async (path, bytes) => { await wait.passed; await create(path, bytes) }
    const saving = guardWrites(backend).create('a.md', new Uint8Array())
    expect(reloadHeld()).toBe(true)
    wait.open()
    await saving
    expect(reloadHeld()).toBe(false)
    await expect(guardWrites(backend).create('a.md', new Uint8Array())).rejects.toThrow()
    expect(reloadHeld()).toBe(false)
  })

  it('a change sent to the server, but no read', async () => {
    const wait = gate()
    const api = createApi(async () => { await wait.passed; return new Response('{}', { status: 200 }) })
    const reading = api.session()
    expect(reloadHeld()).toBe(false)
    const writing = api.startPairing()
    expect(reloadHeld()).toBe(true)
    wait.open()
    await Promise.all([reading, writing])
    expect(reloadHeld()).toBe(false)
  })

  it('a hold with a test counts only while the test says so', () => {
    let unsaved = false
    const release = holdReload(() => unsaved)
    expect(reloadHeld()).toBe(false)
    unsaved = true
    expect(reloadHeld()).toBe(true)
    release()
    expect(reloadHeld()).toBe(false)
  })
})

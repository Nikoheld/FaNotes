// An account in the new note format refuses this page's file sync (426): the client names that, and the
// vault's mode says whether the pages show it, wait for an open form, or ask to try again.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { VaultClient } from '../src/vault/client'
import { createMemoryStore } from '../src/vault/keystore'
import { openMode } from '../src/vault/store'
import { derive, registerAccount, startSyncServer, type TestServer } from './helpers/syncServer'

const EMAIL = 'refused-test@example.test'
const PASSWORD = 'synthetic-test-password'

/** The requests of `run` come from an app that knows the new format, as every device must before a conversion. */
const asCapable = async <T>(run: () => Promise<T>): Promise<T> => {
  const original = globalThis.fetch
  globalThis.fetch = (input, init) => {
    const headers = new Headers(init?.headers)
    headers.set('X-FaNotes-Client', 'desktop/1.0.0 (linux); formats=fanote1')
    return original(input, { ...init, headers })
  }
  try { return await run() } finally { globalThis.fetch = original }
}

describe('a refused account', () => {
  let server: TestServer
  beforeAll(async () => {
    process.env.FANOTES_FANOTE_MIGRATION = '1'
    server = await startSyncServer()
    await asCapable(() => registerAccount(server.origin, EMAIL, PASSWORD))
  }, 60_000)
  afterAll(async () => {
    delete process.env.FANOTES_FANOTE_MIGRATION
    await server.close()
  })

  it('is told apart from other failures: a request that does not name the format, as an older build sends it', async () => {
    const { authKey, wrappingKey } = await derive(server.origin, EMAIL, PASSWORD)
    const login = () => VaultClient.login({ email: EMAIL, authKey, wrappingKey, deviceName: 'Kanti+ im Browser · Test' }, { origin: server.origin, store: createMemoryStore() })
    const client = await asCapable(async () => {
      const signedIn = await login()
      const session = (signedIn as unknown as { session: { token: string; accountId: string } }).session
      const claim = await fetch(`${server.origin}/api/v1/sync/formats/fanote/claim`, { method: 'POST', headers: { Authorization: `Bearer ${session.token}`, 'X-FaNotes-Account': session.accountId, 'Content-Type': 'application/json' }, body: '{}' })
      expect(claim.status).toBe(200)
      return signedIn
    })
    // This build names the format and is let through; without the name the server refuses.
    await expect(client.sync()).resolves.toBeUndefined()
    const original = globalThis.fetch
    const older = await VaultClient.login({ email: EMAIL, authKey, wrappingKey, deviceName: 'Kanti+ im Browser · alt' }, { origin: server.origin, store: createMemoryStore(), fetchImpl: (input, init) => { const headers = new Headers(init?.headers); headers.delete('X-FaNotes-Client'); return original(input, { ...init, headers }) } })
    await expect(older.sync()).rejects.toMatchObject({ code: 'refused' })
    await expect(older.read('Hausaufgaben.md')).rejects.toMatchObject({ code: 'refused' })
    await expect(older.update('Hausaufgaben.md', () => new Uint8Array([1]))).rejects.toMatchObject({ code: 'refused' })
    // Signing in still works: the page reaches its own data only afterwards.
    await expect(login()).resolves.toBeInstanceOf(VaultClient)
  }, 60_000)

  it('shows the refusal, but not over a form that is open', () => {
    expect(openMode({ problem: '', loaded: false, held: false })).toBe('starting')
    expect(openMode({ problem: '', loaded: true, held: false })).toBe('ready')
    expect(openMode({ problem: 'failed', loaded: false, held: false })).toBe('unavailable')
    // What was read once stays on screen when a later refresh fails.
    expect(openMode({ problem: 'failed', loaded: true, held: false })).toBe('ready')
    expect(openMode({ problem: 'refused', loaded: false, held: false })).toBe('refused')
    expect(openMode({ problem: 'refused', loaded: true, held: false })).toBe('refused')
    expect(openMode({ problem: 'refused', loaded: true, held: true })).toBe('ready')
    expect(openMode({ problem: 'converting', loaded: true, held: false })).toBe('converting')
    expect(openMode({ problem: 'converting', loaded: true, held: true })).toBe('ready')
  })
})

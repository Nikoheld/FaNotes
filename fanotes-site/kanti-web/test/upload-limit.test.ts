// What the live site can take: nginx's limit on the encrypted body, and what the page does above it.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { deriveSyncKeys, encryptBytes, importVaultSecret, newVaultSecret } from '@sync/crypto'
import { syncBodyLimit } from '../e2e/nginx.mjs'
import { MemoryBackend } from '../src/vault/backend'
import { UPLOAD_BODY_MAX_BYTES, UPLOAD_MAX_BYTES, VaultClient } from '../src/vault/client'
import { createMemoryStore } from '../src/vault/keystore'
import { uploadFiles } from '../src/vault/upload'
import { derive, registerAccount, startSyncServer, type TestServer } from './helpers/syncServer'

const EMAIL = 'upload-limit@example.test'
const PASSWORD = 'synthetic-test-password'

it('the largest file is exactly what nginx still takes once it is encrypted', async () => {
  expect(UPLOAD_BODY_MAX_BYTES).toBe(syncBodyLimit())
  const keys = await deriveSyncKeys(await importVaultSecret(newVaultSecret()))
  expect((await encryptBytes(keys, 'a'.repeat(64), new Uint8Array(UPLOAD_MAX_BYTES))).byteLength).toBe(syncBodyLimit())
  expect((await encryptBytes(keys, 'a'.repeat(64), new Uint8Array(UPLOAD_MAX_BYTES + 1))).byteLength).toBe(syncBodyLimit() + 1)
})

describe('against the real sync API', () => {
  let server: TestServer
  const bodies: number[] = []
  let refuse = false
  const signIn = async () => {
    const { authKey, wrappingKey } = await derive(server.origin, EMAIL, PASSWORD)
    const fetchImpl: typeof fetch = async (input, init) => {
      if (init?.method !== 'PUT') return fetch(input, init)
      bodies.push((await new Response(init.body).arrayBuffer()).byteLength)
      return refuse ? new Response('<h1>413 Request Entity Too Large</h1>', { status: 413 }) : fetch(input, init)
    }
    return VaultClient.login({ email: EMAIL, authKey, wrappingKey, deviceName: 'Test' }, { origin: server.origin, store: createMemoryStore(), fetchImpl })
  }
  beforeAll(async () => { server = await startSyncServer(); await registerAccount(server.origin, EMAIL, PASSWORD) }, 60_000)
  afterAll(async () => { await server.close() })

  it('sends a file of the largest size, and does not even send one byte more', async () => {
    const client = await signIn()
    await client.create('voll.bin', new Uint8Array(UPLOAD_MAX_BYTES))
    expect(bodies).toEqual([syncBodyLimit()])
    await expect(client.create('zuviel.bin', new Uint8Array(UPLOAD_MAX_BYTES + 1))).rejects.toMatchObject({ code: 'too-large' })
    // A file that grows over the limit keeps what it was.
    await expect(client.update('voll.bin', () => new Uint8Array(UPLOAD_MAX_BYTES + 1))).rejects.toMatchObject({ code: 'too-large' })
    expect(bodies).toEqual([syncBodyLimit()])
  }, 60_000)

  it('a 413 from the server says the same', async () => {
    const client = await signIn()
    refuse = true
    try {
      await expect(client.create('klein.md', new Uint8Array([1]))).rejects.toMatchObject({ code: 'too-large' })
      expect(await uploadFiles(client, [new File(['x'], 'x.md')], '', [])).toEqual({ uploaded: 0, tooLarge: ['x.md'], failed: [] })
    } finally { refuse = false }
  }, 60_000)

  it('a picked file that is too large is not even read', async () => {
    const big = new File(['x'], 'gross.pdf')
    Object.defineProperty(big, 'size', { value: UPLOAD_MAX_BYTES + 1 })
    const read = vi.spyOn(big, 'arrayBuffer')
    expect((await uploadFiles(new MemoryBackend(), [big], '', [])).tooLarge).toEqual(['gross.pdf'])
    expect(read).not.toHaveBeenCalled()
  })
})

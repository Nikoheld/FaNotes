import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { newKdf, deriveFromPassword, fromBase64, newVaultSecret, wrapVaultSecret, unwrapVaultSecret } from '@sync/crypto'
import { VaultClient, VaultError } from '../src/vault/client'
import { createMemoryStore } from '../src/vault/keystore'
import { startSyncServer, registerAccount, derive, type TestServer } from './helpers/syncServer'

const EMAIL = 'vault-test@example.test'
const PASSWORD = 'synthetic-test-password'
const text = (bytes: Uint8Array | null) => (bytes ? new TextDecoder().decode(bytes) : null)
const enc = (value: string) => new TextEncoder().encode(value)

let server: TestServer
const signIn = async (store = createMemoryStore(), email = EMAIL) => {
  const { authKey, wrappingKey } = await derive(server.origin, email, PASSWORD)
  return VaultClient.login({ email, authKey, wrappingKey, deviceName: 'Kanti+ im Browser · Test' }, { origin: server.origin, store })
}

describe('sign-in key split', () => {
  it('splits the PBKDF2 output into a wrapping half that stays and an auth half that is sent', async () => {
    const kdf = newKdf() // what new accounts use; the floor (300_000) is the server minimum
    const first = await deriveFromPassword('pässwörd', kdf)
    const again = await deriveFromPassword('pässwörd'.normalize('NFD'), kdf)
    expect(first.authKey).toBe(again.authKey)
    expect(fromBase64(first.authKey)).toHaveLength(32)
    // The wrapping key cannot be read out, only used.
    expect(first.wrappingKey.extractable).toBe(false)
    const secret = newVaultSecret()
    const wrap = await wrapVaultSecret(secret, first.wrappingKey)
    expect(await unwrapVaultSecret(wrap, again.wrappingKey)).toEqual(secret)
    const other = await deriveFromPassword('other password', kdf)
    await expect(unwrapVaultSecret(wrap, other.wrappingKey)).rejects.toThrow()
  })
})

describe('vault client against the real sync API', () => {
  beforeAll(async () => {
    server = await startSyncServer()
    await registerAccount(server.origin, EMAIL, PASSWORD)
  }, 60_000)
  afterAll(async () => { await server.close() })

  it('signs in with the derived key, writes and reads back encrypted files, and lists their names', async () => {
    const client = await signIn()
    expect(await client.read('.fanotes/schulnetz/grade-book.json')).toMatchObject({ bytes: null, revision: 0 })
    await client.update('.fanotes/schulnetz/grade-book.json', () => enc('{"version":1}'))
    const again = await client.read('.fanotes/schulnetz/grade-book.json')
    expect(text(again.bytes)).toBe('{"version":1}')
    expect(again.revision).toBeGreaterThan(0)
    await client.create('Mathematik/Notiz.md', enc('# Hallo'))
    await expect(client.create('Mathematik/Notiz.md', enc('# Anders'))).rejects.toMatchObject({ code: 'conflict' })
    const paths = (await client.list()).map((entry) => entry.path)
    expect(paths).toEqual(expect.arrayContaining(['.fanotes/schulnetz/grade-book.json', 'Mathematik/Notiz.md']))
  }, 60_000)

  it('opens the same vault from a second device (restore and a second login)', async () => {
    const store = createMemoryStore()
    const first = await signIn(store)
    await first.update('Hausaufgaben.md', () => enc('# Hausaufgaben'))
    // A page reload: the access comes back from the key store.
    const restored = await VaultClient.restore({ origin: server.origin, store })
    expect(restored).not.toBeNull()
    expect(text((await restored!.read('Hausaufgaben.md')).bytes)).toBe('# Hausaufgaben')
    const second = await signIn()
    expect(text((await second.read('Hausaufgaben.md')).bytes)).toBe('# Hausaufgaben')
  }, 60_000)

  it('wrong password: the vault key does not open', async () => {
    const { authKey } = await derive(server.origin, EMAIL, PASSWORD)
    // The right auth key (so the server lets us in) with a wrapping key from another password cannot open the vault.
    const { wrappingKey } = await deriveFromPassword('wrong password', newKdf())
    await expect(VaultClient.login({ email: EMAIL, authKey, wrappingKey, deviceName: 'x' }, { origin: server.origin, store: createMemoryStore() })).rejects.toBeInstanceOf(VaultError)
  }, 60_000)

  it('re-applies the change to the fresh content after a stale rejection, and keeps the other writer\'s change', async () => {
    const mine = await signIn()
    const theirs = await signIn()
    const path = '.fanotes/schulnetz/hypothetical.json'
    await mine.update(path, () => enc('["a"]'))
    let interfered = false
    await mine.update(path, async (current) => {
      if (!interfered) {
        interfered = true
        // Another device writes between our read and our upload.
        await theirs.update(path, () => enc('["a","theirs"]'))
      }
      const list = JSON.parse(text(current)!) as string[]
      return enc(JSON.stringify([...list, 'mine']))
    })
    expect(JSON.parse(text((await mine.read(path)).bytes)!)).toEqual(['a', 'theirs', 'mine'])
  }, 60_000)

  it('gives up after three stale rejections and never overwrites the newer remote version', async () => {
    const mine = await signIn()
    const theirs = await signIn()
    const path = '.fanotes/schulnetz/planned-absences.json'
    await mine.update(path, () => enc('{"items":[]}'))
    let rounds = 0
    let attempts = 0
    await expect(mine.update(path, async () => {
      attempts += 1
      rounds += 1
      await theirs.update(path, () => enc(`{"items":[],"round":${rounds}}`))
      return enc('{"items":[{"id":"mine"}]}')
    })).rejects.toMatchObject({ code: 'conflict' })
    expect(attempts).toBe(3)
    expect(text((await mine.read(path)).bytes)).toBe('{"items":[],"round":3}')
  }, 60_000)

  it('sign-out ends the sync session and wipes the stored access', async () => {
    const store = createMemoryStore()
    const client = await signIn(store)
    await client.logout()
    expect(await store.load()).toBeNull()
    await expect(client.read('Hausaufgaben.md')).rejects.toMatchObject({ code: 'unauthorized' })
  }, 60_000)

  it('two reads of the list at once both see all of an account with more than one page of changes', async () => {
    // An account of its own: this many files use up much of what one account may ask in a minute.
    const email = 'vault-many@example.test'
    await registerAccount(server.origin, email, PASSWORD)
    const writer = await signIn(createMemoryStore(), email)
    for (let at = 0; at < 510; at += 30) await Promise.all(Array.from({ length: 30 }, (_, i) => writer.create(`Viele/${at + i}.txt`, enc('x'))))
    const page = await signIn(createMemoryStore(), email)
    const [one, two] = await Promise.all([page.list(), page.list()])
    const many = (entries: { path: string }[]) => entries.filter((entry) => entry.path.startsWith('Viele/')).length
    expect([many(one), many(two)]).toEqual([510, 510])
  }, 120_000)

  it('an answer that arrives late puts no older entry back', async () => {
    const other = await signIn()
    const path = 'Spaet/Notiz.md'
    await other.create(path, enc('eins'))
    let hold: Promise<void> | null = null
    let asked = 0
    const slowly: typeof fetch = async (input, init) => {
      const answer = await fetch(input, init)
      if (String(input).includes('/changes') && hold && asked++ === 0) await hold
      return answer
    }
    const { authKey, wrappingKey } = await derive(server.origin, EMAIL, PASSWORD)
    const page = await VaultClient.login({ email: EMAIL, authKey, wrappingKey, deviceName: 'Test' }, { origin: server.origin, store: createMemoryStore(), fetchImpl: slowly })
    await page.sync()
    await other.remove(path)
    let release = () => {}
    hold = new Promise<void>((resolve) => { release = resolve })
    // This answer (the note is deleted) is held back; meanwhile the note is there again and the page hears of it.
    const slow = page.sync()
    await new Promise((resolve) => setTimeout(resolve, 300))
    await other.create(path, enc('zwei'))
    const later = page.sync()
    // Give the newer answer the chance to overtake (it waits its turn when rounds run one after another).
    await Promise.race([later, new Promise((resolve) => setTimeout(resolve, 500))])
    release()
    await Promise.all([slow, later])
    expect(text((await page.read(path)).bytes)).toBe('zwei')
  }, 60_000)

  it.each([['a download that says "deleted"', 'GET'], ['its own removal', 'DELETE']])('a late answer to %s does not hide a file that was made again', async (_name, method) => {
    const other = await signIn()
    const path = `Spaet/Wieder-${method}.md`
    await other.create(path, enc('eins'))
    let armed = false
    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    let answered = () => {}
    const there = new Promise<void>((resolve) => { answered = resolve })
    const slowly: typeof fetch = async (input, init) => {
      if (!armed || !String(input).includes('/files/') || (init?.method || 'GET') !== method) return fetch(input, init)
      armed = false
      // The file is gone when this request is answered, and the answer takes a while.
      if (method === 'GET') await other.remove(path)
      const answer = await fetch(input, init)
      answered()
      await held
      return answer
    }
    const { authKey, wrappingKey } = await derive(server.origin, EMAIL, PASSWORD)
    const page = await VaultClient.login({ email: EMAIL, authKey, wrappingKey, deviceName: 'Test' }, { origin: server.origin, store: createMemoryStore(), fetchImpl: slowly })
    await page.sync()
    armed = true
    const slow = method === 'GET' ? page.read(path) : page.remove(path)
    await there
    await other.create(path, enc('zwei'))
    await page.sync()
    release()
    await slow
    expect(text((await page.read(path)).bytes)).toBe('zwei')
    expect((await page.list()).map((entry) => entry.path)).toContain(path)
  }, 60_000)
})

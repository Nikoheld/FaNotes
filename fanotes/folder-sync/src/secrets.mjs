import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { UserError } from './errors.mjs'

/**
 * How the sign-in is sealed on disk. Without `secretKeyCredential`: as on a desktop without a keychain, AES-256-GCM with
 * a random key beside it, both 0600 in the private state directory. With it: the key comes from the systemd
 * credentials directory ($CREDENTIALS_DIRECTORY, LoadCredentialEncrypted=), so the state directory alone, in a backup
 * for example, opens nothing. Then a missing credential is an error; there is no silent way back.
 */
export const createSafeStorage = (config, env = process.env) => {
  const name = config.secretKeyCredential
  if (!name) return { isEncryptionAvailable: () => false }
  const directory = env.CREDENTIALS_DIRECTORY
  if (!directory) throw new UserError(`The setting "secretKeyCredential" needs a systemd credential, but there is no credentials directory. Start this command through systemd (see the README).`)
  let material
  try { material = fs.readFileSync(path.join(directory, name)) } catch (error) { throw new UserError(`The systemd credential ${name} cannot be read (${error.code}).`) }
  if (material.length < 32) throw new UserError(`The systemd credential ${name} is too short: at least 32 random bytes.`)
  const key = Buffer.from(crypto.hkdfSync('sha256', material, Buffer.alloc(0), 'fanotes-folder-sync sign-in', 32))
  return {
    isEncryptionAvailable: () => true,
    encryptString(text) {
      const iv = crypto.randomBytes(12)
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
      const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), body])
    },
    decryptString(sealed) {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, sealed.subarray(0, 12))
      decipher.setAuthTag(sealed.subarray(12, 28))
      return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8')
    },
  }
}

const isSealed = (stateDir) => {
  let start
  try { start = fs.readFileSync(path.join(stateDir, 'sync', 'account.secret'), 'utf8').slice(0, 6) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  return start === 'safe1:'
}

/** With a credential configured, a sign-in that is stored with the key beside it is refused, not read. */
export const requireSealed = (config) => {
  if (config.secretKeyCredential && isSealed(config.stateDir) === false) throw new UserError('The sign-in is stored without the key of "secretKeyCredential" (the setting was added later). Run "logout" without that setting, then "login" with it.')
}

/**
 * The host of the desktop falls back to a key file when sealing fails. With a credential configured that would undo the
 * setting in silence: here it is an error, and nothing is stored.
 */
export const strictSecrets = (host, config, safeStorage) => {
  if (!config.secretKeyCredential) return host
  const fail = () => { throw new UserError('The sign-in cannot be sealed with the key of "secretKeyCredential". Nothing was stored.') }
  return {
    ...host,
    async readSecrets(slot) { requireSealed(config); return host.readSecrets(slot) },
    async writeSecrets(json, slot) {
      if (json !== null) {
        try { if (safeStorage.decryptString(safeStorage.encryptString(json)) !== json) fail() } catch { fail() }
      }
      await host.writeSecrets(json, slot)
      if (json !== null && isSealed(config.stateDir) === false) { await host.writeSecrets(null, slot); fail() }
    },
  }
}

'use strict'

// Copies of config.json that lie next to it keep no readable secret either: the `.corrupt-<time>` copy of a file that
// could not be read, and the temporary file of a write that was interrupted.

const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')

const DAMAGED = /^config\.json\.corrupt-[\dTZ-]+$/u
const INTERRUPTED = /^\.fanotes-\d+\.[a-f0-9]{20}\.tmp$/u
const MAX_BYTES = 4 * 1024 * 1024

/** `"key": "value"` in text that need not be valid JSON; a value cut off at the end of the file counts too. */
const valuePattern = (key) => new RegExp(`("${key}"\\s*:\\s*")((?:[^"\\\\]|\\\\.)*)("|\\\\?$)`, 'gu')

const unescaped = (raw) => {
  try { return JSON.parse(`"${raw}"`) } catch { return raw }
}

/** The readable values of `keys` in `text`. */
const readableSecrets = (text, keys, isSecret) => keys.flatMap((key) => [...text.matchAll(valuePattern(key))]
  .map((match) => ({ key, whole: match[0], head: match[1], value: unescaped(match[2]) }))
  .filter(({ value }) => value && !value.startsWith('fanotes-secret-') && isSecret(key, value)))

/**
 * Damaged copies are rewritten with their secrets sealed (nothing is thrown away: they may be all that is left of a
 * setting); interrupted writes from before `before` that hold one are deleted (the real file stands). `seal` is only
 * called when there is something to seal. Never throws.
 */
async function scrubConfigLeftovers({ directory, keys, seal, isSecret = () => true, before = Date.now(), warn = () => {} }) {
  const names = await fsp.readdir(directory).catch(() => [])
  for (const name of names) {
    const damaged = DAMAGED.test(name)
    if (!damaged && !INTERRUPTED.test(name)) continue
    const file = path.join(directory, name)
    try {
      const info = await fsp.lstat(file)
      if (!info.isFile() || info.size > MAX_BYTES || (!damaged && info.mtimeMs >= before)) continue
      let text = await fsp.readFile(file, 'utf8')
      const found = readableSecrets(text, keys, isSecret)
      if (!found.length) continue
      if (!damaged) {
        await fsp.rm(file, { force: true })
        continue
      }
      for (const { whole, head, value } of found) {
        const sealed = `${head}${await seal(value)}"`
        text = text.replace(whole, () => sealed)
      }
      const temporary = `${file}.${crypto.randomUUID()}.tmp`
      await fsp.writeFile(temporary, text, { mode: 0o600, flag: 'wx' })
      await fsp.rename(temporary, file).catch(async (error) => { await fsp.rm(temporary, { force: true }); throw error })
    } catch (error) {
      warn(`FaNotes: Eine alte Kopie der Konfiguration konnte nicht bereinigt werden: ${error?.code ?? error?.message ?? error}`)
    }
  }
}

module.exports = { scrubConfigLeftovers }

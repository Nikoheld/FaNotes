/** Folders the user keeps on this device. The rest of the vault still syncs. */

export const RECOGNITION_MODEL_SYNC_PATH = '.fanotes/recognition-model.json'

const cleanPrefix = (value: string) => value
  .replace(/\\/gu, '/')
  .replace(/^\/+/u, '')
  .replace(/\/+$/u, '')
  .trim()

const validPrefix = (prefix: string) => Boolean(prefix) && prefix.length <= 480 && !prefix.split('/').some((segment) => !segment || segment === '.' || segment === '..')

/**
 * One vault folder per line, such as `Physik/Buch`. Older versions also split on commas, so a line with a comma
 * is ambiguous ("Latein, Griechisch" may be one folder or two): it is kept local as a whole AND split, so a
 * folder the user meant to keep on this device never syncs by accident.
 */
export const syncPrefixesFromSetting = (value: unknown): string[] => {
  if (typeof value !== 'string') return []
  const seen = new Set<string>()
  const add = (raw: string) => {
    const prefix = cleanPrefix(raw).normalize('NFC')
    if (validPrefix(prefix)) seen.add(prefix)
  }
  for (const line of value.split(/[\n\r]+/u)) {
    add(line)
    if (line.includes(',')) for (const part of line.split(',')) add(part)
  }
  return [...seen].slice(0, 80)
}

export const pathIsSyncExcluded = (path: string, prefixes: readonly string[]) => {
  const normalized = path.replace(/\\/gu, '/').normalize('NFC')
  return prefixes.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`))
}

/** Adds or removes one folder line; the other lines stay as the user typed them. */
export const toggleSyncPrefix = (value: string, folder: string) => {
  const next = cleanPrefix(folder).normalize('NFC')
  const lines = String(value ?? '').split(/[\n\r]+/u).filter((line) => cleanPrefix(line))
  if (!next) return lines.join('\n')
  const without = lines.filter((line) => cleanPrefix(line).normalize('NFC') !== next)
  return (without.length === lines.length ? [...without, next] : without).join('\n')
}

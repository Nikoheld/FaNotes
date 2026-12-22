// The program files an installation of the website holds, out of a checkout: what "drift" compares against.

import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** The modules of the desktop audit the server audit needs: place in the checkout below fanotes/electron. */
export const LIBRARY = ['audit/core.cjs', 'audit/pseudonyms.cjs', 'audit/readonly.cjs', 'audit/redact.cjs', 'diagnostics.cjs', 'main-lag.cjs']

const code = /\.(?:mjs|cjs)$/u
const page = /\.(?:mjs|cjs|js|html|css)$/u

const namesIn = (directory, wanted, deep = false, prefix = '') => {
  let entries
  try { entries = readdirSync(join(directory, prefix), { withFileTypes: true }) } catch { return [] }
  return entries.flatMap((entry) => {
    const name = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) return deep && name !== 'notes' ? namesIn(directory, wanted, deep, name) : []
    return entry.isFile() && wanted.test(entry.name) && !entry.name.endsWith('.test.mjs') ? [name] : []
  })
}

/** `[[path in the installation, sha256]]`, sorted. Throws for a folder that is no checkout. */
export const programFiles = (checkout) => {
  const site = join(checkout, 'fanotes-site')
  const hash = (file) => createHash('sha256').update(readFileSync(file, 'utf8')).digest('hex')
  const top = namesIn(site, code)
  if (!top.includes('server.mjs')) throw new Error('not a checkout')
  const own = [...top, ...['scripts', 'vendor', 'site-audit'].flatMap((folder) => namesIn(join(site, folder), code).map((name) => `${folder}/${name}`)), ...namesIn(join(site, 'public'), page, true).map((name) => `public/${name}`)]
  return [
    ...own.map((name) => [name, hash(join(site, name))]),
    ...LIBRARY.map((name) => [`audit-lib/${name}`, hash(join(checkout, 'fanotes', 'electron', name))]),
  ].sort((a, b) => a[0].localeCompare(b[0]))
}

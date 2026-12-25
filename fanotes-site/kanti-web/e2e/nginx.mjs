// What the live site's nginx does that the test server has to do too, read from the config in the repo.
import { readFileSync } from 'node:fs'

const config = () => readFileSync(new URL('../../deploy/schulnetz-fasrv.conf', import.meta.url), 'utf8')
const found = (pattern) => {
  const match = pattern.exec(config())
  if (!match) throw new Error(`schulnetz-fasrv.conf: nothing matches ${pattern}`)
  return match
}

/** The policy of every response; `upgrade-insecure-requests` would turn the test server's http into https. */
export const liveCsp = () => found(/add_header Content-Security-Policy "([^"]+)" always;/u)[1].replace('; upgrade-insecure-requests', '')

/** The sync paths nginx forwards to this site; every other one is its own 404. */
export const forwardedSyncPaths = () => new RegExp(found(/location ~ "(\^\/api\/v1\/sync\/[^"]+)"/u)[1], 'u')

/** The largest request body nginx passes on to the sync API, in bytes (`m` is 1024 * 1024). */
export const syncBodyLimit = () => {
  const [, size, unit] = found(/location ~ "\^\/api\/v1\/sync\/[^"]+" \{\s+client_max_body_size (\d+)([km]);/u)
  return Number(size) * 1024 ** (unit === 'm' ? 2 : 1)
}

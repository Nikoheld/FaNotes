// The sync paths the site's nginx forwards, read from the config that is deployed (deploy/schulnetz-fasrv.conf).
import { readFileSync } from 'node:fs'

export const forwardedSyncPaths = () => {
  const config = readFileSync(new URL('../../deploy/schulnetz-fasrv.conf', import.meta.url), 'utf8')
  const found = /location ~ "(\^\/api\/v1\/sync\/[^"]+)"/u.exec(config)
  if (!found) throw new Error('The nginx config names no forwarded sync paths.')
  return new RegExp(found[1], 'u')
}

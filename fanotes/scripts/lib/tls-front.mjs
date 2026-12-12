// The desktop app only knows the public sync origin (https). For checks that need the real network path of the renderer
// (a request body of many MB, the open event stream), Chromium's own resolver sends that host to this TLS front, which
// pipes every connection to the local fanotes-site. Playwright's request routing cannot do that: it holds whole bodies.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import tls from 'node:tls'
import { SYNC_HOST } from './desktop-flow.mjs'

/** `args` go to Electron. `bytesPerSecond` (optional) slows the way to the renderer, per connection. */
export const startTlsFront = async (directory, siteOrigin, { bytesPerSecond = 0 } = {}) => {
  const key = path.join(directory, 'front-key.pem')
  const cert = path.join(directory, 'front-cert.pem')
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-keyout', key, '-out', cert, '-subj', `/CN=${SYNC_HOST}`, '-addext', `subjectAltName=DNS:${SYNC_HOST}`], { encoding: 'utf8' })
  if (made.status !== 0) throw new Error(`openssl: ${made.stderr}`)
  const sitePort = Number(new URL(siteOrigin).port)
  const sockets = new Set()
  const server = tls.createServer({ key: fs.readFileSync(key), cert: fs.readFileSync(cert), ALPNProtocols: ['http/1.1'] }, (client) => {
    const upstream = net.connect(sitePort, '127.0.0.1')
    for (const [from, to] of [[client, upstream], [upstream, client]]) {
      sockets.add(from)
      from.on('error', () => to.destroy())
      from.on('close', () => { sockets.delete(from); to.destroy() })
    }
    client.pipe(upstream)
    if (!bytesPerSecond) { upstream.pipe(client); return }
    upstream.on('data', (chunk) => {
      client.write(chunk)
      upstream.pause()
      setTimeout(() => upstream.resume(), (chunk.length / bytesPerSecond) * 1000)
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  return {
    args: [`--host-resolver-rules=MAP ${SYNC_HOST}:443 127.0.0.1:${port}`, '--ignore-certificate-errors'],
    /** Cuts every open connection (a lost network, a proxy restart). */
    dropConnections: () => { for (const socket of sockets) socket.destroy() },
    stop: () => new Promise((resolve) => { for (const socket of sockets) socket.destroy(); server.close(resolve) }),
  }
}

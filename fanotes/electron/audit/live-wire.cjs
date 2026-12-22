'use strict'

// How a tool and the running app talk: a socket in a folder only this user can open, or a named pipe on Windows. Never a
// network port. The app listens only while the access is on (live-host.cjs); the tool connects once per call
// (live-client.cjs).
//
// Where it is stands in <profile>/.audit/live.json, together with a random key that is new each time the app begins to
// listen. On Windows every user of the computer can list the names of pipes and open one for reading, and Node offers no
// way to forbid that. So the name protects nothing: both sides prove that they know the key, and before that the app
// sends nothing but a random number. The key itself is never sent.
//
//   app   { v, n }      its random number
//   tool  { n, m }      its own, and the proof over both
//   app   { m }         the proof of the app
//   tool  { tool, args, more?, via, who }
//   app   { ok, value } or { ok: false, error }; then the tool hangs up
//
// One JSON value per line, each with a limit. Nothing waits without an end: to listen, to prove, to answer, and to take
// the answer each have a time of their own (LIMITS).

const { createHmac, randomBytes, timingSafeEqual } = require('node:crypto')
const path = require('node:path')
const { auditFolder } = require('./pseudonyms.cjs')

const VERSION = 1
const LIMITS = Object.freeze({ helloBytes: 256, requestBytes: 32 * 1024, answerBytes: 8 * 1024 * 1024, listenMs: 3000, handshakeMs: 3000, answerMs: 90_000, takeMs: 10_000 })
const HEX = /^[0-9a-f]{64}$/u
const PIPE = /^\\\\\.\\pipe\\fanotes-audit-[0-9a-f]{32}$/u

const endpointFile = (userData) => path.join(auditFolder(userData), 'live.json')
const random = (bytes = 32) => randomBytes(bytes).toString('hex')
/** `side` keeps a proof of one side from being sent back as the proof of the other; `place` binds it to this socket. */
const proofOf = (key, side, place, appNumber, toolNumber) => createHmac('sha256', Buffer.from(key, 'hex')).update(JSON.stringify(['fanotes-audit', VERSION, side, place, appNumber, toolNumber])).digest('hex')
const same = (given, wanted) => typeof given === 'string' && HEX.test(given) && timingSafeEqual(Buffer.from(given, 'hex'), Buffer.from(wanted, 'hex'))
const isNumber = (value) => typeof value === 'string' && HEX.test(value)

const send = (socket, value) => { socket.write(`${JSON.stringify(value)}\n`) }

/**
 * Reads one value after the other. `next(bytes, ms)` rejects when the other side is gone, says more than `bytes`, sends
 * something that is no object, or takes longer than `ms`. What comes unasked is kept up to the limit of a request.
 */
function reader(socket) {
  let parts = []
  let size = 0
  let gone = false
  let wanted = null
  const settle = (work) => { const { timer, ...mine } = wanted; wanted = null; clearTimeout(timer); work(mine) }
  const fail = (why) => { if (wanted) settle(({ reject }) => reject(new Error(why))) }
  const look = () => {
    if (!wanted) { if (size > LIMITS.requestBytes) socket.destroy(); return }
    const at = parts.at(-1)?.indexOf(10) ?? -1
    const first = at < 0 && parts.length > 1 ? parts.findIndex((part) => part.includes(10)) : -1
    if (at < 0 && first < 0) { if (size > wanted.bytes) { fail('too long'); socket.destroy() } else if (gone) fail('gone'); return }
    const all = Buffer.concat(parts)
    const end = all.indexOf(10)
    parts = end + 1 < all.length ? [all.subarray(end + 1)] : []
    size = all.length - end - 1
    if (end > wanted.bytes) { fail('too long'); socket.destroy(); return }
    let value = null
    try { value = JSON.parse(all.toString('utf8', 0, end)) } catch { /* said below */ }
    if (!value || typeof value !== 'object' || Array.isArray(value)) { fail('no message'); socket.destroy(); return }
    settle(({ resolve }) => resolve(value))
  }
  socket.on('data', (part) => { parts.push(part); size += part.length; look() })
  const ended = () => { gone = true; look() }
  socket.once('end', ended)
  socket.once('close', ended)
  return {
    next: (bytes, ms = LIMITS.handshakeMs) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail('too late'), ms)
      wanted = { bytes, resolve, reject, timer }
      look()
    }),
  }
}

module.exports = { LIMITS, PIPE, VERSION, endpointFile, isNumber, proofOf, random, reader, same, send }

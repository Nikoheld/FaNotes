'use strict'

// A tool asks the running app (live-wire.cjs): one connection per call. The app writes the call into the access log
// itself, before it answers.

const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
const { AuditError, ERRORS } = require('./core.cjs')
const { LIMITS, PIPE, VERSION, endpointFile, isNumber, proofOf, random, reader, same, send } = require('./live-wire.cjs')
const { readOurs, readSession } = require('./session.cjs')

const LOOK_MS = 100
const WINDOWS = process.platform === 'win32'

/** Where the app listens for the access that is on now; null when it does not. */
function readEndpoint(userData) {
  let value
  try { value = JSON.parse(readOurs(endpointFile(userData))) } catch { return null }
  if (value?.v !== VERSION || typeof value.place !== 'string' || !isNumber(value.key)) return null
  // The key of another access opens nothing.
  if (typeof value.s !== 'string' || readSession(userData)?.session.id !== value.s) return null
  if (WINDOWS) return PIPE.test(value.place) ? value : null
  try {
    if (!path.isAbsolute(value.place)) return null
    const [folder, place] = [fs.lstatSync(path.dirname(value.place)), fs.lstatSync(value.place)]
    return folder.isDirectory() && folder.uid === process.getuid() && (folder.mode & 0o077) === 0 && place.isSocket() && place.uid === process.getuid() ? value : null
  } catch { return null }
}

/** Resolves to the value; throws an AuditError, with `logged` when the app wrote the call down. `stopped()`: nobody waits any more. */
async function askApp({ userData, tool, args, more, via, who, stopped = () => false, timeoutMs = LIMITS.answerMs }) {
  const endpoint = readEndpoint(userData)
  if (!endpoint) throw new AuditError('app-not-running')
  const { place, key } = endpoint
  const socket = net.connect({ path: place })
  socket.on('error', () => {})
  const watch = setInterval(() => { if (stopped()) socket.destroy() }, LOOK_MS)
  let answer
  try {
    const read = reader(socket)
    const { v, n: theirs } = await read.next(LIMITS.helloBytes, LIMITS.handshakeMs)
    if (v !== VERSION || !isNumber(theirs)) throw new Error('not the app')
    const mine = random()
    send(socket, { n: mine, m: proofOf(key, 'tool', place, theirs, mine) })
    // Nothing is asked before the other side has proved to be the app.
    if (!same((await read.next(LIMITS.helloBytes, LIMITS.handshakeMs)).m, proofOf(key, 'app', place, theirs, mine))) throw new Error('not the app')
    send(socket, { tool, args, ...(more ? { more } : {}), via, ...(typeof who === 'string' ? { who: who.slice(0, 200) } : {}) })
    answer = await read.next(LIMITS.answerBytes, timeoutMs)
  } catch {
    if (stopped()) throw new AuditError('stopped')
    // The end of the access is on the disk a moment after the connection is cut.
    await new Promise((resolve) => { setTimeout(resolve, 100) })
    // Cut in the middle: the end of the access (the caller asks why, and says that instead) or of the app.
    throw new AuditError('app-not-running', 'The app did not answer: it was closed, it hangs, or other programs keep the connection busy.', 'Try again. If it stays like this, look whether FaNotes still reacts.')
  } finally { clearInterval(watch); socket.destroy() }
  if (answer.ok === true) return answer.value
  const code = Object.hasOwn(ERRORS, answer.error?.code) ? answer.error.code : 'failed'
  const text = (value) => (typeof value === 'string' ? value.slice(0, 300) : undefined)
  throw Object.assign(new AuditError(code, text(answer.error?.message), text(answer.error?.do)), { logged: code !== 'no-log' })
}

module.exports = { askApp, readEndpoint }

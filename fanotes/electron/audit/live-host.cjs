'use strict'

// The app's side of the connection for the tools (live-wire.cjs). It exists only while the access is on: `open` comes
// after the yes of the owner or, after a crash, with the access that still goes on; `close` comes with every end. Closing
// is immediate: no call is finished, every connection is cut, and nothing of it is left on the disk.
//
// Whether the access holds is not taken from memory: `holds` looks at the session and its mark again before a call begins
// and once more before the answer goes out. And the line in the access log is written before the answer, by the app.

const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { AuditError, checkArgs, failure, failureOf } = require('./core.cjs')
const { LIMITS, VERSION, endpointFile, isNumber, proofOf, random, reader, same, send } = require('./live-wire.cjs')
const { auditFolder } = require('./pseudonyms.cjs')
const { putFile, readOurs } = require('./session.cjs')

/** Connections at once, also those that have not proved anything yet. */
const MOST = 8
/** What fits into the address of a socket (macOS 104, Linux 108, with its end). */
const LONGEST_PLACE = 100
const FOLDER = 'live'
const TEMPORARY = 'fanotes-audit-'
const OWN_TEMPORARY = /^fanotes-audit-[A-Za-z0-9]{6}$/u
const OWN_SOCKET = /^[0-9a-f]{8}$/u

const removeQuietly = (work) => { try { work() } catch { /* not there */ } }

/**
 * `options`: userData(), answer(name, args, { signal, session, more, whenLogged }) -> value, and for tests
 * platform, temporary (the folder for a profile whose path is too long), nameOf (the name of a pipe), limits.
 */
function createLiveHost(options) {
  const windows = (options.platform ?? process.platform) === 'win32'
  const limits = { ...LIMITS, ...options.limits }
  let current = null

  /** Folders for the socket, the best first. The second one is for a long path or a disk that has no sockets. */
  const homes = () => [
    () => {
      const folder = path.join(auditFolder(options.userData()), FOLDER)
      fs.mkdirSync(folder, { mode: 0o700 })
      return folder
    },
    () => fs.mkdtempSync(path.join(options.temporary ?? (process.env.XDG_RUNTIME_DIR || os.tmpdir()), TEMPORARY)),
  ]

  const listen = (server, place) => new Promise((resolve, reject) => {
    const failed = (error) => { clearTimeout(timer); server.removeListener('listening', ready); reject(error) }
    const closed = () => failed(new Error('It was closed.'))
    const ready = () => { clearTimeout(timer); server.removeListener('error', failed); server.removeListener('close', closed); resolve() }
    const timer = setTimeout(() => { server.on('error', () => {}); server.removeListener('error', failed); failed(new Error('It does not begin to listen.')) }, limits.listenMs)
    server.once('error', failed)
    // Closed before it began to listen: Node says nothing else about it.
    server.once('close', closed)
    server.once('listening', ready)
    // Never a number or an address: this is a path or the name of a pipe.
    server.listen({ path: place, readableAll: false, writableAll: false })
  })

  async function serve(own, socket) {
    const control = new AbortController()
    own.sockets.set(socket, control)
    socket.on('error', () => {})
    let limit
    /** From now on the connection lasts this long at most, whatever the other side does or leaves. */
    const atMost = (ms) => { clearTimeout(limit); if (!control.signal.aborted) limit = setTimeout(() => socket.destroy(), ms) }
    socket.once('close', () => { clearTimeout(limit); own.sockets.delete(socket); control.abort('gone') })
    if (own !== current || own.sockets.size > MOST) { socket.destroy(); return }
    const read = reader(socket)
    // The proof counts only against this limit in all, however slowly it comes.
    atMost(limits.handshakeMs)
    try {
      const mine = random()
      send(socket, { v: VERSION, n: mine })
      const { n: theirs, m } = await read.next(LIMITS.helloBytes)
      if (!isNumber(theirs) || !same(m, proofOf(own.key, 'tool', own.place, mine, theirs))) { socket.destroy(); return }
      send(socket, { m: proofOf(own.key, 'app', own.place, mine, theirs) })
      const request = await read.next(LIMITS.requestBytes)
      atMost(limits.answerMs)
      if (own !== current || !own.holds()) { socket.destroy(); return }
      const began = performance.now()
      const { toolOf } = require('./tools.cjs')
      const tool = typeof request.tool === 'string' ? toolOf(request.tool) : null
      let args
      let answer
      const then = []
      try {
        if (!tool?.live) throw new AuditError('not-found', 'No such tool.')
        args = checkArgs(tool, request.args)
        answer = { ok: true, value: await options.answer(tool.name, args, { signal: control.signal, session: own.session, more: request.more, whenLogged: (work) => then.push(work) }) }
        if (JSON.stringify(answer).length > LIMITS.answerBytes) throw new AuditError('too-large')
      } catch (error) { answer = failureOf(error) }
      if (control.signal.aborted || own !== current || !own.holds()) { socket.destroy(); return }
      if (tool) {
        try { own.log({ session: own.session, tool, args, answer, ms: performance.now() - began, via: request.via === 'mcp' ? 'mcp' : 'cli', client: { name: request.who } }) } catch { answer = failure('no-log') }
        if (answer.ok) for (const work of then) work()
      }
      // The tool hangs up once it has the answer; who does not take it keeps no place. No `end()` here: on Windows that
      // waits until the other side has read everything, and then neither `destroy()` nor the end of the app gets past it.
      atMost(limits.takeMs)
      send(socket, answer)
    } catch { socket.destroy() }
  }

  const clean = (own) => {
    removeQuietly(() => fs.unlinkSync(endpointFile(options.userData())))
    if (windows) return
    if (own?.place) removeQuietly(() => fs.unlinkSync(own.place))
    if (own?.folder) removeQuietly(() => fs.rmdirSync(own.folder))
  }
  /** What a crash left: a socket nobody listens to, and the note where it was. */
  const cleanOld = () => {
    let place = ''
    try { ({ place } = JSON.parse(readOurs(endpointFile(options.userData())))) } catch { /* nothing left */ }
    clean(null)
    if (windows) return
    if (typeof place === 'string' && path.isAbsolute(place) && OWN_TEMPORARY.test(path.basename(path.dirname(place))) && OWN_SOCKET.test(path.basename(place))) {
      removeQuietly(() => {
        const folder = fs.lstatSync(path.dirname(place))
        if (folder.isDirectory() && folder.uid === process.getuid() && (folder.mode & 0o077) === 0 && fs.lstatSync(place).isSocket()) { fs.unlinkSync(place); fs.rmdirSync(path.dirname(place)) }
      })
    }
    const folder = path.join(auditFolder(options.userData()), FOLDER)
    let names = []
    try { if (fs.lstatSync(folder).isDirectory()) names = fs.readdirSync(folder) } catch { return }
    for (const name of names) if (OWN_SOCKET.test(name)) removeQuietly(() => { if (fs.lstatSync(path.join(folder, name)).isSocket()) fs.unlinkSync(path.join(folder, name)) })
    removeQuietly(() => fs.rmdirSync(folder))
  }

  function close() {
    const own = current
    current = null
    if (!own) return
    for (const [socket, control] of [...own.sockets]) { control.abort('ended'); socket.destroy() }
    removeQuietly(() => own.server?.close())
    clean(own)
  }

  /**
   * Begins to listen for this access. Resolves to whether it does; without it the tools that read files work all the same.
   * `holds()`: whether the access still is what it was. `log(call)`: writes the line (access-log.cjs) or throws.
   */
  async function open({ session, holds, log }) {
    close()
    const own = { session, holds, log, key: random(), place: '', folder: '', server: null, sockets: new Map() }
    current = own
    cleanOld()
    // A name that somebody took before us, or a folder that has no sockets: the next one.
    for (const home of windows ? [null, null, null] : homes()) {
      const server = net.createServer({ allowHalfOpen: false }, (socket) => { void serve(own, socket) })
      server.maxConnections = MOST * 2
      let folder = ''
      let place = ''
      try {
        if (windows) place = (options.nameOf ?? (() => `\\\\.\\pipe\\fanotes-audit-${random(16)}`))()
        else {
          folder = home()
          const info = fs.lstatSync(folder)
          if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077) !== 0) throw new Error('The folder is not only ours.')
          place = path.join(folder, random(4))
          if (Buffer.byteLength(place) > LONGEST_PLACE) throw new Error('The path is too long for a socket.')
        }
        own.server = server
        own.place = place
        own.folder = folder
        await listen(server, place)
        if (own !== current) { removeQuietly(() => server.close()); if (!windows) { removeQuietly(() => fs.unlinkSync(place)); removeQuietly(() => fs.rmdirSync(folder)) } return false }
        server.on('error', () => { if (own === current) close() })
        if (!windows) fs.chmodSync(place, 0o600)
        putFile(endpointFile(options.userData()), `${JSON.stringify({ v: VERSION, s: session.id, place, key: own.key })}\n`)
        return true
      } catch {
        removeQuietly(() => server.close())
        if (place && !windows) removeQuietly(() => fs.unlinkSync(place))
        if (folder) removeQuietly(() => fs.rmdirSync(folder))
        if (own !== current) return false
        own.server = null
        own.place = ''
        own.folder = ''
      }
    }
    if (own === current) close()
    return false
  }

  /** `tidy`: takes away what a crash left, when the access did not go on after it. */
  return { open, close, tidy: () => { if (!current) cleanOld() }, listening: () => Boolean(current?.server?.listening) }
}

module.exports = { MOST, createLiveHost }

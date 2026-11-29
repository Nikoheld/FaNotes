'use strict'

// A small D-Bus implementation (little-endian, session bus over a unix socket) that is just enough to
// own a bus name and answer method calls. It exists so the system-search service needs no native module
// and no Python/GJS on the user's machine: GNOME Shell and KRunner talk plain D-Bus.
//
// Values: s/o/g strings, numbers, booleans, arrays as JS arrays, structs as JS arrays, a{kv} as a JS
// object (keys are strings) or an array of [key, value] pairs, variants as { t: '<signature>', v: value }.

const net = require('node:net')

const LITTLE = 0x6c
const TYPE = { call: 1, reply: 2, error: 3, signal: 4 }
const FIELD = { path: 1, interface: 2, member: 3, errorName: 4, replySerial: 5, destination: 6, sender: 7, signature: 8 }
const MAX_MESSAGE = 8 * 1024 * 1024

class DBusError extends Error {
  constructor(name, message) {
    super(message || name)
    this.dbusName = name
  }
}

// ── signature ───────────────────────────────────────────────────────────────

/** Parses one complete type at `pos`: { code, children?, end }. */
function parseType(sig, pos = 0) {
  const code = sig[pos]
  if (!code) throw new Error('bad signature')
  if (code === 'a') {
    const child = parseType(sig, pos + 1)
    return { code: 'a', child, end: child.end }
  }
  if (code === '(' || code === '{') {
    const close = code === '(' ? ')' : '}'
    const children = []
    let at = pos + 1
    while (sig[at] !== close) {
      if (at >= sig.length) throw new Error('bad signature')
      const child = parseType(sig, at)
      children.push(child)
      at = child.end
    }
    return { code, children, end: at + 1 }
  }
  if (!'ybnqiuxtdsogvh'.includes(code)) throw new Error('bad signature')
  return { code, end: pos + 1 }
}

function parseSignature(sig) {
  const types = []
  let at = 0
  while (at < sig.length) {
    const type = parseType(sig, at)
    types.push(type)
    at = type.end
  }
  return types
}

const ALIGN = { y: 1, b: 4, n: 2, q: 2, i: 4, u: 4, x: 8, t: 8, d: 8, s: 4, o: 4, g: 1, a: 4, '(': 8, '{': 8, v: 1, h: 4 }

// ── writer ──────────────────────────────────────────────────────────────────

class Writer {
  constructor() { this.parts = []; this.length = 0 }

  align(n) {
    const pad = (n - (this.length % n)) % n
    if (pad) this.push(Buffer.alloc(pad))
  }

  push(buffer) { this.parts.push(buffer); this.length += buffer.length }

  number(size, write, value) {
    this.align(size)
    const buffer = Buffer.alloc(size)
    write.call(buffer, value, 0)
    this.push(buffer)
  }

  string(value, lengthSize) {
    const bytes = Buffer.from(String(value), 'utf8')
    if (bytes.includes(0)) throw new Error('NUL in D-Bus string')
    this.number(lengthSize, lengthSize === 1 ? Buffer.prototype.writeUInt8 : Buffer.prototype.writeUInt32LE, bytes.length)
    this.push(bytes)
    this.push(Buffer.alloc(1))
  }

  value(type, value) {
    switch (type.code) {
      case 'y': this.number(1, Buffer.prototype.writeUInt8, value); break
      case 'b': this.number(4, Buffer.prototype.writeUInt32LE, value ? 1 : 0); break
      case 'n': this.number(2, Buffer.prototype.writeInt16LE, value); break
      case 'q': this.number(2, Buffer.prototype.writeUInt16LE, value); break
      case 'i': this.number(4, Buffer.prototype.writeInt32LE, value); break
      case 'u': this.number(4, Buffer.prototype.writeUInt32LE, value); break
      case 'x': this.number(8, Buffer.prototype.writeBigInt64LE, BigInt(value)); break
      case 't': this.number(8, Buffer.prototype.writeBigUInt64LE, BigInt(value)); break
      case 'd': this.number(8, Buffer.prototype.writeDoubleLE, value); break
      case 's': case 'o': this.string(value, 4); break
      case 'g': this.string(value, 1); break
      case 'v': {
        const inner = parseSignature(value.t)
        if (inner.length !== 1) throw new Error('bad variant')
        this.string(value.t, 1)
        this.value(inner[0], value.v)
        break
      }
      case 'a': {
        const entries = type.child.code === '{' && !Array.isArray(value) ? Object.entries(value) : value
        this.align(4)
        const lengthAt = this.parts.length
        this.push(Buffer.alloc(4))
        this.align(ALIGN[type.child.code])
        const start = this.length
        for (const entry of entries) this.value(type.child, entry)
        const size = this.length - start
        this.parts[lengthAt].writeUInt32LE(size, 0)
        break
      }
      case '(': case '{':
        this.align(8)
        type.children.forEach((child, index) => this.value(child, value[index]))
        break
      default: throw new Error('unsupported type')
    }
  }

  toBuffer() { return Buffer.concat(this.parts) }
}

function marshal(signature, values) {
  const types = parseSignature(signature)
  if (types.length !== values.length) throw new Error('signature does not match values')
  const writer = new Writer()
  types.forEach((type, index) => writer.value(type, values[index]))
  return writer.toBuffer()
}

// ── reader ──────────────────────────────────────────────────────────────────

class Reader {
  constructor(buffer, offset = 0) { this.buffer = buffer; this.pos = offset }

  align(n) { this.pos += (n - (this.pos % n)) % n }

  need(size) { if (this.pos + size > this.buffer.length) throw new Error('truncated D-Bus message') }

  string(lengthSize) {
    this.align(lengthSize)
    this.need(lengthSize)
    const length = lengthSize === 1 ? this.buffer.readUInt8(this.pos) : this.buffer.readUInt32LE(this.pos)
    this.pos += lengthSize
    this.need(length + 1)
    const text = this.buffer.toString('utf8', this.pos, this.pos + length)
    this.pos += length + 1
    return text
  }

  value(type) {
    const b = this.buffer
    const take = (size, read) => { this.align(size); this.need(size); const v = read.call(b, this.pos); this.pos += size; return v }
    switch (type.code) {
      case 'y': return take(1, Buffer.prototype.readUInt8)
      case 'b': return take(4, Buffer.prototype.readUInt32LE) !== 0
      case 'n': return take(2, Buffer.prototype.readInt16LE)
      case 'q': return take(2, Buffer.prototype.readUInt16LE)
      case 'i': return take(4, Buffer.prototype.readInt32LE)
      case 'u': case 'h': return take(4, Buffer.prototype.readUInt32LE)
      case 'x': return Number(take(8, Buffer.prototype.readBigInt64LE))
      case 't': return Number(take(8, Buffer.prototype.readBigUInt64LE))
      case 'd': return take(8, Buffer.prototype.readDoubleLE)
      case 's': case 'o': return this.string(4)
      case 'g': return this.string(1)
      case 'v': {
        const signature = this.string(1)
        const inner = parseSignature(signature)
        if (inner.length !== 1) throw new Error('bad variant')
        return { t: signature, v: this.value(inner[0]) }
      }
      case 'a': {
        this.align(4)
        this.need(4)
        const size = b.readUInt32LE(this.pos)
        this.pos += 4
        this.align(ALIGN[type.child.code])
        const end = this.pos + size
        if (size > MAX_MESSAGE || end > b.length) throw new Error('bad array length')
        const out = []
        while (this.pos < end) out.push(this.value(type.child))
        return out
      }
      case '(': case '{':
        this.align(8)
        return type.children.map((child) => this.value(child))
      default: throw new Error('unsupported type')
    }
  }
}

function unmarshal(signature, buffer, offset = 0) {
  const reader = new Reader(buffer, offset)
  return parseSignature(signature).map((type) => reader.value(type))
}

// ── messages ────────────────────────────────────────────────────────────────

const FIELD_TYPES = { 1: 'o', 2: 's', 3: 's', 4: 's', 5: 'u', 6: 's', 7: 's', 8: 'g' }

function encodeMessage({ type, flags = 0, serial, fields = {}, signature = '', values = [] }) {
  const body = signature ? marshal(signature, values) : Buffer.alloc(0)
  const headerFields = []
  for (const [name, code] of Object.entries(FIELD)) {
    if (name === 'signature') continue
    if (fields[name] !== undefined) headerFields.push([code, { t: FIELD_TYPES[code], v: fields[name] }])
  }
  if (signature) headerFields.push([FIELD.signature, { t: 'g', v: signature }])
  const writer = new Writer()
  writer.push(Buffer.from([LITTLE, type, flags, 1]))
  writer.number(4, Buffer.prototype.writeUInt32LE, body.length)
  writer.number(4, Buffer.prototype.writeUInt32LE, serial)
  writer.value(parseType('a(yv)'), headerFields)
  writer.align(8)
  return Buffer.concat([writer.toBuffer(), body])
}

/** Splits `buffer` into complete messages; returns { messages, rest }. */
function decodeMessages(buffer) {
  const messages = []
  let offset = 0
  while (buffer.length - offset >= 16) {
    if (buffer[offset] !== LITTLE) throw new Error('only little-endian D-Bus messages are supported')
    const bodyLength = buffer.readUInt32LE(offset + 4)
    const fieldsLength = buffer.readUInt32LE(offset + 12)
    const headerLength = Math.ceil((16 + fieldsLength) / 8) * 8
    if (bodyLength > MAX_MESSAGE || fieldsLength > MAX_MESSAGE) throw new Error('D-Bus message too large')
    if (buffer.length - offset < headerLength + bodyLength) break
    const message = buffer.subarray(offset, offset + headerLength + bodyLength)
    const fieldsReader = new Reader(message, 12)
    const raw = fieldsReader.value(parseType('a(yv)'))
    const fields = {}
    for (const [code, variant] of raw) {
      const name = Object.keys(FIELD).find((key) => FIELD[key] === code)
      if (name) fields[name] = variant.v
    }
    const values = fields.signature ? unmarshal(fields.signature, message.subarray(0, headerLength + bodyLength), headerLength) : []
    messages.push({ type: message[1], flags: message[2], serial: message.readUInt32LE(8), fields, values })
    offset += headerLength + bodyLength
  }
  return { messages, rest: buffer.subarray(offset) }
}

// ── connection ──────────────────────────────────────────────────────────────

function parseBusAddress(address) {
  for (const candidate of String(address ?? '').split(';')) {
    const match = /^unix:(.*)$/u.exec(candidate.trim())
    if (!match) continue
    const params = Object.fromEntries(match[1].split(',').map((pair) => {
      const at = pair.indexOf('=')
      return [pair.slice(0, at), decodeURIComponent(pair.slice(at + 1))]
    }))
    if (params.path) return params.path
    if (params.abstract) return `\0${params.abstract}`
  }
  return ''
}

const sessionAddress = () => {
  if (process.env.DBUS_SESSION_BUS_ADDRESS) return process.env.DBUS_SESSION_BUS_ADDRESS
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0
  return `unix:path=${process.env.XDG_RUNTIME_DIR || `/run/user/${uid}`}/bus`
}

/**
 * Connects to the session bus and authenticates. `handlers` maps `<path>|<interface>|<member>` to
 * `(args, message) => { signature, values } | undefined`; a thrown DBusError becomes an error reply.
 */
async function connect({ address = sessionAddress(), handlers = {}, uid = typeof process.getuid === 'function' ? process.getuid() : 0 } = {}) {
  const socketPath = parseBusAddress(address)
  if (!socketPath) throw new Error('No D-Bus session bus address.')
  const socket = net.connect(socketPath)
  await new Promise((resolve, reject) => { socket.once('connect', resolve); socket.once('error', reject) })
  let serial = 0
  const pending = new Map()
  let buffer = Buffer.alloc(0)
  let authenticated = false
  const closeHandlers = []

  const authenticate = () => new Promise((resolve, reject) => {
    let text = ''
    const onData = (chunk) => {
      text += chunk.toString('latin1')
      if (!text.includes('\r\n')) return
      socket.off('data', onData)
      if (text.startsWith('OK ')) { socket.write('BEGIN\r\n'); resolve() } else reject(new Error('D-Bus authentication failed'))
    }
    socket.on('data', onData)
    socket.write(Buffer.concat([Buffer.from([0]), Buffer.from(`AUTH EXTERNAL ${Buffer.from(String(uid)).toString('hex')}\r\n`)]))
  })
  await authenticate()
  authenticated = true

  const send = (message) => socket.write(encodeMessage({ ...message, serial: message.serial ?? ++serial }))

  const reply = (request, signature = '', values = []) => {
    if (request.flags & 1) return
    send({ type: TYPE.reply, flags: 1, fields: { replySerial: request.serial, destination: request.fields.sender }, signature, values })
  }
  const error = (request, name, text) => {
    if (request.flags & 1) return
    send({ type: TYPE.error, flags: 1, fields: { errorName: name, replySerial: request.serial, destination: request.fields.sender }, signature: 's', values: [text] })
  }

  const dispatch = async (message) => {
    if (message.type === TYPE.reply || message.type === TYPE.error) {
      const waiting = pending.get(message.fields.replySerial)
      if (waiting) {
        pending.delete(message.fields.replySerial)
        if (message.type === TYPE.error) waiting.reject(new DBusError(message.fields.errorName, String(message.values[0] ?? '')))
        else waiting.resolve(message.values)
      }
      return
    }
    if (message.type !== TYPE.call) return
    const { path, interface: iface, member } = message.fields
    if (iface === 'org.freedesktop.DBus.Peer') {
      if (member === 'Ping') { reply(message); return }
      if (member === 'GetMachineId') { reply(message, 's', ['0'.repeat(32)]); return }
    }
    const handler = handlers[`${path}|${iface}|${member}`]
    if (!handler) { error(message, 'org.freedesktop.DBus.Error.UnknownMethod', `No such method ${iface}.${member}`); return }
    try {
      const result = await handler(message.values, message)
      if (result) reply(message, result.signature, result.values)
      else reply(message)
    } catch (caught) {
      error(message, caught instanceof DBusError ? caught.dbusName : 'org.freedesktop.DBus.Error.Failed', caught instanceof Error ? caught.message : 'failed')
    }
  }

  socket.on('data', (chunk) => {
    if (!authenticated) return
    try {
      buffer = Buffer.concat([buffer, chunk])
      const decoded = decodeMessages(buffer)
      buffer = decoded.rest
      for (const message of decoded.messages) void dispatch(message)
    } catch {
      socket.destroy()
    }
  })
  socket.on('close', () => { for (const handler of closeHandlers) handler(); for (const wait of pending.values()) wait.reject(new Error('D-Bus connection closed')) })
  socket.on('error', () => {})

  const call = ({ destination, path, interface: iface, member, signature = '', values = [] }) => new Promise((resolve, reject) => {
    const id = ++serial
    pending.set(id, { resolve, reject })
    send({ type: TYPE.call, serial: id, fields: { path, interface: iface, member, destination }, signature, values })
  })

  await call({ destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'Hello' })

  /** 1 = primary owner, 2 = queued, 3 = already owned, 4 = already owner. Throws when the name is taken. */
  const requestName = async (name, flags = 4) => {
    const [code] = await call({ destination: 'org.freedesktop.DBus', path: '/org/freedesktop/DBus', interface: 'org.freedesktop.DBus', member: 'RequestName', signature: 'su', values: [name, flags] })
    if (code !== 1 && code !== 4) throw new Error(`D-Bus name ${name} is already taken`)
    return code
  }

  return {
    call,
    requestName,
    handlers,
    onClose: (handler) => closeHandlers.push(handler),
    close: () => socket.end(),
  }
}

/** `<path>|<interface>|<member>` helper for building the handlers map. */
const handlerKey = (path, iface, member) => `${path}|${iface}|${member}`

module.exports = { DBusError, TYPE, connect, decodeMessages, encodeMessage, handlerKey, marshal, parseBusAddress, sessionAddress, unmarshal }

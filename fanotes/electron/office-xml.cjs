'use strict'

// Tiny tolerant XML reader for OOXML parts. No DTDs/entities beyond the five
// predefined ones and numeric references (so no entity expansion attacks), with
// caps on depth and node count.
const MAX_NODES = 400_000
const MAX_DEPTH = 120
// Hard cap on one XML part, independent of the zip compression ratio.
const MAX_XML_CHARS = 24 * 1024 * 1024

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }
function decode(text) {
  if (!text.includes('&')) return text
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (whole, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
    }
    return ENTITIES[body.toLowerCase()] ?? whole
  })
}

const WS = /\s/u
const isSpace = (code) => code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11

/** Linear attribute reader: name = "value" | name = 'value'; anything else is skipped. */
function parseAttributes(source) {
  const attrs = {}
  const length = source.length
  let index = 0
  while (index < length) {
    while (index < length && isSpace(source.charCodeAt(index))) index += 1
    const nameStart = index
    while (index < length) {
      const ch = source[index]
      if (ch === '=' || ch === '/' || ch === '>' || WS.test(ch)) break
      index += 1
    }
    if (index === nameStart) { index += 1; continue }
    const name = source.slice(nameStart, index)
    let cursor = index
    while (cursor < length && isSpace(source.charCodeAt(cursor))) cursor += 1
    if (source[cursor] !== '=') continue
    cursor += 1
    while (cursor < length && isSpace(source.charCodeAt(cursor))) cursor += 1
    const quote = source[cursor]
    if (quote !== '"' && quote !== "'") { index = cursor; continue }
    const end = source.indexOf(quote, cursor + 1)
    if (end < 0) break
    attrs[name] = decode(source.slice(cursor + 1, end))
    index = end + 1
  }
  return attrs
}

/**
 * Index of the '>' that closes a tag whose body starts at `from`, skipping quoted
 * attribute values; -1 when the tag is not terminated. One forward pass.
 */
function findTagEnd(source, from) {
  const length = source.length
  let index = from
  while (index < length) {
    const ch = source.charCodeAt(index)
    if (ch === 62) return index
    if (ch === 34 || ch === 39) {
      const close = source.indexOf(ch === 34 ? '"' : "'", index + 1)
      if (close < 0) return -1
      index = close + 1
      continue
    }
    index += 1
  }
  return -1
}

/**
 * Returns { name, attrs, children, text } where text holds the direct character data.
 * A single linear scan: a malformed (unterminated) construct ends the document
 * instead of being re-scanned from every later '<'.
 */
function parseXml(source) {
  if (source.length > MAX_XML_CHARS) throw new Error('Das Dokument ist zu komplex.')
  const root = { name: '#root', attrs: {}, children: [], text: '' }
  const stack = [root]
  const length = source.length
  let nodes = 0
  let index = 0
  while (index < length) {
    const top = stack[stack.length - 1]
    if (source.charCodeAt(index) !== 60) {
      let next = source.indexOf('<', index)
      if (next < 0) next = length
      top.text += decode(source.slice(index, next))
      index = next
      continue
    }
    if (source.startsWith('<!--', index)) {
      const end = source.indexOf('-->', index + 4)
      if (end < 0) break
      index = end + 3
      continue
    }
    if (source.startsWith('<![CDATA[', index)) {
      const end = source.indexOf(']]>', index + 9)
      if (end < 0) break
      top.text += source.slice(index + 9, end)
      index = end + 3
      continue
    }
    const second = source[index + 1]
    if (second === '?' || second === '!') {
      const end = second === '?' ? source.indexOf('?>', index + 2) : source.indexOf('>', index + 2)
      if (end < 0) break
      index = end + (second === '?' ? 2 : 1)
      continue
    }
    const end = findTagEnd(source, index + 1)
    if (end < 0) break
    let body = source.slice(index + 1, end)
    index = end + 1
    const closing = body[0] === '/'
    if (closing) body = body.slice(1)
    const selfClosing = body.endsWith('/')
    if (selfClosing) body = body.slice(0, -1)
    let nameEnd = 0
    while (nameEnd < body.length && !isSpace(body.charCodeAt(nameEnd)) && body[nameEnd] !== '/') nameEnd += 1
    if (nameEnd === 0) continue
    if (closing) {
      if (stack.length > 1) stack.pop()
      continue
    }
    nodes += 1
    if (nodes > MAX_NODES) throw new Error('Das Dokument ist zu komplex.')
    const node = { name: body.slice(0, nameEnd), attrs: parseAttributes(body.slice(nameEnd)), children: [], text: '' }
    top.children.push(node)
    if (!selfClosing) {
      if (stack.length > MAX_DEPTH) throw new Error('Das Dokument ist zu tief verschachtelt.')
      stack.push(node)
    }
  }
  return root.children[0] ?? root
}

const child = (node, name) => node?.children.find((item) => item.name === name) ?? null
const childrenNamed = (node, name) => node ? node.children.filter((item) => item.name === name) : []
function descendants(node, name, output = []) {
  if (!node) return output
  for (const item of node.children) {
    if (item.name === name) output.push(item)
    descendants(item, name, output)
  }
  return output
}
const attr = (node, name) => node?.attrs[name]

module.exports = { parseXml, MAX_XML_CHARS, child, childrenNamed, descendants, attr, decodeXmlText: decode }

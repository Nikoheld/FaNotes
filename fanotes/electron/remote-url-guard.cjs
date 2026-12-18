'use strict'

// Guard for fetches of renderer-supplied URLs ("Einmal laden" of a web page's pictures and stylesheets): only
// http(s), and never to loopback, private, link-local, multicast, metadata or otherwise non-public addresses. The host
// is resolved here and every address must be public; redirects are followed by hand so each hop is checked again.
// Limit: the HTTP stack resolves the name again for the real request, so a DNS-rebinding server could still answer
// differently the second time; this closes the direct and redirect-based access to local services.

const dns = require('node:dns').promises
const net = require('node:net')

const MAX_REDIRECTS = 5

/** Dotted IPv4 -> 32-bit number. */
function v4ToInt(address) {
  return address.split('.').reduce((acc, part) => acc * 256 + Number(part), 0)
}

const V4_BLOCKED = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 3], // multicast, reserved and broadcast (224.0.0.0 - 255.255.255.255)
].map(([base, bits]) => [v4ToInt(base), bits])

function isBlockedV4(address) {
  const value = v4ToInt(address)
  return V4_BLOCKED.some(([base, bits]) => Math.floor(value / 2 ** (32 - bits)) === Math.floor(base / 2 ** (32 - bits)))
}

/** The 8 groups of an IPv6 address as numbers (handles `::` and an embedded dotted IPv4 tail). */
function v6Groups(address) {
  let text = address.split('%')[0].toLowerCase()
  const tail = text.match(/(\d+\.\d+\.\d+\.\d+)$/u)
  if (tail) {
    const value = v4ToInt(tail[1])
    text = `${text.slice(0, -tail[1].length)}${(Math.floor(value / 65536)).toString(16)}:${(value % 65536).toString(16)}`
  }
  const [head, rest] = text.split('::')
  const left = head ? head.split(':') : []
  const right = rest === undefined ? [] : (rest ? rest.split(':') : [])
  const fill = rest === undefined ? [] : new Array(8 - left.length - right.length).fill('0')
  return [...left, ...fill, ...right].map((group) => parseInt(group || '0', 16))
}

function isBlockedV6(address) {
  const g = v6Groups(address)
  const embeddedV4 = (a, b) => `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`
  if (g.slice(0, 5).every((x) => x === 0) && (g[5] === 0xffff || g[5] === 0)) return isBlockedV4(embeddedV4(g[6], g[7])) || (g[5] === 0 && g[6] === 0 && g[7] <= 1) // mapped, compatible, ::, ::1
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isBlockedV4(embeddedV4(g[6], g[7])) // NAT64
  if (g[0] === 0x2002) return isBlockedV4(embeddedV4(g[1], g[2])) // 6to4
  if ((g[0] & 0xfe00) === 0xfc00) return true // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true // fec0::/10 site-local (deprecated)
  if ((g[0] & 0xff00) === 0xff00) return true // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true // documentation
  return false
}

/** True for any address that is not a public unicast address (also for text that is no IP address). */
function isBlockedAddress(address) {
  const kind = net.isIP(address)
  if (kind === 4) return isBlockedV4(address)
  if (kind === 6) return isBlockedV6(address)
  return true
}

/**
 * Throws unless `value` is an http(s) URL whose host (an IP literal, or every address the name resolves to) is public.
 * `lookup` (tests) has the shape of dns.lookup(host, { all: true }).
 */
async function assertPublicUrl(value, { lookup = (host) => dns.lookup(host, { all: true, verbatim: true }), allowLoopback = false } = {}) {
  let parsed
  try { parsed = new URL(value) } catch { throw new Error('blocked: invalid URL') }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('blocked: protocol')
  const host = parsed.hostname.replace(/^\[|\]$/gu, '').replace(/\.$/u, '')
  if (!host) throw new Error('blocked: no host')
  // Test harness only (main.cjs passes it in unpackaged runs): a loopback test server stands in for the web.
  if (allowLoopback && (host === 'localhost' || (net.isIP(host) && /^(127\.|::1$)/u.test(host)))) return
  if (net.isIP(host)) {
    if (isBlockedAddress(host)) throw new Error('blocked: address')
    return
  }
  const lower = host.toLowerCase()
  if (lower === 'localhost' || lower.endsWith('.localhost')) throw new Error('blocked: address')
  const found = await lookup(host)
  const list = Array.isArray(found) ? found : [found]
  if (!list.length || list.some((entry) => isBlockedAddress(typeof entry === 'string' ? entry : entry?.address))) throw new Error('blocked: address')
}

/**
 * fetch() that checks the URL and every redirect hop with `check` (default assertPublicUrl). Redirects are followed
 * by hand (at most `maxRedirects`). Returns the final response.
 */
async function guardedFetch(url, fetch, options = {}, { check = assertPublicUrl, maxRedirects = MAX_REDIRECTS } = {}) {
  let current = url
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    await check(current)
    const response = await fetch(current, { ...options, redirect: 'manual' })
    if (![301, 302, 303, 307, 308].includes(response.status)) return response
    const location = response.headers?.get?.('location')
    try { await response.body?.cancel?.() } catch { /* ignore */ }
    if (!location) throw new Error('redirect without Location')
    current = new URL(location, current).href
  }
  throw new Error('too many redirects')
}

module.exports = { MAX_REDIRECTS, assertPublicUrl, guardedFetch, isBlockedAddress }

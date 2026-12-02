import { isIP } from 'node:net'

// Shared pieces of the per-client rate limits of every API module.
//
// rateClientKey: the key one client is limited by. IPv4-mapped IPv6 collapses to IPv4 and other IPv6 addresses
// share their /64 (one household or phone gets a whole /64, so each address in it is not a new client).
// X-Real-IP is honoured only when the TCP peer is this machine (the nginx in front of the site, which overwrites
// the header); anyone reaching the process another way is limited by the address they connect from.
//
// RateWindows: the window map of a limiter. Windows that ran out are dropped once the map grows, so a flood of
// distinct clients does not keep memory for ever.

const isLoopbackAddress = (address) => {
  const value = String(address ?? '').toLowerCase().split('%')[0]
  if (value === '::1') return true
  const v4 = value.startsWith('::ffff:') ? value.slice(7) : value
  return isIP(v4) === 4 && v4.startsWith('127.')
}

export const addressKey = (address) => {
  const value = String(address ?? '').toLowerCase().split('%')[0]
  const kind = isIP(value)
  if (kind === 4) return value
  if (kind !== 6) return 'unknown'
  if (value.startsWith('::ffff:') && isIP(value.slice(7)) === 4) return value.slice(7)
  const [head, tail] = value.split('::')
  const headGroups = head ? head.split(':') : []
  const tailGroups = tail === undefined ? [] : tail ? tail.split(':') : []
  const groups = tail === undefined ? headGroups : [...headGroups, ...Array(Math.max(0, 8 - headGroups.length - tailGroups.length)).fill('0'), ...tailGroups]
  return `${groups.slice(0, 4).map((group) => group.replace(/^0+(?=.)/u, '') || '0').join(':')}::/64`
}

export const rateClientKey = (request) => {
  const peer = String(request?.socket?.remoteAddress ?? '')
  if (!peer || isLoopbackAddress(peer)) {
    const forwarded = request?.headers?.['x-real-ip']
    if (typeof forwarded === 'string') {
      const candidate = forwarded.trim()
      if (candidate.length <= 45 && isIP(candidate.split('%')[0])) return addressKey(candidate)
    }
  }
  return peer ? addressKey(peer) : 'unknown'
}

const PRUNE_ABOVE = 10_000

/** A Map of `{ count, until }` windows that forgets ran-out windows once it holds many. */
export class RateWindows extends Map {
  constructor(pruneAbove = PRUNE_ABOVE) {
    super()
    this.pruneAbove = pruneAbove
    this.nextPrune = pruneAbove
  }

  set(key, value) {
    if (!this.has(key) && this.size >= this.nextPrune) this.prune()
    return super.set(key, value)
  }

  prune(now = Date.now()) {
    for (const [key, window] of this) {
      if (!window || !(window.until > now)) this.delete(key)
    }
    // Live windows may still fill the map: prune again only after it grew by another step.
    this.nextPrune = this.size + this.pruneAbove
  }
}

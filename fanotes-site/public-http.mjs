/** Cache and flood control for the public site. API, notes and downloads are not included. */

export const FAVICON_TARGET = '/assets/favicon.ico'
export const PUBLIC_LIMIT = 800
export const PUBLIC_WINDOW_MS = 10_000

// Only content-addressed names may be immutable: `name.4d2fbf19.700.webp`, a bundler `name-Ab12_x-9.js` hash (needs a digit, capital or underscore) or a versioned font `name.v5-3-0.woff2`. A plain name like hero-desk.webp can change in place, and so can
// one whose last 8 characters only look like a hash: a size or date (`fanotes-logo-512.png`, `icon-512x512.png`, `banner-20261128.png`).
const HASHED_ASSET = /(?:\.[0-9a-f]{8}(?:\.\d+)?\.[a-z0-9]+|-(?![a-z]*-?\d+(?:x\d+)?\.)(?=[A-Za-z0-9_-]{0,7}[\dA-Z_])[A-Za-z0-9_-]{8}\.[a-z0-9]+|\.v\d+-\d+-\d+\.[a-z0-9]+)$/u

export const publicCacheControl = (pathname) => {
  if (pathname === '/sitemap.xml' || pathname === '/robots.txt') return 'public, max-age=3600'
  if (pathname.startsWith('/assets/') || pathname.includes('/assets/')) return HASHED_ASSET.test(pathname) ? 'public, max-age=2592000, immutable' : 'public, max-age=3600'
  return 'no-cache'
}

/** Legal pages that live at `<name>/index.html` and answer 200 on the bare path too (no redirect), as store listings link them. */
export const CLEAN_PAGES = Object.freeze(['/privacy', '/delete-account'])

/** The file under public/ for a decoded request path such as `/privacy`, or null for any other path. */
export const cleanPageFile = (pathname) => (CLEAN_PAGES.includes(pathname) ? `${pathname.slice(1)}/index.html` : null)

/** Marketing documents only. A shared school address must still be able to open the site. */
export const isLimitedPublicPath = (pathname) => pathname === '/'
  || pathname === '/sitemap.xml'
  || pathname === '/robots.txt'
  || pathname === '/favicon.ico'
  || pathname === '/kantiplus'
  || pathname.startsWith('/kantiplus/')
  || CLEAN_PAGES.some((page) => pathname === page || pathname === `${page}/`)

/** First forwarded hop, or nothing. An empty result means do not limit. */
export const clientAddress = (header) => {
  const first = String(header || '').split(',')[0].trim()
  if (!first || first.length > 64) return ''
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/u.test(first)) return first
  if (/^[0-9a-f:]+$/iu.test(first) && first.includes(':')) return first
  return ''
}

export const createPublicLimiter = ({ limit = PUBLIC_LIMIT, windowMs = PUBLIC_WINDOW_MS, now = Date.now, maxKeys = 4096 } = {}) => {
  const hits = new Map()
  return ({ ip, pathname, method }) => {
    if (!ip || (method !== 'GET' && method !== 'HEAD') || !isLimitedPublicPath(pathname)) return false
    const at = now()
    let bucket = hits.get(ip)
    if (!bucket || at - bucket.start >= windowMs) {
      if (!bucket && hits.size >= maxKeys) return false
      bucket = { start: at, count: 0 }
      hits.set(ip, bucket)
    }
    bucket.count += 1
    if (hits.size > maxKeys) {
      for (const [key, value] of hits) {
        if (at - value.start >= windowMs) hits.delete(key)
        if (hits.size <= maxKeys) break
      }
    }
    return bucket.count > limit
  }
}

/** Only a GET downloads a file. A HEAD asks about it, and nothing else reaches the download routes. */
export const countsAsDownload = (method) => (method || 'GET') === 'GET'

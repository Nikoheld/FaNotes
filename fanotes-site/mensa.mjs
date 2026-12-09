// The Mensa menu (Mensa Alte Kanti, run by Compass Group) for the Kanti+ start page.
// Primary source: the public query API the menu page itself uses (anonymous GET on the same host):
// the unit "altekanti" -> its outlet -> the outlet's menus for this and next week.
// Fallback: the page is an Angular app that is server-rendered for the current day only (the active
// tab "Heute" carries a date and its menus); we parse that. Either result is merged into the last
// good result and served from a cache.
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join, resolve } from 'node:path'
import { createServiceLog, routeOf } from './service-log.mjs'

export const MENSA_HOST = 'clients.compass-group.ch'
export const MENSA_URL = `https://${MENSA_HOST}/altekanti/de/Mensa%20Alte%20Kanti`
export const MENSA_API = `https://${MENSA_HOST}/api/_Combine/`
export const MENSA_UNIT = 'altekanti'
export const MENSA_USER_AGENT = 'Kanti+ menu reader (fasrv.ch)'
export const MENSA_PATHS = ['/api/v1/schulnetz/mensa', '/api/v1/kanti-web/mensa']

const TIME_ZONE = 'Europe/Zurich'
const WEEKDAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa']
const FETCH_TIMEOUT_MS = 15_000
export const MAX_HTML_BYTES = 2 * 1024 * 1024
const HOUR_MS = 3_600_000
const RETRY_AFTER_FAILURE_MS = 10 * 60_000
/** A cache without the day the card aims at is asked again after this long (the source may publish it late). */
const MISSING_DAY_RETRY_MS = 30 * 60_000
const KEEP_DAYS_MS = 7 * 24 * HOUR_MS
/** One extra try for a timeout or a 408/429/5xx. A 4xx and a thrown application error are not retried. */
const UPSTREAM_ATTEMPTS = 2
const UPSTREAM_RETRY_MS = 250
const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504])

// Stop once the cap is passed. The rest of the body is never stored.
const readLimitedText = async (response, max) => {
  const reader = response.body?.getReader?.()
  if (!reader) {
    const body = typeof response.text === 'function' ? await response.text() : ''
    if (body.length > max) throw new Error('page too large')
    return body
  }
  const decoder = new TextDecoder('utf-8')
  let size = 0
  let body = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return body + decoder.decode()
    const bytes = value?.byteLength || 0
    size += bytes
    if (size > max) {
      if (typeof reader.cancel === 'function') await Promise.resolve(reader.cancel()).catch(() => undefined)
      throw new Error('page too large')
    }
    if (bytes) body += decoder.decode(value, { stream: true })
  }
}
// An error page is not parsed. Cancel it so the rest is not kept.
const releaseUnread = async (response) => {
  const reader = response?.body?.getReader?.()
  if (reader && typeof reader.cancel === 'function') await Promise.resolve(reader.cancel()).catch(() => undefined)
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', eacute: 'é', egrave: 'è', agrave: 'à' }
const decode = (value) => value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/giu, (whole, name) => {
  if (name[0] === '#') {
    const code = name[1].toLowerCase() === 'x' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
    return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' '
  }
  return ENTITIES[name] ?? whole
})
const text = (html) => decode(String(html || '').replace(/<!--.*?-->/gsu, '').replace(/<[^>]*>/gu, ' ')).replace(/\s+/gu, ' ').trim()
const price = (value) => {
  const match = /(\d+(?:[.,]\d{1,2})?)/u.exec(String(value || ''))
  if (!match) return null
  const number = Number(match[1].replace(',', '.'))
  return Number.isFinite(number) ? number : null
}

const pad = (number) => String(number).padStart(2, '0')
const isoDate = (year, month, day) => `${year}-${pad(month)}-${pad(day)}`
const weekdayOf = (date) => WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()]

/** Date and time parts of an instant in Europe/Zurich. */
export const zurichParts = (instant) => {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  }).formatToParts(instant).map((part) => [part.type, part.value]))
  const date = `${parts.year}-${parts.month}-${parts.day}`
  return { date, hour: Number(parts.hour), minute: Number(parts.minute), weekday: WEEKDAYS[new Date(`${date}T12:00:00Z`).getUTCDay()] }
}

const parseMenu = (item) => {
  const name = text((/<h3[^>]*>(.*?)<\/h3>/isu.exec(item) || [])[1])
  if (!name) return null
  const afterName = item.slice(item.search(/<\/h3>/iu) + 5)
  const description = text((/<p[^>]*>(.*?)<\/p>/isu.exec(afterName.split(/class="[^"]*price-wrapper/u)[0]) || [])[1])
  const label = text((/<li[^>]*class="[^"]*menuline[^"]*"[^>]*>(.*?)<\/li>/isu.exec(item) || [])[1])
  const main = /<p[^>]*class="[^"]*\bmain\b[^"]*"[^>]*>(.*?)<\/p>/isu.exec(item)
  const small = /<p[^>]*class="[^"]*\bsmall\b[^"]*"[^>]*>(.*?)<\/p>/isu.exec(item)
  return { name, description, label, price: price(text(main?.[1])), studentPrice: price(text(small?.[1])) }
}

/** Parses the menu page. Never throws; unusable input gives { days: [] }. */
export const parseMensaHtml = (html) => {
  try {
    const source = String(html || '')
    const bodies = source.split(/<mat-tab-body\b/iu).slice(1)
    const days = []
    for (const body of bodies) {
      const dateMatch = /<div[^>]*class="[^"]*\bdate\b[^"]*"[^>]*>\s*<p[^>]*>\s*(\d{1,2})\.(\d{1,2})\.(\d{2}|\d{4})\s*<\/p>/iu.exec(body)
      if (!dateMatch) continue // a tab that is not rendered (no date) says nothing about its day
      const year = dateMatch[3].length === 2 ? 2000 + Number(dateMatch[3]) : Number(dateMatch[3])
      const month = Number(dateMatch[2])
      const dayOfMonth = Number(dateMatch[1])
      if (month < 1 || month > 12 || dayOfMonth < 1 || dayOfMonth > 31) continue
      const date = isoDate(year, month, dayOfMonth)
      const weekday = weekdayOf(date)
      if (!weekday || Number.isNaN(Date.parse(`${date}T12:00:00Z`)) || weekday === 'Sa' || weekday === 'So') continue
      const rest = body.slice(dateMatch.index + dateMatch[0].length)
      const items = rest.split(/<div[^>]*class="[^"]*\blist-item\b[^"]*"[^>]*>/iu).slice(1)
      const menus = items.map(parseMenu).filter(Boolean)
      const note = menus.length ? '' : text(rest.replace(/<\/mat-tab-body>[\s\S]*$/iu, '')).slice(0, 200)
      days.push({ date, weekday, closed: menus.length === 0, note, menus })
    }
    return { days }
  } catch {
    return { days: [] }
  }
}

const languageText = (value) => {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed.startsWith('{')) return trimmed.replace(/\s+/gu, ' ')
  try {
    const parsed = JSON.parse(trimmed)
    const picked = typeof parsed?.DE === 'string' ? parsed.DE : Object.values(parsed || {}).find((entry) => typeof entry === 'string')
    return String(picked || '').replace(/\s+/gu, ' ').trim()
  } catch {
    return trimmed
  }
}
const apiPrice = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null)

/** One query of the menu API: the table plus the base64 of the url-encoded "limit-offset/order/columns/where" text. */
export const mensaQuery = (table, columns, where = [], limit = 100, order = '') => {
  const text = [`${limit}-0`, order, columns.join('&'), ...(where.length ? [where.map(([column, operator, value]) => `${column}=${operator}:{{${value}}}`).join('&')] : [])].join('/')
  return `${table}/${Buffer.from(encodeURIComponent(text), 'binary').toString('base64')}`
}
const apiRows = (body) => {
  const data = body && typeof body === 'object' ? body.data : null
  const rows = data && typeof data === 'object' ? Object.values(data)[0] : null
  if (body?.status !== 'OK' || !Array.isArray(rows)) throw new Error('unexpected API answer')
  return rows
}

/** Parses the menu API answer for the menus query. Never throws; unusable input gives { days: [] }. */
export const parseMensaApi = (body) => {
  try {
    const byDate = new Map()
    for (const row of apiRows(body)) {
      const instant = new Date(row?.MenuDate1)
      if (Number.isNaN(instant.getTime())) continue
      const { date, weekday } = zurichParts(instant)
      if (weekday === 'Sa' || weekday === 'So') continue
      const name = languageText(row.MenuIngredients1)
      if (!name) continue
      const description = [row.MenuIngredients2, row.MenuIngredients3, row.MenuIngredients4].map(languageText).filter(Boolean).join(' ')
      const menu = { name, description, label: languageText(row.Menuline?.MenulineLabel1), price: apiPrice(row.MenuPrice1), studentPrice: apiPrice(row.MenuPrice2) }
      if (!byDate.has(date)) byDate.set(date, { date, weekday, closed: false, note: '', menus: [] })
      byDate.get(date).menus.push({ order: Number(row.MenuOrder1) || 0, menu })
    }
    const days = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)).map((day) => ({
      ...day, menus: day.menus.sort((a, b) => a.order - b.order).map((entry) => entry.menu),
    }))
    return { days }
  } catch {
    return { days: [] }
  }
}

const addDays = (date, count) => {
  const value = new Date(`${date}T12:00:00Z`)
  value.setUTCDate(value.getUTCDate() + count)
  return value.toISOString().slice(0, 10)
}

/** The date the menu card aims at: today in Zurich, after 14:00 or on a weekend the next school day. */
export const mensaTargetDate = (now = new Date()) => {
  const local = zurichParts(now)
  let target = local.date
  if (local.weekday === 'Sa' || local.weekday === 'So' || local.hour >= 14) {
    do { target = addDays(target, 1) } while (['Sa', 'So'].includes(weekdayOf(target)))
  }
  return target
}

/** Today's day; after 14:00 Zurich or on a weekend the next school day's. null when not known. */
export const pickMensaDay = (days, now = new Date()) => {
  const list = Array.isArray(days) ? days : []
  const target = mensaTargetDate(now)
  return list.find((day) => day?.date === target) || null
}

/** The cache is old: 3 hours on school days 06-15 Zurich time, 12 hours otherwise. */
const isAged = (fetchedAtMs, nowDate) => {
  if (!fetchedAtMs) return true
  const local = zurichParts(nowDate)
  const schoolHours = local.weekday !== 'Sa' && local.weekday !== 'So' && local.hour >= 6 && local.hour < 15
  return nowDate.getTime() - fetchedAtMs > (schoolHours ? 3 : 12) * HOUR_MS
}

/** Due when aged, or when the cache lacks the target day and the last good fetch is 30 minutes old. */
const needsRefresh = (fetchedAtMs, nowDate, days = []) => {
  if (isAged(fetchedAtMs, nowDate)) return true
  const missing = !pickMensaDay(days, nowDate)
  return missing && nowDate.getTime() - fetchedAtMs >= MISSING_DAY_RETRY_MS
}

export const createMensa = (options = {}) => {
  const fetchImpl = options.fetch || globalThis.fetch
  const readFile = options.readFile || ((path, encoding) => fs.readFile(path, encoding))
  const now = options.now || (() => new Date())
  const sleep = options.sleep || ((ms) => new Promise((done) => setTimeout(done, ms)))
  const root = resolve(options.root || process.env.FANOTES_SCHULNETZ_DIR || '/var/lib/fanotes-schulnetz')
  const log = options.log || ((level, message) => console.log(`${now().toISOString()} mensa ${level} ${message}`))
  // Production emits one JSON line per upstream call. Tests pass jsonLog when they want the lines.
  const events = options.jsonLog || createServiceLog('mensa', (line) => {
    if (process.env.NODE_ENV === 'production') console.log(line)
  }, now)
  const file = join(root, 'mensa.json')
  let cache = null // { fetchedAt, days }
  let loaded = false
  let loading = null
  let diskBlocked = false
  let lastFailureAt = 0
  let lastFailed = false
  let inflight = null

  const mergeDisk = (value) => {
    const merged = new Map()
    for (const day of value.days) if (day?.date) merged.set(day.date, day)
    for (const day of cache.days) if (day?.date) merged.set(day.date, day)
    cache = {
      fetchedAt: cache.fetchedAt || value.fetchedAt,
      days: [...merged.values()].sort((left, right) => left.date.localeCompare(right.date)),
    }
  }

  // One load at a time. A refresh that finishes first must not be replaced by the older disk copy.
  const load = () => {
    if (loaded) return Promise.resolve()
    if (!loading) {
      loading = (async () => {
        try {
          const value = JSON.parse(await readFile(file, 'utf8'))
          const plain = (item) => typeof item === 'object' && item !== null && !Array.isArray(item)
          const dayKnown = (day) => plain(day) && typeof day.date === 'string' && day.date && (day.menus == null || (Array.isArray(day.menus) && day.menus.every(plain)))
          const known = plain(value) && Array.isArray(value.days) && typeof value.fetchedAt === 'string' && value.days.every(dayKnown)
          // A missing or broken file can start again. A file that is there but not this menu must not look empty, or the next refresh replaces it.
          if (!known) {
            diskBlocked = true
            return
          }
          const blocked = diskBlocked
          if (!cache) cache = { fetchedAt: value.fetchedAt, days: value.days }
          else if (blocked) mergeDisk(value)
          diskBlocked = false
          loaded = true
        } catch (error) {
          // A missing or broken file can start again. A read error must not be replaced by a new menu.
          if (error?.code === 'ENOENT' || error instanceof SyntaxError) {
            diskBlocked = false
            loaded = true
          } else {
            diskBlocked = true
          }
        } finally {
          loading = null
        }
      })()
    }
    return loading
  }

  const save = async () => {
    if (diskBlocked) return
    const temporary = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    try {
      await fs.mkdir(root, { recursive: true })
      await fs.writeFile(temporary, JSON.stringify(cache), { mode: 0o600 })
      await fs.rename(temporary, file)
    } catch (error) {
      await fs.rm(temporary, { force: true }).catch(() => undefined)
      log('warn', `cache not saved: ${error?.code || 'error'}`)
    }
  }

  const retryableThrow = (error) => error?.name === 'TimeoutError' || error?.name === 'AbortError' || error instanceof TypeError
  // The menu API puts its filter in the path. Keep the table name and drop that blob.
  const mensaRoute = (url) => routeOf(url).replace(/(\/api\/_Combine\/[^/]+)\/.+$/u, '$1')
  const getText = async (url) => {
    if (url.protocol !== 'https:' || url.hostname !== MENSA_HOST) throw new Error('unexpected host')
    const route = mensaRoute(url)
    const requestId = events.requestId()
    let last = null
    for (let attempt = 1; attempt <= UPSTREAM_ATTEMPTS; attempt += 1) {
      const started = now().getTime()
      const elapsed = () => Math.max(0, now().getTime() - started)
      try {
        const response = await fetchImpl(url, {
          method: 'GET',
          redirect: 'manual',
          headers: { 'User-Agent': MENSA_USER_AGENT, Accept: 'text/html,application/json' },
          signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        })
        if (!response.ok) {
          await releaseUnread(response)
          last = Object.assign(new Error(`HTTP ${response.status}`), { status: response.status })
          events.warn({ requestId, method: 'GET', route, status: response.status, attempt, error: 'Error', ms: elapsed() })
          if (!RETRY_STATUS.has(response.status) || attempt === UPSTREAM_ATTEMPTS) throw last
        } else {
          const body = await readLimitedText(response, MAX_HTML_BYTES)
          events.info({ requestId, method: 'GET', route, status: response.status || 200, attempt, ms: elapsed() })
          return body
        }
      } catch (error) {
        if (error === last) throw error
        last = error
        events.warn({ requestId, method: 'GET', route, status: Number(error?.status) || 0, attempt, error: String(error?.name || 'error'), ms: elapsed() })
        if (!retryableThrow(error) || attempt === UPSTREAM_ATTEMPTS) throw error
      }
      await sleep(UPSTREAM_RETRY_MS)
    }
    throw last
  }
  const download = () => getText(new URL(MENSA_URL))

  // Ids of the unit and its outlet are looked up once and kept until a request fails.
  let outletId = null
  const queryApi = async (query) => apiRows(JSON.parse(await getText(new URL(`${MENSA_API}${query}`))))
  const downloadApi = async () => {
    try {
      if (!outletId) {
        const units = await queryApi(mensaQuery('Unit', ['ID', 'UnitName1'], [['UnitWebsite1', 'eq', MENSA_UNIT]], 1))
        const unit = Number(units[0]?.ID)
        if (!Number.isInteger(unit) || unit <= 0) throw new Error('unit not found')
        const outlets = await queryApi(mensaQuery('Outlet', ['ID', 'OutletName1', 'OutletWeekdays1'], [['Unit', 'eq', unit]], 20, '+OutletOrder1'))
        const outlet = Number(outlets[0]?.ID)
        if (!Number.isInteger(outlet) || outlet <= 0) throw new Error('outlet not found')
        outletId = outlet
      }
      // From Monday of this week to the end of next week.
      const today = zurichParts(now()).date
      const monday = addDays(today, -((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7))
      const columns = ['ID', 'MenuDate1', 'MenuIngredients1', 'MenuIngredients2', 'MenuIngredients3', 'MenuIngredients4', 'MenuPrice1', 'MenuPrice2', 'Menuline.MenulineLabel1', 'MenuOrder1']
      const query = mensaQuery('Menu', columns, [['MenuDate1', 'bt', `${monday}|${addDays(monday, 13)}`], ['Outlet', 'eq', outletId]], 100, '+MenuDate1&+MenuOrder1')
      const parsed = parseMensaApi(JSON.parse(await getText(new URL(`${MENSA_API}${query}`))))
      if (!parsed.days.length) throw new Error('no menus in API answer')
      return parsed
    } catch (error) {
      outletId = null
      throw error
    }
  }

  /** The API first; when it fails the server-rendered page (today only). */
  const readMenus = async () => {
    try {
      return await downloadApi()
    } catch (error) {
      log('warn', `menu API failed, using the page: ${error?.name || 'error'}`)
      return parseMensaHtml(await download())
    }
  }

  const refresh = () => {
    if (inflight) return inflight
    inflight = (async () => {
      try {
        const parsed = await readMenus()
        if (!parsed.days.length) throw new Error('no menu days found')
        const instant = now()
        const keepFrom = zurichParts(new Date(instant.getTime() - KEEP_DAYS_MS)).date
        const merged = new Map()
        for (const day of cache?.days || []) if (day?.date >= keepFrom) merged.set(day.date, day)
        for (const day of parsed.days) merged.set(day.date, day)
        cache = { fetchedAt: instant.toISOString(), days: [...merged.values()].sort((a, b) => a.date.localeCompare(b.date)) }
        lastFailed = false
        await save()
      } catch (error) {
        lastFailed = true
        lastFailureAt = now().getTime()
        log('warn', `refresh failed: ${error?.name || 'error'}`)
      } finally {
        inflight = null
      }
    })()
    return inflight
  }

  const body = () => {
    const instant = now()
    const days = cache?.days || []
    const stale = !cache || lastFailed || isAged(Date.parse(cache.fetchedAt), instant)
    return { fetchedAt: cache?.fetchedAt || null, stale, day: pickMensaDay(days, instant), days }
  }

  /** Reads the cache; starts at most one background refresh when it is due. Waits only when nothing is cached. */
  const get = async () => {
    await load()
    const instant = now()
    const due = needsRefresh(cache ? Date.parse(cache.fetchedAt) : 0, instant, cache?.days)
      && !(lastFailed && instant.getTime() - lastFailureAt < RETRY_AFTER_FAILURE_MS)
    if (due) {
      const running = refresh()
      if (!cache) await running
    }
    return body()
  }

  const send = (response, status, value, headers = {}) => {
    const payload = JSON.stringify(value)
    response.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(payload),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...headers,
    })
    response.end(payload)
  }

  const handle = async (request, response, url) => {
    if (!MENSA_PATHS.includes(url.pathname.replace(/\/+$/u, ''))) return false
    if (request.method !== 'GET') {
      send(response, 405, { error: 'Nur GET ist erlaubt.' }, { Allow: 'GET' })
      return true
    }
    send(response, 200, await get())
    return true
  }

  return { get, handle, idle: async () => { if (inflight) await inflight } }
}

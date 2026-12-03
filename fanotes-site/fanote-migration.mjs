// The .fanote migration gate on the sync server (fanotes/docs/FANOTE_FORMAT.md, section 11.2).
//
// The server never reads a note. It only coordinates which devices of an account can read `.fanote` archives
// and which one of them converts the vault:
//   - every capable client sends `X-FaNotes-Client: <product>/<version> (<platform>); formats=fanote1`;
//   - the parsed header is kept per device (`account.devices[id].client`), written only when it changes;
//   - the account carries one migration record (`account.formats.fanote`) with a state machine
//       none → pending → leader-leased → converting → converted
//     plus `reverting` (convert back), a leader lease and idempotent transitions;
//   - once a leader holds the lease (and until a revert finishes), file sync from a request without `fanote1`
//     is refused with 426, so an old app can never edit or receive half-converted notes.
// Everything lives in account.json, which sync-api.mjs writes atomically under the account lock, so the state
// survives restarts like the rest of the account.
import { randomBytes } from 'node:crypto'

export const FANOTE_FORMAT = 'fanote1'
export const FANOTE_STATES = Object.freeze(['none', 'pending', 'leader-leased', 'converting', 'converted', 'reverting'])

// States in which a leader works on the vault (or did), so old clients must not sync files.
const GATED_STATES = new Set(['leader-leased', 'converting', 'converted', 'reverting'])
// States in which one device holds (or held) the lease.
const LEASED_STATES = new Set(['leader-leased', 'converting', 'reverting'])

const PRODUCTS = new Set(['desktop', 'tablet', 'android', 'kantiplus', 'web', 'kanti-web'])
const PLATFORMS = new Set(['linux', 'windows', 'win32', 'macos', 'darwin', 'android', 'ios', 'web'])
const HEADER_PATTERN = /^([a-z][a-z-]{1,15})\/(\S{1,64}) \(([a-z0-9]{2,12})\)((?:; ?[^;]{1,96}){0,8})$/u
const VERSION_PATTERN = /^\d{1,5}(?:\.\d{1,5}){0,3}(?:-[0-9A-Za-z.-]{1,32})?(?:\+[0-9A-Za-z.-]{1,32})?$/u
const PARAM_PATTERN = /^([a-z][a-z0-9-]{0,15})=([A-Za-z0-9.,_-]{1,64})$/u
const FORMAT_PATTERN = /^[a-z][a-z0-9]{0,15}$/u
const MAX_FORMATS = 8
const MAX_HEADER_LENGTH = 256
const MAX_HISTORY = 20
const MAX_PROGRESS = 10_000_000

const intEnv = (name, fallback, minimum, maximum) => {
  const value = Number(process.env[name])
  return process.env[name] !== undefined && Number.isInteger(value) && value >= minimum && value <= maximum ? value : fallback
}

/** Server switch: claiming the lease (starting or continuing a conversion) needs FANOTES_FANOTE_MIGRATION=1. */
export const fanoteMigrationEnabled = () => process.env.FANOTES_FANOTE_MIGRATION === '1'
/** How long a lease lasts without a heartbeat (default 15 minutes). */
export const fanoteLeaseMs = () => intEnv('FANOTES_FANOTE_LEASE_MS', 15 * 60 * 1000, 30_000, 2 * 60 * 60 * 1000)
/** A device counts as live while it has an unexpired session and was seen within this many days (default 90). */
export const fanoteLiveDays = () => intEnv('FANOTES_FANOTE_LIVE_DAYS', 90, 1, 365)

let clock = () => Date.now()
/** Tests move time to expire a lease. Production never calls this. */
export const setFanoteClockForTests = (next) => { clock = typeof next === 'function' ? next : () => Date.now() }
export const fanoteNow = () => clock()

export class ClientHeaderError extends Error {}

/**
 * Parses `X-FaNotes-Client`. Returns null when the header is absent (an old client), the parsed client when it is
 * valid, and throws ClientHeaderError for anything else. Only fixed tokens and a version number are accepted, so
 * the record can never hold a name, an e-mail or another free text. Unknown `key=value` parameters are ignored
 * (forward compatibility) but must be well formed.
 */
export const parseClientHeader = (raw) => {
  if (raw === undefined || raw === null) return null
  if (Array.isArray(raw)) throw new ClientHeaderError('repeated')
  const value = String(raw)
  if (!value || value.length > MAX_HEADER_LENGTH || !/^[\x20-\x7e]+$/u.test(value)) throw new ClientHeaderError('syntax')
  const match = HEADER_PATTERN.exec(value)
  if (!match) throw new ClientHeaderError('syntax')
  const [, product, version, platform, paramText] = match
  if (!PRODUCTS.has(product)) throw new ClientHeaderError('product')
  if (!VERSION_PATTERN.test(version)) throw new ClientHeaderError('version')
  if (!PLATFORMS.has(platform)) throw new ClientHeaderError('platform')
  const params = new Map()
  for (const part of paramText.split(';').slice(1)) {
    const param = PARAM_PATTERN.exec(part.replace(/^ /u, ''))
    if (!param || params.has(param[1])) throw new ClientHeaderError('parameter')
    params.set(param[1], param[2])
  }
  const formats = []
  if (params.has('formats')) {
    for (const token of params.get('formats').split(',')) {
      if (!FORMAT_PATTERN.test(token)) throw new ClientHeaderError('formats')
      if (!formats.includes(token)) formats.push(token)
    }
    if (formats.length > MAX_FORMATS) throw new ClientHeaderError('formats')
  }
  return { product, version, platform, formats: formats.sort() }
}

export const clientHasFanote = (client) => Array.isArray(client?.formats) && client.formats.includes(FANOTE_FORMAT)

/** True when the stored record already says what this request's header says (no write needed). */
export const sameClient = (stored, client) => Boolean(stored && client)
  && stored.product === client.product
  && stored.version === client.version
  && stored.platform === client.platform
  && Array.isArray(stored.formats)
  && stored.formats.join(',') === client.formats.join(',')

export const clientRecord = (client, at) => ({ product: client.product, version: client.version, platform: client.platform, formats: [...client.formats], seenAt: at })

const iso = (ms) => new Date(ms).toISOString()
const time = (value) => {
  const parsed = Date.parse(value ?? '')
  return Number.isFinite(parsed) ? parsed : null
}

const emptyRecord = () => ({
  state: 'none',
  migrationId: null,
  epoch: 0,
  leader: null,
  leaseUntil: null,
  requestedAt: null,
  requestedBy: null,
  startedAt: null,
  convertingAt: null,
  finishedAt: null,
  revertStartedAt: null,
  revertedAt: null,
  progress: null,
  lastDone: null,
  history: [],
})

/** The account's migration record (a fresh `none` record for accounts that never had one). */
export const fanoteRecord = (account) => {
  const stored = account?.formats?.fanote
  const record = { ...emptyRecord(), ...(stored && typeof stored === 'object' ? stored : {}) }
  if (!FANOTE_STATES.includes(record.state)) record.state = 'none'
  if (!Array.isArray(record.history)) record.history = []
  return record
}

export const fanoteState = (account) => fanoteRecord(account).state
/** Old clients are refused file sync while this is true. */
export const fanoteGateActive = (account) => GATED_STATES.has(fanoteState(account))

const leaseActive = (record, now) => {
  const until = time(record.leaseUntil)
  return Boolean(record.leader) && until !== null && until > now
}

/** Device ids with a live session: an unexpired session and seen within the live window. */
export const liveDeviceIds = (account, now = clock()) => {
  const horizon = now - fanoteLiveDays() * 24 * 60 * 60 * 1000
  const live = new Set()
  for (const session of Object.values(account?.sessions ?? {})) {
    const expires = time(session?.expiresAt)
    if (expires === null || expires <= now) continue
    const device = account.devices?.[session.deviceId]
    if (!device) continue
    const seen = Math.max(time(device.lastSeenAt) ?? 0, time(session.lastSeenAt) ?? 0)
    if (seen >= horizon) live.add(device.id)
  }
  return live
}

const deviceSummary = (account, id) => {
  const device = account.devices?.[id]
  return device ? { deviceId: id, name: device.name, platform: device.platform } : { deviceId: id, name: null, platform: null }
}

/** Whether every live device reports `fanote1`, and the devices that do not. */
export const fanoteReadiness = (account, now = clock()) => {
  const live = liveDeviceIds(account, now)
  const blocking = []
  for (const id of live) {
    const device = account.devices[id]
    if (clientHasFanote(device.client)) continue
    blocking.push({
      ...deviceSummary(account, id),
      lastSeenAt: device.lastSeenAt ?? null,
      product: device.client?.product ?? null,
      version: device.client?.version ?? null,
      reason: device.client ? 'no-fanote1' : 'no-client-header',
    })
  }
  return { ready: live.size > 0 && blocking.length === 0, live, blocking }
}

/** The full public view for GET /formats/fanote and every transition answer. */
export const publicFanote = (account, deviceId, now = clock()) => {
  const record = fanoteRecord(account)
  const readiness = fanoteReadiness(account, now)
  const active = LEASED_STATES.has(record.state) && leaseActive(record, now)
  return {
    state: record.state,
    migrationId: record.migrationId,
    epoch: record.epoch,
    enabled: fanoteMigrationEnabled(),
    gate: GATED_STATES.has(record.state),
    leader: LEASED_STATES.has(record.state) && record.leader ? deviceSummary(account, record.leader) : null,
    leaseUntil: LEASED_STATES.has(record.state) && record.leader ? record.leaseUntil : null,
    leaseActive: active,
    youAreLeader: LEASED_STATES.has(record.state) && record.leader === deviceId,
    leaseMs: fanoteLeaseMs(),
    progress: record.progress,
    requestedAt: record.requestedAt,
    startedAt: record.startedAt,
    convertingAt: record.convertingAt,
    finishedAt: record.finishedAt,
    revertStartedAt: record.revertStartedAt,
    revertedAt: record.revertedAt,
    ready: readiness.ready,
    liveDays: fanoteLiveDays(),
    blocking: readiness.blocking,
    devices: Object.values(account.devices ?? {}).map((device) => ({
      deviceId: device.id,
      name: device.name,
      platform: device.platform,
      current: device.id === deviceId,
      lastSeenAt: device.lastSeenAt ?? null,
      live: readiness.live.has(device.id),
      capable: clientHasFanote(device.client),
      client: device.client ?? null,
    })),
  }
}

/** The short form inside GET /account. */
export const accountFanoteSummary = (account, deviceId, now = clock()) => {
  const full = publicFanote(account, deviceId, now)
  return {
    state: full.state,
    gate: full.gate,
    ready: full.ready,
    enabled: full.enabled,
    leader: full.leader?.deviceId ?? null,
    leaseUntil: full.leaseUntil,
    youAreLeader: full.youAreLeader,
  }
}

/** Drops the lease of a leader device that no longer exists (signed out, removed, evicted). Returns true on change. */
export const releaseMissingLeader = (account, now = clock()) => {
  const record = fanoteRecord(account)
  if (!record.leader || account.devices?.[record.leader]) return false
  transition(account, record, record.state === 'leader-leased' ? 'pending' : record.state, null, now, { leader: null, leaseUntil: null })
  return true
}

const transition = (account, record, to, deviceId, now, changes = {}) => {
  const from = record.state
  Object.assign(record, changes, { state: to })
  if (from !== to) {
    record.history = [...record.history, { at: iso(now), from, to, deviceId }].slice(-MAX_HISTORY)
  }
  account.formats = { ...(account.formats && typeof account.formats === 'object' ? account.formats : {}), fanote: record }
}

const parseProgress = (fail, body) => {
  const done = Number(body?.done)
  const total = Number(body?.total)
  if (!Number.isInteger(done) || !Number.isInteger(total) || done < 0 || total < 0 || done > total || total > MAX_PROGRESS) {
    fail(400, 'Der Fortschritt der Umwandlung ist ungültig.', { reason: 'progress' })
  }
  return { done, total }
}

const refuse = (fail, account, deviceId, now, reason, message, extra = {}) => {
  fail(409, message, { reason, fanote: publicFanote(account, deviceId, now), ...extra })
}

/**
 * One state-machine step for `action` by `deviceId`. Mutates `account` in place and returns whether it changed.
 * Throws through `fail` (409 with a `reason`) when the step is not allowed. The caller holds the account lock,
 * passes a freshly loaded account, and saves it when this returns true.
 */
export const applyFanoteAction = ({ account, deviceId, action, body, capable, fail, now = clock() }) => {
  const record = fanoteRecord(account)
  const enabled = fanoteMigrationEnabled()
  const lease = () => iso(now + fanoteLeaseMs())
  const active = LEASED_STATES.has(record.state) && leaseActive(record, now)
  const mine = LEASED_STATES.has(record.state) && record.leader === deviceId
  const no = (reason, message, extra) => refuse(fail, account, deviceId, now, reason, message, extra)
  if (!capable) no('not-capable', 'Dieses Gerät meldet das neue Notizformat nicht (X-FaNotes-Client mit formats=fanote1).')
  const takeOver = () => {
    if (mine) {
      transition(account, record, record.state, deviceId, now, { leaseUntil: lease() })
      return true
    }
    if (active) no('lease-held', 'Ein anderes Gerät wandelt die Notizen gerade um.')
    transition(account, record, record.state, deviceId, now, { leader: deviceId, leaseUntil: lease(), epoch: record.epoch + 1 })
    return true
  }
  const forwardAllowed = () => {
    if (!enabled) no('disabled', 'Die Umwandlung ins neue Notizformat ist auf dem Server noch nicht freigeschaltet.')
  }

  switch (action) {
    case 'request': {
      forwardAllowed()
      if (record.state !== 'none') return false
      transition(account, record, 'pending', deviceId, now, { requestedAt: iso(now), requestedBy: deviceId })
      return true
    }
    case 'claim': {
      if (record.state === 'converted') return false
      if (record.state !== 'reverting') forwardAllowed()
      if (record.state === 'none' || record.state === 'pending') {
        const readiness = fanoteReadiness(account, now)
        if (!readiness.ready) no('not-ready', 'Noch nicht alle angemeldeten Geräte unterstützen das neue Notizformat.', { blocking: readiness.blocking })
        transition(account, record, 'leader-leased', deviceId, now, {
          migrationId: randomBytes(16).toString('hex'),
          epoch: record.epoch + 1,
          leader: deviceId,
          leaseUntil: lease(),
          requestedAt: record.requestedAt ?? iso(now),
          requestedBy: record.requestedBy ?? deviceId,
          startedAt: iso(now),
          convertingAt: null,
          finishedAt: null,
          progress: null,
        })
        return true
      }
      return takeOver()
    }
    case 'heartbeat':
    case 'progress': {
      if (!LEASED_STATES.has(record.state)) no('no-lease', 'Gerade läuft keine Umwandlung.')
      if (!mine) no('not-leader', 'Dieses Gerät führt die Umwandlung nicht (mehr).')
      if (record.state !== 'reverting') forwardAllowed()
      const changes = { leaseUntil: lease() }
      if (action === 'progress') changes.progress = { ...parseProgress(fail, body), updatedAt: iso(now) }
      const to = action === 'progress' && record.state === 'leader-leased' ? 'converting' : record.state
      if (to === 'converting' && record.state === 'leader-leased') changes.convertingAt = iso(now)
      transition(account, record, to, deviceId, now, changes)
      return true
    }
    case 'release': {
      if (!mine) return false
      // Nothing was converted under a bare lease: the gate opens again until a device claims it.
      transition(account, record, record.state === 'leader-leased' ? 'pending' : record.state, deviceId, now, { leader: null, leaseUntil: null })
      return true
    }
    case 'done': {
      if (record.state === 'converted') return false
      if (record.state === 'none' && record.lastDone?.deviceId === deviceId && record.lastDone?.to === 'none') return false
      if (!LEASED_STATES.has(record.state)) no('no-lease', 'Gerade läuft keine Umwandlung.')
      if (!mine) no('not-leader', 'Dieses Gerät führt die Umwandlung nicht (mehr).')
      if (record.state === 'reverting') {
        transition(account, record, 'none', deviceId, now, { leader: null, leaseUntil: null, revertedAt: iso(now), progress: null, lastDone: { deviceId, to: 'none', at: iso(now) } })
      } else {
        transition(account, record, 'converted', deviceId, now, { leader: null, leaseUntil: null, finishedAt: iso(now), lastDone: { deviceId, to: 'converted', at: iso(now) } })
      }
      return true
    }
    case 'abort': {
      if (record.state === 'none') return false
      if (record.state === 'converting' || record.state === 'converted') no('use-revert', 'Die Umwandlung hat schon begonnen. Nur „Umwandlung rückgängig machen“ ist möglich.')
      if (record.state === 'reverting') no('reverting', 'Die Umwandlung wird gerade rückgängig gemacht.')
      if (record.state === 'leader-leased' && active && !mine) no('lease-held', 'Ein anderes Gerät wandelt die Notizen gerade um.')
      transition(account, record, 'none', deviceId, now, { leader: null, leaseUntil: null, requestedAt: null, requestedBy: null, startedAt: null, progress: null })
      return true
    }
    case 'revert': {
      if (record.state === 'none') return false
      if (record.state === 'pending' || record.state === 'leader-leased') {
        if (record.state === 'leader-leased' && active && !mine) no('lease-held', 'Ein anderes Gerät wandelt die Notizen gerade um.')
        transition(account, record, 'none', deviceId, now, { leader: null, leaseUntil: null, requestedAt: null, requestedBy: null, startedAt: null, progress: null })
        return true
      }
      if (record.state === 'reverting') return takeOver()
      if (record.state === 'converting' && active && !mine) no('lease-held', 'Ein anderes Gerät wandelt die Notizen gerade um.')
      transition(account, record, 'reverting', deviceId, now, {
        leader: deviceId,
        leaseUntil: lease(),
        epoch: record.epoch + 1,
        revertStartedAt: iso(now),
        progress: null,
      })
      return true
    }
    default:
      fail(404, 'Diesen Sync-Endpunkt gibt es nicht.')
  }
  return false
}

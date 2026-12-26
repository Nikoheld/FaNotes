// What lies in the data directories of the website: the sync store, the shares and the small stores, their sizes, their
// integrity, the backups and the disk. The server keeps no database: a "table" here is a store folder or a file table.
//
// Never opened: server-secret, the e-mail and user name indexes (only counted), and of an account record nothing but
// dates and counts.

import { createHash } from 'node:crypto'
import { statfs } from 'node:fs/promises'
import { join } from 'node:path'

import { FLOOR, about, ageOf, agesWithin, count, crowd, join1, list, object, oneOf, peopleRows, readonly, say, spread, versionWord, within } from './frame.mjs'
import { appended, below, folder, info, json, parse, root, walk } from './read.mjs'

const ACCOUNT_ID = /^[a-f0-9]{32}$/u
const FILE_ID = /^[a-f0-9]{64}$/u
const UPLOAD_ID = /^[a-f0-9]{32}$/u
const STAMP = /^\d{8}T\d{6}Z$/u
const DAY = 86_400
const GIB = 1024 ** 3

/** name, environment variable, default folder. */
export const STORES = [
  ['sync', 'FANOTES_SYNC_DIR', '/var/lib/fanotes-sync'],
  ['syncBackups', 'FANOTES_SYNC_BACKUP_DIR', '/var/lib/fanotes-sync-backups'],
  ['shares', 'FANOTES_SHARE_DIR', '/var/lib/fanotes-shares'],
  ['profiles', 'FANOTES_PROFILE_DIR', '/var/lib/fanotes-profiles'],
  ['homework', 'FANOTES_HOMEWORK_DIR', '/var/lib/fanotes-homework'],
  ['bugReports', 'FANOTES_BUG_REPORT_DIR', '/var/lib/fanotes-bug-reports'],
  ['sendData', 'FANOTES_SEND_DATA_DIR', '/var/lib/fanotes-send-data'],
  ['diagnostics', 'FANOTES_DIAGNOSTICS_DIR', '/var/lib/fanotes-diagnostics'],
  ['analytics', 'FANOTES_ANALYTICS_DIR', '/var/lib/fanotes-analytics'],
  ['deviceBackups', 'FANOTES_BACKUP_DIR', '/var/lib/fanotes-backups'],
  ['schulnetz', 'FANOTES_SCHULNETZ_DIR', '/var/lib/fanotes-schulnetz'],
  ['workRequests', 'FANOTES_REQUESTS_DIR', '/var/lib/fanotes-requests'],
]
const STORE_NAMES = STORES.map(([name]) => name)
say(...STORE_NAMES)

/** Store name -> folder. `copy`: a folder that holds copies of the data directories under their own names. */
export const storeFolders = ({ copy, env = process.env } = {}) => Object.fromEntries(STORES.map(([name, variable, standard]) => [name, copy ? join(copy, standard.slice(standard.lastIndexOf('/') + 1)) : env[variable] || standard]))

const late = (deadline) => Date.now() > deadline
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

// ---------------------------------------------------------------- the file table of one account

/** The table as sync-api.mjs loads it: the snapshot plus the newer lines of the log. */
const loadTable = async (directory) => {
  const table = { state: 'ok', revision: 0, entries: new Map(), badLines: 0 }
  const snapshot = json(below(directory, 'index.json'), 200 * 1024 * 1024)
  if (snapshot.state !== 'ok' && snapshot.state !== 'missing') table.state = snapshot.state
  const value = object(snapshot.value)
  table.revision = count(value.revision)
  for (const [id, entry] of Object.entries(object(value.entries))) if (FILE_ID.test(id) && readonly.isObject(entry)) table.entries.set(id, entry)
  const log = await appended(below(directory, 'changes.jsonl'), 200 * 1024 * 1024)
  if (log.state !== 'ok' && log.state !== 'missing') table.state = log.state
  for (const line of log.lines) {
    const entry = parse(line)
    if (!readonly.isObject(entry)) { table.badLines += 1; continue }
    if (!FILE_ID.test(entry.id) || !(Number(entry.revision) > table.revision)) continue
    table.entries.set(entry.id, entry)
    table.revision = count(entry.revision)
  }
  return table
}

export const accountNames = (sync) => {
  const found = folder(below(root(sync), 'accounts'))
  const names = []
  let foreign = 0
  for (const entry of found.entries) {
    if (entry.isDirectory() && ACCOUNT_ID.test(entry.name)) names.push(entry.name)
    else foreign += 1
  }
  return { state: found.state, names: names.sort(), foreign }
}

/** Counts and ages of one account. No value of the account record leaves this function, only dates and numbers of it. */
const accountFacts = async (sync, id, now) => {
  const directory = below(root(sync), `accounts/${id}`)
  const record = json(below(directory, 'account.json'), 4 * 1024 * 1024)
  const account = object(record.value)
  const devices = Object.values(object(account.devices)).map(object)
  const sessions = Object.values(object(account.sessions)).map(object)
  const table = await loadTable(directory)
  const live = [...table.entries.values()].filter((entry) => !entry.deleted)
  const held = walk(below(directory, 'held'))
  const quarantineAges = []
  const quarantine = walk(below(directory, 'quarantine'), { each: (_size, mtimeMs) => quarantineAges.push(Math.max(0, Math.round((now - mtimeMs) / 1000))) })
  const history = walk(below(directory, 'revisions'))
  const partialAges = []
  let partialBytes = 0
  for (const entry of folder(below(directory, 'partials')).entries) {
    if (!UPLOAD_ID.test(entry.name)) continue
    const meta = object(json(below(directory, `partials/${entry.name}/meta.json`), 1024 * 1024).value)
    partialAges.push(ageOf(meta.createdAt, now))
    partialBytes += count(meta.received)
  }
  const incoming = folder(below(directory, 'incoming')).entries.filter((entry) => entry.name.endsWith('.part')).length
  const seen = [...devices.map((device) => ageOf(device.lastSeenAt, now)), ...sessions.map((session) => ageOf(session.lastSeenAt, now))].filter((age) => age !== null)
  const changed = live.map((entry) => ageOf(entry.updatedAt, now)).filter((age) => age !== null)
  return {
    state: record.state !== 'ok' ? record.state : table.state,
    record: account, devices, sessions, table, live, quarantineAges, partialAges, partialBytes,
    facts: {
      files: live.length,
      tombstones: table.entries.size - live.length,
      bytes: live.reduce((sum, entry) => sum + count(entry.size), 0),
      historyBytes: history.bytes,
      revision: table.revision,
      devices: devices.length,
      sessions: sessions.length,
      activeSessions: sessions.filter((session) => Date.parse(session.expiresAt) > now).length,
      lastSeenSeconds: seen.length ? seen.reduce((a, b) => Math.min(a, b)) : null,
      lastChangeSeconds: changed.length ? changed.reduce((a, b) => Math.min(a, b)) : null,
      createdSeconds: ageOf(account.createdAt, now),
      quarantine: quarantine.files,
      held: held.files,
      unfinishedUploads: partialAges.length + incoming,
      rowsWithoutMetadata: live.filter((entry) => entry.metaHeld === true).length,
    },
  }
}

// ---------------------------------------------------------------- sync

const product = oneOf(['desktop', 'tablet', 'android', 'kantiplus', 'web', 'kanti-web'])
const platform = oneOf(['linux', 'windows', 'win32', 'macos', 'darwin', 'android', 'ios', 'web'])
export const syncStore = async (ctx) => {
  const { folders, now, aliases, deadline } = ctx
  const found = accountNames(folders.sync)
  const accounts = []
  const products = new Map()
  const platforms = new Map()
  const versions = new Map()
  const totals = { accounts: found.names.length, accountsRead: 0, files: 0, tombstones: 0, bytes: 0, historyBytes: 0, devices: 0, activeSessions: 0, quarantine: 0, held: 0, unfinishedUploads: 0, unfinishedBytes: 0, damagedAccounts: 0, damagedLogLines: 0, activeInLastDay: 0, activeInLastWeek: 0, idleOver90Days: 0, withEmail: 0, withUsername: 0 }
  const sizes = []
  const files = []
  for (const id of found.names) {
    if (late(deadline)) break
    let one
    // One account that breaks the reading must not take the others with it.
    try { one = await accountFacts(folders.sync, id, now) } catch {
      totals.accountsRead += 1
      totals.damagedAccounts += 1
      accounts.push({ account: aliases.account(id), state: 'unreadable' })
      continue
    }
    totals.accountsRead += 1
    if (one.state !== 'ok') totals.damagedAccounts += 1
    totals.damagedLogLines += one.table.badLines
    for (const key of ['files', 'tombstones', 'bytes', 'historyBytes', 'devices', 'activeSessions', 'quarantine', 'held', 'unfinishedUploads']) totals[key] += one.facts[key]
    totals.unfinishedBytes += one.partialBytes
    if (one.record.email) totals.withEmail += 1
    if (one.record.username) totals.withUsername += 1
    const idle = one.facts.lastSeenSeconds
    if (idle !== null && idle < DAY) totals.activeInLastDay += 1
    if (idle !== null && idle < 7 * DAY) totals.activeInLastWeek += 1
    if (idle !== null && idle > 90 * DAY) totals.idleOver90Days += 1
    for (const device of one.devices) {
      if (!readonly.isObject(device.client)) { join1(products, 'other', id); continue }
      join1(products, product(device.client.product), id)
      join1(platforms, platform(device.client.platform), id)
      join1(versions, versionWord(device.client.version), id)
    }
    for (const entry of one.live) files.push(count(entry.size))
    sizes.push(one.facts.bytes)
    const { facts } = one
    // Rows only for accounts that need a look, and nothing about how much or when they use it.
    if (one.state !== 'ok' || facts.quarantine || facts.held || facts.unfinishedUploads) accounts.push({ account: aliases.account(id), state: one.state, aboutFiles: about(facts.files), aboutBytes: about(facts.bytes), seenWithinSeconds: within(facts.lastSeenSeconds), quarantine: facts.quarantine, held: facts.held, unfinishedUploads: facts.unfinishedUploads })
  }
  // By pseudonym: the order of the folders would be the same in every run.
  accounts.sort((a, b) => a.account.localeCompare(b.account))
  const read = totals.accountsRead
  // A reading cut short by the time limit would, subtracted from another, show single accounts.
  if (read !== totals.accounts) for (const key of ['files', 'tombstones', 'bytes', 'historyBytes', 'devices', 'activeSessions']) totals[key] = about(totals[key])
  totals.unfinishedBytes = about(totals.unfinishedBytes)
  for (const key of ['activeInLastDay', 'activeInLastWeek', 'idleOver90Days', 'withEmail', 'withUsername']) totals[key] = crowd(totals[key], read)
  const indexed = (name) => crowd(folder(below(root(folders.sync), name)).entries.length, totals.accounts)
  const sized = (values, people) => (people < FLOOR ? { count: values.length, aboutP50: null, aboutP95: null } : { count: values.length, aboutP50: about(spread(values).p50), aboutP95: about(spread(values).p95) })
  return {
    complete: totals.accountsRead === totals.accounts,
    rows: 'accounts',
    data: {
      state: found.state, totals, otherEntriesInAccounts: found.foreign,
      emailIndex: indexed('emails'),
      usernameIndex: indexed('usernames'),
      bytesPerAccount: sized(sizes, sizes.length), bytesPerFile: sized(files, sizes.filter((size) => size > 0).length),
      clientProducts: peopleRows(products), clientPlatforms: peopleRows(platforms), clientVersions: peopleRows(versions),
      accounts,
    },
  }
}

// ---------------------------------------------------------------- shares

const mode = oneOf(['copy', 'edit', 'live', 'view'])
const kind = oneOf(['note', 'folder'])
const shareStatus = oneOf(['pending', 'accepted', 'declined', 'revoked'])
const permission = oneOf(['view', 'edit', 'read', 'write'])

/** Share links and shares between accounts, as counts. What fewer than three owners have is not broken down. */
export const shareStores = async (ctx) => {
  const { folders, now, deadline } = ctx
  const links = { state: 'ok', total: 0, damaged: 0, stopped: 0, notes: 0, bytes: 0 }
  const owners = new Set()
  const byMode = new Map()
  const byKind = new Map()
  const changed = []
  const found = folder(root(folders.shares))
  links.state = found.state
  for (const entry of found.entries) {
    if (late(deadline)) break
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue
    const place = below(root(folders.shares), entry.name)
    links.total += 1
    links.bytes += info(place)?.size ?? 0
    const record = json(place, 64 * 1024 * 1024)
    if (record.state !== 'ok' || !readonly.isObject(record.value)) { links.damaged += 1; continue }
    const share = record.value
    // Links without an owner key count as one person's.
    const owner = typeof share.ownerHash === 'string' ? share.ownerHash.slice(0, 64) : ''
    owners.add(owner)
    if (share.stopped) links.stopped += 1
    links.notes += list(share.notes).length
    join1(byMode, mode(share.mode), owner)
    join1(byKind, kind(share.kind), owner)
    changed.push(ageOf(share.updatedAt, now))
  }
  const between = { state: 'ok', total: 0, damaged: 0, files: 0, bytes: 0 }
  const sharers = new Set()
  const byStatus = new Map()
  const byPermission = new Map()
  const createdAges = []
  const users = folder(below(root(folders.sync), 'user-shares'))
  between.state = users.state
  for (const entry of users.entries) {
    if (late(deadline)) break
    // `<id>.ended-<hex>`: a share that has ended and whose files are being removed.
    if (!entry.isDirectory() || entry.name.includes('.ended-')) continue
    const directory = below(root(folders.sync), `user-shares/${entry.name}`)
    const record = json(below(directory, 'share.json'), 4 * 1024 * 1024)
    between.total += 1
    if (record.state !== 'ok' || !readonly.isObject(record.value)) { between.damaged += 1; continue }
    const owner = typeof record.value.ownerId === 'string' ? record.value.ownerId.slice(0, 64) : ''
    sharers.add(owner)
    join1(byStatus, shareStatus(record.value.status), owner)
    join1(byPermission, permission(record.value.permission), owner)
    createdAges.push(ageOf(record.value.createdAt, now))
    const table = json(below(directory, 'files.json'), 64 * 1024 * 1024)
    between.files += Object.values(object(object(table.value).entries)).filter((item) => !object(item).deleted).length
    between.bytes += walk(below(directory, 'blobs')).bytes
  }
  const sizes = (value, keys, people) => { for (const key of keys) value[key] = people.size < FLOOR ? null : about(value[key]) }
  sizes(links, ['notes', 'bytes'], owners)
  sizes(between, ['files', 'bytes'], sharers)
  links.stopped = crowd(links.stopped, links.total - links.damaged)
  const age = (values, people) => agesWithin(people.size < FLOOR ? [] : values)
  return {
    complete: !late(deadline),
    data: {
      links: { ...links, byMode: peopleRows(byMode), byKind: peopleRows(byKind), lastChange: age(changed, owners) },
      betweenAccounts: { ...between, byStatus: peopleRows(byStatus), byPermission: peopleRows(byPermission), created: age(createdAges, sharers) },
    },
  }
}

// ---------------------------------------------------------------- every store, as a "table"

/** The size of a store of one or two files is the size of somebody's one thing. */
const storeBytes = (found) => (found.files < FLOOR ? about(found.bytes) : found.bytes)
const LEFTOVER = /\.(?:tmp|part|partial|upload)$/u

export const storeTables = async (ctx) => {
  const { folders, now, deadline } = ctx
  const tables = []
  for (const name of STORE_NAMES) {
    let leftovers = 0
    let oldLeftovers = 0
    const found = walk(root(folders[name]), { each: (_size, mtimeMs, parts) => { if (LEFTOVER.test(parts.at(-1))) { leftovers += 1; if (now - mtimeMs > DAY * 1000) oldLeftovers += 1 } } })
    tables.push({
      store: name, state: found.state, files: found.files, folders: found.folders, bytes: storeBytes(found), links: found.links,
      unreadableFolders: found.unreadableFolders, leftovers, leftoversOverOneDay: oldLeftovers,
      newestWithinSeconds: found.files ? within(Math.max(0, Math.round((now - found.newestMs) / 1000))) : null,
      oldestWithinSeconds: found.files ? within(Math.max(0, Math.round((now - found.oldestMs) / 1000))) : null,
      counted: found.complete,
    })
    if (late(deadline)) break
  }
  return { complete: tables.length === STORE_NAMES.length && tables.every((item) => item.counted), data: { database: say('The server has no database. The stores are folders of JSON files and blobs.'), stores: tables } }
}

// ---------------------------------------------------------------- integrity

/** SHA-256 of a file, read gently; null when it could not be read. */
const hashOf = async (place, ctx) => {
  let open
  try { open = await readonly.openHandle(place) } catch { return null }
  const hash = createHash('sha256')
  const buffer = Buffer.alloc(1024 * 1024)
  try {
    for (let at = 0; ;) {
      const { bytesRead } = await open.handle.read(buffer, 0, buffer.length, at)
      if (!bytesRead) return hash.digest('hex')
      hash.update(buffer.subarray(0, bytesRead))
      at += bytesRead
      ctx.hashed += bytesRead
      // The running server comes first: a short rest after every 8 MB.
      if (ctx.hashed % (8 * 1024 * 1024) < bytesRead) await pause(20)
    }
  } catch { return null } finally { await open.handle.close().catch(() => {}) }
}

/** The blobs of one account against its file table. `hash`: also the content, not only presence and size. */
export const checkBlobs = async (base, id, ctx, { hash = false } = {}) => {
  const directory = below(root(base), `accounts/${id}`)
  const table = await loadTable(directory)
  const found = { state: table.state, checked: 0, missing: 0, wrongSize: 0, wrongContent: 0, unreadable: 0, orphans: 0, badLogLines: table.badLines, stopped: false }
  const suspects = []
  for (const [fileId, entry] of table.entries) {
    if (entry.deleted) continue
    if (late(ctx.deadline)) { found.stopped = true; break }
    found.checked += 1
    const place = below(directory, `blobs/${fileId}`)
    const stat = info(place)
    if (!stat?.isFile()) suspects.push([fileId, entry, 'missing'])
    else if (stat.size !== Number(entry.size)) suspects.push([fileId, entry, 'wrongSize'])
    else if (hash) {
      const actual = await hashOf(place, ctx)
      if (actual === null) found.unreadable += 1
      else if (actual !== entry.sha256) suspects.push([fileId, entry, 'wrongContent'])
    }
  }
  // A running server may have written between the table and the blob: only what a second look at the table still says.
  if (suspects.length) {
    const again = await loadTable(directory)
    for (const [fileId, entry, what] of suspects) if (again.entries.get(fileId)?.revision === entry.revision) found[what] += 1
  }
  for (const entry of folder(below(directory, 'blobs')).entries) {
    if (!FILE_ID.test(entry.name)) continue
    const row = table.entries.get(entry.name)
    if (!row || row.deleted) found.orphans += 1
  }
  return found
}

const ownJson = /\.json$/u
const ownLines = /\.jsonl$/u
/** Every JSON file and every line of every JSONL file of every store: can it be read and parsed? */
const parseStores = async (ctx) => {
  const results = []
  for (const name of STORE_NAMES) {
    // The copies are the business of `backups`.
    if (name === 'syncBackups') continue
    const base = root(ctx.folders[name])
    const wanted = []
    const found = walk(base, { each: (size, _mtimeMs, parts) => { if ((ownJson.test(parts.at(-1)) || ownLines.test(parts.at(-1))) && !parts.includes('blobs') && !parts.includes('revisions')) wanted.push({ size, parts }) } })
    const result = { store: name, state: found.state, files: 0, damaged: 0, unreadable: 0, lines: 0, damagedLines: 0 }
    for (const item of wanted) {
      if (late(ctx.deadline)) break
      const place = below(base, item.parts.join('/'))
      result.files += 1
      if (ownLines.test(item.parts.at(-1))) {
        const read = await appended(place, 64 * 1024 * 1024)
        if (read.state !== 'ok') { if (read.state !== 'missing') result.unreadable += 1; continue }
        for (const line of read.lines) { result.lines += 1; if (parse(line) === undefined) result.damagedLines += 1 }
      } else {
        const read = json(place, 64 * 1024 * 1024)
        if (read.state === 'damaged') result.damaged += 1
        else if (read.state !== 'ok' && read.state !== 'missing') result.unreadable += 1
      }
    }
    if (late(ctx.deadline)) for (const key of ['files', 'lines']) result[key] = about(result[key])
    results.push(result)
  }
  return results
}

export const integrity = async (ctx) => {
  const { folders, aliases, args } = ctx
  const found = accountNames(folders.sync)
  const totals = { accounts: found.names.length, accountsChecked: 0, filesChecked: 0, missing: 0, wrongSize: 0, wrongContent: 0, unreadable: 0, orphans: 0, damagedTables: 0, badLogLines: 0 }
  const accounts = []
  for (const id of found.names) {
    if (late(ctx.deadline)) break
    let one
    try { one = await checkBlobs(folders.sync, id, ctx, { hash: args.verify === true }) } catch {
      totals.accountsChecked += 1
      totals.damagedTables += 1
      accounts.push({ account: aliases.account(id), state: 'unreadable' })
      continue
    }
    totals.accountsChecked += 1
    totals.filesChecked += one.checked
    for (const key of ['missing', 'wrongSize', 'wrongContent', 'unreadable', 'orphans', 'badLogLines']) totals[key] += one[key]
    if (one.state !== 'ok') totals.damagedTables += 1
    if (one.stopped) totals.accountsChecked -= 1
    if (one.state !== 'ok' || one.missing || one.wrongSize || one.wrongContent || one.unreadable || one.orphans || one.badLogLines) accounts.push({ account: aliases.account(id), state: one.state, missing: one.missing, wrongSize: one.wrongSize, wrongContent: one.wrongContent, unreadable: one.unreadable, orphans: one.orphans, badLogLines: one.badLogLines })
  }
  accounts.sort((a, b) => a.account.localeCompare(b.account))
  if (totals.accountsChecked !== totals.accounts) totals.filesChecked = about(totals.filesChecked)
  const stores = await parseStores(ctx)
  return {
    complete: totals.accountsChecked === totals.accounts && !late(ctx.deadline),
    rows: 'accounts',
    data: { state: found.state, contentChecked: args.verify === true, totals, stores, accounts },
  }
}

// ---------------------------------------------------------------- backups

const stampAge = (stamp, now) => ageOf(`${stamp.slice(0, 4)}-${stamp.slice(4, 6)}-${stamp.slice(6, 8)}T${stamp.slice(9, 11)}:${stamp.slice(11, 13)}:${stamp.slice(13, 15)}Z`, now)

export const backups = async (ctx) => {
  const { folders, now, args } = ctx
  const base = root(folders.syncBackups)
  const found = folder(base)
  const stamps = found.entries.filter((entry) => entry.isDirectory() && STAMP.test(entry.name)).map((entry) => entry.name).sort()
  const partial = found.entries.filter((entry) => entry.name.endsWith('.partial')).length
  const copies = []
  for (const stamp of stamps.slice(-30)) {
    if (late(ctx.deadline)) break
    const size = walk(below(base, stamp))
    copies.push({ stamp, ageSeconds: stampAge(stamp, now), files: size.files, bytes: size.bytes, unreadableFolders: size.unreadableFolders, state: size.state })
  }
  const newest = stamps.at(-1)
  const age = newest ? stampAge(newest, now) : null
  let check = null
  if (newest && (args.verify === true || args.hash === true)) {
    const directory = join(folders.syncBackups, newest)
    const inCopy = accountNames(directory)
    const live = accountNames(folders.sync)
    check = { stamp: newest, accounts: inCopy.names.length, accountsChecked: 0, damagedRecords: 0, damagedTables: 0, filesChecked: 0, missing: 0, wrongSize: 0, wrongContent: 0, unreadable: 0, accountsOnlyInStore: live.names.filter((id) => !inCopy.names.includes(id)).length, accountsOnlyInCopy: inCopy.names.filter((id) => !live.names.includes(id)).length, contentChecked: args.hash === true }
    for (const id of inCopy.names) {
      if (late(ctx.deadline)) break
      if (json(below(root(directory), `accounts/${id}/account.json`), 4 * 1024 * 1024).state !== 'ok') check.damagedRecords += 1
      const one = await checkBlobs(directory, id, ctx, { hash: args.hash === true })
      if (one.state !== 'ok') check.damagedTables += 1
      for (const key of ['missing', 'wrongSize', 'wrongContent', 'unreadable']) check[key] += one[key]
      check.filesChecked += one.checked
      if (!one.stopped) check.accountsChecked += 1
    }
    if (check.accountsChecked !== check.accounts) check.filesChecked = about(check.filesChecked)
  }
  const device = walk(root(folders.deviceBackups))
  return {
    complete: !late(ctx.deadline),
    data: {
      state: found.state, count: stamps.length, unfinished: partial, newestAgeSeconds: age, late: age === null ? null : age > 26 * 3600, copies,
      ...(check ? { check } : {}),
      deviceBackups: { state: device.state, files: device.files, bytes: storeBytes(device), newestWithinSeconds: device.files ? within(Math.max(0, Math.round((now - device.newestMs) / 1000))) : null },
    },
  }
}

// ---------------------------------------------------------------- disk

const minimumFree = (total, env) => {
  const configured = Number(env.FANOTES_MIN_FREE_BYTES)
  return env.FANOTES_MIN_FREE_BYTES !== undefined && Number.isFinite(configured) && configured >= 0 ? configured : Math.min(20 * GIB, Math.floor(total * 0.05))
}
const spaceOf = async (path) => {
  try {
    const stat = await statfs(path)
    return { free: Number(stat.bavail) * Number(stat.bsize), total: Number(stat.blocks) * Number(stat.bsize) }
  } catch { return null }
}

export const disk = async (ctx) => {
  const { folders, now, env } = ctx
  const stores = []
  let added7 = 0
  let added30 = 0
  for (const name of STORE_NAMES) {
    if (late(ctx.deadline)) break
    // The days of the sync backup share unchanged files.
    const found = walk(root(folders[name]), { once: name === 'syncBackups', each: (size, mtimeMs) => {
      // Backups repeat the store: they are not growth of their own.
      if (name === 'syncBackups') return
      if (now - mtimeMs < 7 * DAY * 1000) added7 += size
      if (now - mtimeMs < 30 * DAY * 1000) added30 += size
    } })
    const space = await spaceOf(folders[name])
    const reserve = space ? minimumFree(space.total, env) : null
    stores.push({ store: name, state: found.state, files: found.files, bytes: storeBytes(found), diskFreeBytes: space?.free ?? null, diskTotalBytes: space?.total ?? null, reserveBytes: reserve, roomForUploadsBytes: space ? Math.max(0, space.free - reserve) : null, refusingUploads: space ? space.free < reserve : null })
  }
  const sync = stores.find((item) => item.store === 'sync')
  const perDay = Math.round(added30 / 30)
  return {
    complete: stores.length === STORE_NAMES.length,
    data: {
      reserveRule: say('Uploads are refused below the reserve: 5 percent of the disk, at most 20 GiB, unless configured.'),
      stores,
      growth: { writtenLast7DaysBytes: added7, writtenLast30DaysBytes: added30, perDayBytes: perDay, daysUntilRefusal: perDay > 0 && sync?.roomForUploadsBytes !== null && sync?.roomForUploadsBytes !== undefined ? Math.floor(sync.roomForUploadsBytes / perDay) : null, note: say('An estimate from the sizes of the files written lately; replaced and deleted files are not taken off.') },
    },
  }
}

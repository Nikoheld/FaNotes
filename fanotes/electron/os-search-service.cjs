'use strict'

// `FaNotes --os-search-service`: a headless D-Bus service (no window) that answers
//  - GNOME Shell search: org.gnome.Shell.SearchProvider2 at ch.fanotes.SearchProvider
//  - KRunner:            org.kde.krunner1              at ch.fanotes.Runner
// from the persisted sidecars. D-Bus activation starts it on demand (user-level .service files written by
// "Systemsuche einrichten"); it exits after a minute without requests.

const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')
const core = require('./os-search-core.cjs')
const dbus = require('./dbus-lite.cjs')
const { loadFolder } = require('./os-search-cli.cjs')
const { readState } = require('./os-search-store.cjs')

const GNOME_NAME = 'ch.fanotes.SearchProvider'
const GNOME_PATH = '/ch/fanotes/SearchProvider'
const GNOME_IFACE = 'org.gnome.Shell.SearchProvider2'
const KDE_NAME = 'ch.fanotes.Runner'
const KDE_PATH = '/runner'
const KDE_IFACE = 'org.kde.krunner1'
const IDLE_EXIT_MS = 60_000
const MIN_QUERY_CHARS = 2
const MAX_RESULTS = 12

const defaultUserData = () => {
  if (process.env.FANOTES_USER_DATA) return path.resolve(process.env.FANOTES_USER_DATA)
  return path.join(process.env.XDG_CONFIG_HOME || path.join(require('node:os').homedir(), '.config'), 'FaNotes')
}

/** Corpus cache: reloaded when a sidecar folder changed (atomic renames touch the folder's mtime). */
function createSearcher(userData) {
  const cache = new Map()
  const corpus = () => {
    const state = readState(userData)
    if (!state.enabled || !state.vaults[state.current]) return { entries: [], state }
    const dir = state.vaults[state.current].dir
    let stamp = ''
    try { const info = fs.statSync(dir); stamp = `${info.mtimeMs}:${info.size}` } catch { return { entries: [], state } }
    const hit = cache.get(dir)
    if (hit && hit.stamp === stamp) return { entries: hit.entries, state }
    const entries = loadFolder(dir)
    cache.set(dir, { stamp, entries })
    return { entries, state }
  }
  return {
    search(query, limit = MAX_RESULTS) {
      if (core.fold(query).replace(/\s+/gu, '').length < MIN_QUERY_CHARS) return []
      return core.searchEntries(corpus().entries, query, limit)
    },
  }
}

/** Starts FaNotes with a link (the running instance receives it; otherwise the app starts and opens it). */
function defaultOpen(uri) {
  const command = process.env.FANOTES_OPEN || process.env.APPIMAGE || process.execPath
  // This service itself runs as plain Node (ELECTRON_RUN_AS_NODE); the app it starts must be the full app.
  const env = { ...process.env }
  delete env.ELECTRON_RUN_AS_NODE
  const child = spawn(command, uri ? [uri] : [], { detached: true, stdio: 'ignore', env })
  child.on('error', () => {})
  child.unref()
}

const safeOpen = (open, uri) => {
  if (core.parseOpenLink(uri)) open(uri)
}

const dictMeta = (result) => [
  ['id', { t: 's', v: result.uri }],
  ['name', { t: 's', v: result.title }],
  ['description', { t: 's', v: `${result.path} — ${result.snippet}`.slice(0, 300) }],
  ['gicon', { t: 's', v: 'text-x-generic' }],
]

/** The method table for both interfaces; `open(uri)` is injected for tests. */
function createHandlers({ searcher, open = defaultOpen, touch = () => {} }) {
  const known = new Map()
  const remember = (results) => { for (const result of results) known.set(result.uri, result); if (known.size > 400) known.delete(known.keys().next().value) }
  const run = (terms) => {
    touch()
    const results = searcher.search(terms.join(' '))
    remember(results)
    return results
  }
  const handlers = {}
  const add = (iface, p, member, fn) => { handlers[dbus.handlerKey(p, iface, member)] = fn }

  add(GNOME_IFACE, GNOME_PATH, 'GetInitialResultSet', ([terms]) => ({ signature: 'as', values: [run(terms).map((r) => r.uri)] }))
  add(GNOME_IFACE, GNOME_PATH, 'GetSubsearchResultSet', ([, terms]) => ({ signature: 'as', values: [run(terms).map((r) => r.uri)] }))
  add(GNOME_IFACE, GNOME_PATH, 'GetResultMetas', ([ids]) => {
    touch()
    const metas = []
    for (const id of ids) {
      const link = core.parseOpenLink(id)
      if (!link) continue
      const result = known.get(id) ?? { uri: id, title: link.path.split('/').pop().replace(/\.[^.]+$/u, ''), path: link.path, snippet: '' }
      metas.push(dictMeta(result))
    }
    return { signature: 'aa{sv}', values: [metas.map((meta) => Object.fromEntries(meta))] }
  })
  add(GNOME_IFACE, GNOME_PATH, 'ActivateResult', ([id]) => { touch(); safeOpen(open, id) })
  add(GNOME_IFACE, GNOME_PATH, 'LaunchSearch', () => { touch(); open('') })

  add(KDE_IFACE, KDE_PATH, 'Actions', () => ({ signature: 'a(sss)', values: [[]] }))
  add(KDE_IFACE, KDE_PATH, 'Run', ([matchId]) => { touch(); safeOpen(open, matchId) })
  add(KDE_IFACE, KDE_PATH, 'Match', ([query]) => {
    const results = run([query])
    const matches = results.map((result, index) => [
      result.uri, result.title, 'text-x-generic', 30, Math.max(0.1, 0.9 - index * 0.05),
      [['subtext', { t: 's', v: `${result.path} — ${result.snippet}`.slice(0, 300) }]],
    ])
    return { signature: 'a(sssida{sv})', values: [matches] }
  })

  const introspect = (iface, body) => () => ({
    signature: 's',
    values: [`<!DOCTYPE node PUBLIC "-//freedesktop//DTD D-BUS Object Introspection 1.0//EN" "http://www.freedesktop.org/standards/dbus/1.0/introspect.dtd">\n<node><interface name="${iface}">${body}</interface></node>\n`],
  })
  const arg = (name, type, direction) => `<arg name="${name}" type="${type}" direction="${direction}"/>`
  const method = (name, ...args) => `<method name="${name}">${args.join('')}</method>`
  add('org.freedesktop.DBus.Introspectable', GNOME_PATH, 'Introspect', introspect(GNOME_IFACE, [
    method('GetInitialResultSet', arg('terms', 'as', 'in'), arg('results', 'as', 'out')),
    method('GetSubsearchResultSet', arg('previous_results', 'as', 'in'), arg('terms', 'as', 'in'), arg('results', 'as', 'out')),
    method('GetResultMetas', arg('identifiers', 'as', 'in'), arg('metas', 'aa{sv}', 'out')),
    method('ActivateResult', arg('identifier', 's', 'in'), arg('terms', 'as', 'in'), arg('timestamp', 'u', 'in')),
    method('LaunchSearch', arg('terms', 'as', 'in'), arg('timestamp', 'u', 'in')),
  ].join('')))
  add('org.freedesktop.DBus.Introspectable', KDE_PATH, 'Introspect', introspect(KDE_IFACE, [
    method('Actions', arg('matches', 'a(sss)', 'out')),
    method('Run', arg('matchId', 's', 'in'), arg('actionId', 's', 'in')),
    method('Match', arg('query', 's', 'in'), arg('matches', 'a(sssida{sv})', 'out')),
  ].join('')))
  return handlers
}

async function runService({ userData = defaultUserData(), address, open, log = () => {} } = {}) {
  let timer = null
  const bump = () => {
    clearTimeout(timer)
    timer = setTimeout(() => { log('idle exit'); process.exit(0) }, IDLE_EXIT_MS)
  }
  bump()
  const handlers = createHandlers({ searcher: createSearcher(userData), open, touch: bump })
  const bus = await dbus.connect({ address, handlers })
  bus.onClose(() => process.exit(0))
  await bus.requestName(GNOME_NAME)
  await bus.requestName(KDE_NAME)
  log('ready')
  return bus
}

module.exports = { GNOME_IFACE, GNOME_NAME, GNOME_PATH, KDE_IFACE, KDE_NAME, KDE_PATH, createHandlers, createSearcher, runService }

'use strict'

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const test = require('node:test')

const preloadPath = path.join(__dirname, 'preload.cjs')

/** Loads preload.cjs against a recording fake of `electron` and returns what it exposes. */
function loadPreload({ platform = process.platform, env = {} } = {}) {
  const calls = []
  const listeners = new Map()
  let exposed = null
  const fake = {
    contextBridge: { exposeInMainWorld: (name, api) => { exposed = { name, api } } },
    ipcRenderer: {
      invoke: (channel, ...args) => { calls.push(['invoke', channel, args]); return Promise.resolve(`result:${channel}`) },
      send: (channel, ...args) => { calls.push(['send', channel, args]) },
      on: (channel, listener) => { listeners.set(channel, [...(listeners.get(channel) ?? []), listener]) },
      removeListener: (channel, listener) => { listeners.set(channel, (listeners.get(channel) ?? []).filter((item) => item !== listener)) },
    },
    webUtils: { getPathForFile: (file) => file.path },
  }
  const originalLoad = Module._load
  const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
  const originalEnv = { ...process.env }
  Module._load = function patched(request, ...rest) { return request === 'electron' ? fake : originalLoad.call(this, request, ...rest) }
  Object.defineProperty(process, 'platform', { value: platform })
  Object.assign(process.env, env)
  delete require.cache[preloadPath]
  try { require(preloadPath) } finally {
    Module._load = originalLoad
    Object.defineProperty(process, 'platform', originalPlatform)
    for (const key of Object.keys(env)) { if (key in originalEnv) process.env[key] = originalEnv[key]; else delete process.env[key] }
    delete require.cache[preloadPath]
  }
  return { api: exposed.api, name: exposed.name, calls, listeners }
}

const SENTINELS = ['a1', 'a2', 'a3', 'a4']

/** Every callable of the exposed API (nested groups included) as a dotted path. */
function functionPaths(api, prefix = '') {
  return Object.entries(api).flatMap(([key, value]) => {
    if (typeof value === 'function') return [`${prefix}${key}`]
    return value && typeof value === 'object' ? functionPaths(value, `${prefix}${key}.`) : []
  })
}

const resolvePath = (api, dotted) => dotted.split('.').reduce((value, key) => value[key], api)

test('the renderer API is exposed once as window.fanotes and is frozen', () => {
  const { api, name } = loadPreload({ platform: 'linux' })
  assert.equal(name, 'fanotes')
  assert.ok(Object.isFrozen(api))
  assert.equal(api.platform, 'linux')
  assert.equal(typeof api.desktopTheme.get, 'function')
  assert.equal(loadPreload({ platform: 'win32' }).api.desktopTheme, undefined)
  assert.equal(loadPreload({ env: { FANOTES_FANOTE_FORMAT: '1' } }).api.fanoteFormatForced, true)
})

test('every API function talks to the same channel with the same arguments as before (characterization)', () => {
  const rows = []
  const { api } = loadPreload({ platform: 'linux' })
  for (const dotted of functionPaths(api).sort()) {
    const probe = loadPreload({ platform: 'linux' })
    const fn = resolvePath(probe.api, dotted)
    if (/(^|\.)on[A-Z]|\.onChange$/u.test(dotted)) {
      const received = []
      const off = fn((...args) => received.push(args))
      assert.equal(typeof off, 'function', `${dotted} returns an unsubscribe function`)
      const [[channel, [listener]]] = [...probe.listeners.entries()].map(([name, list]) => [name, list])
      listener({ sender: 'x' }, 'p1', 'p2')
      off()
      assert.equal(probe.listeners.get(channel).length, 0, `${dotted} unsubscribes`)
      assert.equal(typeof fn('not a function'), 'function', `${dotted} ignores a non-function callback`)
      rows.push([dotted, 'listen', channel, received])
    } else {
      fn(...SENTINELS)
      rows.push([dotted, 'call', probe.calls])
    }
  }
  const digest = crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex')
  assert.equal(rows.length, 282)
  assert.equal(digest, '70fb319c3cf1a6d7c67510ca615b2f5328794856bb39346ab4d1a065ed82ca1a')
})

test('settings saves tell main the secrets are complete only after they were loaded', async () => {
  const { api, calls } = loadPreload()
  await api.saveSettings({ a: 1 }, { reason: 'x' })
  assert.deepEqual(calls.at(-1)[2], [{ a: 1 }, { reason: 'x' }])
  await api.loadSecureSettings()
  await api.saveSettings({ a: 1 }, { reason: 'x' })
  assert.deepEqual(calls.at(-1)[2], [{ a: 1 }, { reason: 'x', secretsLoaded: true }])
  await api.saveSettings({ a: 1 })
  assert.deepEqual(calls.at(-1)[2], [{ a: 1 }, { secretsLoaded: true }])
})

test('openFanoteFiles sends only resolvable file paths', async () => {
  const { api, calls } = loadPreload()
  assert.equal(await api.openFanoteFiles([]), 0)
  assert.equal(await api.openFanoteFiles('nope'), 0)
  assert.equal(calls.length, 0)
  await api.openFanoteFiles([{ path: '/a.fanote' }, { path: '' }, { path: 5 }, null])
  assert.deepEqual(calls[0].slice(1), ['fanotes:open-fanote-paths', [['/a.fanote']]])
})

// Every channel string the renderer can use must be known to the main process and vice versa.
const electronDir = __dirname
const preloadSource = fs.readFileSync(preloadPath, 'utf8')
const otherSources = fs.readdirSync(electronDir)
  .filter((file) => file.endsWith('.cjs') && !file.endsWith('.test.cjs') && file !== 'preload.cjs')
  .concat(path.join('note-insert', 'host.cjs'))
  .map((file) => [file, fs.readFileSync(path.join(electronDir, file), 'utf8')])
const literals = (source) => new Set([...source.matchAll(/'(fanotes:[\w-]+)'/gu)].map((match) => match[1]))

test('the preload channel table has no duplicate names or values', () => {
  const entries = [...preloadSource.matchAll(/^  (\w+): '(fanotes:[\w-]+)',$/gmu)]
  assert.ok(entries.length > 150)
  assert.equal(new Set(entries.map((entry) => entry[1])).size, entries.length)
  assert.equal(new Set(entries.map((entry) => entry[2])).size, entries.length)
  for (const [, key] of entries) assert.ok(new RegExp(`CHANNELS\\.${key}\\b`, 'u').test(preloadSource), `${key} is used by the API`)
})

test('every preload channel is known to a main-process module and every main channel is exposed', () => {
  const inPreload = literals(preloadSource)
  const inMain = new Set(otherSources.flatMap(([, source]) => [...literals(source)]))
  assert.deepEqual([...inPreload].filter((channel) => !inMain.has(channel)), [], 'in preload but unknown to the main process')
  assert.deepEqual([...inMain].filter((channel) => !inPreload.has(channel)), [], 'in the main process but missing in preload')
})

test('invoke() channels are registered with handle() and send() channels with ipcMain.on() in main.cjs', () => {
  const main = otherSources.find(([file]) => file === 'main.cjs')[1]
  const table = main.slice(main.indexOf('const IPC = Object.freeze({'))
  const mainChannels = Object.fromEntries([...table.slice(0, table.indexOf('\n})')).matchAll(/^  (\w+): '(fanotes:[\w-]+)'/gmu)].map((match) => [match[2], match[1]]))
  const handled = new Set([...main.matchAll(/\bhandle\(IPC\.(\w+)/gu)].map((match) => match[1]))
  const listened = new Set([...main.matchAll(/ipcMain\.on\(IPC\.(\w+)/gu)].map((match) => match[1]))
  const channelOf = Object.fromEntries([...preloadSource.matchAll(/^  (\w+): '(fanotes:[\w-]+)',$/gmu)].map((match) => [match[1], match[2]]))
  for (const [, kind, key] of preloadSource.matchAll(/\b(invoke|ipcRenderer\.send)\(CHANNELS\.(\w+)/gu)) {
    const mainKey = mainChannels[channelOf[key]]
    if (!mainKey) continue // registered by its own module (add-ons, .fanote conversion, sync, updater)
    if (kind === 'invoke') assert.ok(handled.has(mainKey) && !listened.has(mainKey), `${key}: invoke needs ipcMain.handle`)
    else assert.ok(listened.has(mainKey) && !handled.has(mainKey), `${key}: send needs ipcMain.on`)
  }
})

// Electron refuses a second handler for a channel while the app starts, so the window never opens. A merge that keeps
// both sides of the same lines can leave one twice.
test('main.cjs registers a handler for every channel only once', () => {
  const main = otherSources.find(([file]) => file === 'main.cjs')[1]
  const channels = [...main.matchAll(/^\s*(?:ipcMain\.)?handle\(IPC\.(\w+)/gmu)].map((match) => match[1])
  assert.ok(channels.length > 100, `only ${channels.length} handlers found: this test no longer reads main.cjs`)
  assert.deepEqual(channels.filter((channel, index) => channels.indexOf(channel) !== index), [])
})

import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

// The add-on system: manifest and index parsing, the registry fallback, block
// normalisation, the permission table versus the worker SDK, and the host
// runtime driven through a fake worker (permissions, argument checks, quotas,
// storage, events, crash accounting) – everything that must hold so that a
// broken or hostile add-on can only ever break itself.

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

const src = (rel) => readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')

try {
  const manifest = await server.ssrLoadModule('/src/lib/addons/manifest.ts')
  const registry = await server.ssrLoadModule('/src/lib/addons/registry.ts')
  const blocks = await server.ssrLoadModule('/src/lib/addons/blocks.ts')
  const protocol = await server.ssrLoadModule('/src/lib/addons/protocol.ts')
  const bootstrap = await server.ssrLoadModule('/src/lib/addons/workerBootstrap.ts')
  const storagePort = await server.ssrLoadModule('/src/lib/addons/storagePort.ts')
  const appBridge = await server.ssrLoadModule('/src/lib/addons/appBridge.ts')
  const browserApi = await server.ssrLoadModule('/src/lib/addons/browserAddonsApi.ts')

  // ── Manifest ──────────────────────────────────────────────────────────────
  const good = manifest.parseAddonManifest({
    id: 'wort-zaehler', name: 'Wortzähler', version: '1.2.0', description: 'Zählt.', author: { name: 'Fabio', url: 'https://github.com/fabio' },
    permissions: ['commands', 'ui', 'network'], networkHosts: ['api.example.com', '*.example.org'], categories: ['writing', 'nope'], keywords: ['a', 'a', 'b'], icon: 'icon.svg',
  }, { expectedId: 'wort-zaehler' })
  assert.deepEqual(good.errors, [])
  assert.deepEqual(good.manifest.categories, ['writing'])
  assert.deepEqual(good.manifest.keywords, ['a', 'b'])
  assert.equal(good.manifest.api, 1)
  assert.equal(manifest.ADDON_PERMISSION_LABELS.commands.risk, 'medium')
  assert.equal(appBridge.addonMayRunAppCommand('save'), true)
  assert.equal(appBridge.addonMayRunAppCommand('quit'), false)
  assert.equal(appBridge.addonMayRunAppCommand('onenote-import'), false)
  assert.equal(appBridge.addonMayRunAppCommand('sync-now'), false)
  assert.equal(appBridge.addonMayRunAppCommand('addon:other:run'), false)
  // AD3: the commands permission is an allow-list of navigation/view commands; nothing that edits or creates notes.
  for (const editing of ['insert-date', 'insert-date-time', 'duplicate-note', 'toggle-task', 'new-note', 'new-folder', 'daily', 'export-note', 'text-field', 'note-link', 'copy-wiki-link', 'import-story', 'unknown-new-command']) {
    assert.equal(appBridge.addonMayRunAppCommand(editing), false, `${editing} stays blocked`)
  }
  // The daily note is gone: an add-on that still asks for it gets a clear error (not a crash, not "permission denied").
  const removedBridge = appBridge.createAppAddonBridge({ language: () => 'de', paletteActions: () => [] })
  for (const gone of ['daily', 'daily-previous', 'daily-next']) {
    await assert.rejects(() => removedBridge.commands.execute(gone, {}), (error) => error.code === 'E_NO_COMMAND' && /nicht mehr verfügbar/u.test(error.message), `${gone} answers "no longer available"`)
  }
  assert.equal('dailyNotesFolder' in appBridge.safeSettingsView({ dailyNotesFolder: 'Tagesnotizen', defaultFolder: 'Inbox' }), false)
  for (const view of ['search', 'quick-open', 'calendar', 'nav-back', 'sidebar']) assert.equal(appBridge.addonMayRunAppCommand(view), true, `${view} is allowed`)
  assert.ok(good.warnings.some((w) => w.includes('nope')))

  const bad = manifest.parseAddonManifest({ id: 'Bad_ID', version: 'x', permissions: ['root'], api: 2, networkHosts: ['not a host'], main: 'index.js', homepage: 'http://x' }, { expectedId: 'other' })
  for (const needle of ['"id"', 'Ordnernamen', '"name"', '"version"', '"description"', '"author"', '"api"', 'root', 'ungültigen Host', '"main"', 'homepage']) {
    assert.ok(bad.errors.some((e) => e.includes(needle)), `manifest error for ${needle}: ${bad.errors.join(' | ')}`)
  }
  assert.ok(manifest.parseAddonManifest({ id: 'a-b', name: 'n', version: '1', description: 'd', author: 'x', permissions: ['network'] }).errors.some((e) => e.includes('networkHosts')))
  assert.ok(manifest.parseAddonManifest(null).errors.length > 0)
  assert.ok(manifest.parseAddonManifest('nope').errors.length > 0)

  assert.equal(manifest.compareAddonVersions('1.10.0', '1.9.0'), 1)
  assert.equal(manifest.compareAddonVersions('1.0.0-beta.1', '1.0.0'), -1)
  assert.equal(manifest.compareAddonVersions('2', '2.0.0'), 0)
  assert.equal(manifest.appSatisfiesMinVersion('2026.9.21', '2026.9.20'), true)
  assert.equal(manifest.appSatisfiesMinVersion('2026.9.19', '2026.9.20'), false)
  assert.equal(manifest.appSatisfiesMinVersion(undefined, '2026.9.20'), true)
  assert.equal(manifest.hostMatchesPattern('api.example.com', 'api.example.com'), true)
  assert.equal(manifest.hostMatchesPattern('a.b.example.org', '*.example.org'), true)
  assert.equal(manifest.hostMatchesPattern('example.org', '*.example.org'), false)
  assert.equal(manifest.hostMatchesPattern('evil-example.org', '*.example.org'), false)
  for (const permission of manifest.ADDON_PERMISSIONS) assert.ok(manifest.ADDON_PERMISSION_LABELS[permission]?.title, `label for ${permission}`)

  // ── Registry / source ─────────────────────────────────────────────────────
  const source = registry.parseAddonSource('Nikoheld/FaNotes-Addons#main')
  assert.equal(source.kind, 'github')
  assert.equal(source.indexUrl, 'https://raw.githubusercontent.com/Nikoheld/FaNotes-Addons/main/index.json')
  assert.equal(registry.parseAddonSource('  ').indexUrl, registry.parseAddonSource(registry.DEFAULT_ADDON_SOURCE).indexUrl)
  assert.equal(registry.parseAddonSource('owner/repo#dev').branch, 'dev')
  const urlSource = registry.parseAddonSource('https://raw.githubusercontent.com/o/r/b/')
  assert.equal(urlSource.kind, 'url')
  assert.equal(urlSource.indexUrl, 'https://raw.githubusercontent.com/o/r/b/index.json')
  assert.equal(urlSource.repoUrl, 'https://github.com/o/r/tree/b')
  assert.equal(registry.isAllowedAddonFetchUrl('https://raw.githubusercontent.com/x/y/main/index.json'), true)
  assert.equal(registry.isAllowedAddonFetchUrl('https://evil.example/index.json'), false)
  assert.equal(registry.isAllowedAddonFetchUrl('http://raw.githubusercontent.com/x'), false)
  assert.equal(registry.isAllowedAddonFetchUrl('https://user:pw@raw.githubusercontent.com/x'), false)

  const indexJson = {
    schema: 1,
    addons: [
      { id: 'b-addon', name: 'Beta', version: '1.0.0', description: 'd', author: 'x', path: 'addons/b-addon', files: { 'main.js': { size: 10, sha256: 'ab'.repeat(32) } }, updatedAt: '2026-09-08T00:00:00Z' },
      { id: 'a-addon', name: 'Alpha', version: '2.0.0', description: 'd', author: 'x', icon: 'icon.svg', path: '../escape', files: { 'main.js': { size: 1, sha256: 'not-hex' } } },
      { id: 'a-addon', name: 'Dup', version: '1', description: 'd', author: 'x' },
      { id: 'BROKEN', name: 'x', version: '1', description: 'd', author: 'x' },
    ],
  }
  const parsed = registry.parseAddonIndex(indexJson, source)
  assert.equal(parsed.origin, 'index')
  assert.deepEqual(parsed.entries.map((e) => e.manifest.id), ['a-addon', 'b-addon'], 'sorted by name, duplicates and broken dropped')
  assert.equal(parsed.entries[0].path, 'addons/a-addon', 'path traversal falls back to addons/<id>')
  assert.equal(parsed.entries[0].files['main.js'].sha256, undefined, 'invalid sha ignored')
  assert.equal(parsed.entries[0].iconUrl, 'https://raw.githubusercontent.com/Nikoheld/FaNotes-Addons/main/addons/a-addon/icon.svg')
  assert.equal(parsed.entries[1].mainUrl, 'https://raw.githubusercontent.com/Nikoheld/FaNotes-Addons/main/addons/b-addon/main.js')
  assert.equal(parsed.entries[1].updatedAt, '2026-09-08T00:00:00Z')
  assert.ok(parsed.problems.some((p) => p.includes('doppelter')))
  assert.ok(registry.parseAddonIndex({ schema: 99, addons: [] }, source).problems[0].includes('Schema'))

  // Fallback: index missing → contents API listing → manifests.
  const requested = []
  const fakeFetch = async (url) => {
    requested.push(url)
    if (url.endsWith('/index.json')) throw new Error('404')
    if (url.startsWith('https://api.github.com/repos/Nikoheld/FaNotes-Addons/contents/addons')) {
      return JSON.stringify([{ type: 'dir', name: 'hello' }, { type: 'dir', name: 'broken' }, { type: 'file', name: 'README.md' }])
    }
    if (url.endsWith('/addons/hello/manifest.json')) return JSON.stringify({ id: 'hello', name: 'Hello', version: '1.0.0', description: 'd', author: 'x' })
    if (url.endsWith('/addons/broken/manifest.json')) return '{ not json'
    throw new Error(`unexpected ${url}`)
  }
  const listed = await registry.fetchAddonIndex(source, fakeFetch)
  assert.equal(listed.origin, 'listing')
  assert.deepEqual(listed.entries.map((e) => e.manifest.id), ['hello'])
  assert.ok(listed.problems.some((p) => p.startsWith('broken:')))
  assert.ok(requested.every((url) => registry.isAllowedAddonFetchUrl(url)), 'every registry request stays on GitHub hosts')

  const hits = registry.searchAddonEntries(parsed.entries, 'alpha', null)
  assert.deepEqual(hits.map((e) => e.manifest.id), ['a-addon'])
  assert.equal(registry.searchAddonEntries(parsed.entries, '', 'writing').length, 0)

  // ── Blocks ────────────────────────────────────────────────────────────────
  const tree = blocks.normaliseAddonBlocks([
    { type: 'heading', text: 'x'.repeat(500), level: 7 },
    { type: 'button', id: 'bad id!', label: 'Go', primary: 'yes', onclick: 'alert(1)' },
    { type: 'input', id: 'q', rows: 999, multiline: true },
    { type: 'select', id: 's', options: ['a', { value: 'b', label: 'B' }, 5, null] },
    { type: 'list', id: 'l', items: [{ id: 'n1', title: 'one', badge: 'x'.repeat(50) }, 'plain', 7] },
    { type: 'progress', value: 7 },
    { type: 'script', src: 'evil.js' },
    { type: 'row', children: [{ type: 'row', children: [{ type: 'row', children: [{ type: 'row', children: [{ type: 'row', children: [{ type: 'text', text: 'deep' }] }] }] }] }] },
    'garbage',
  ])
  assert.equal(tree[0].level, 2)
  assert.equal(tree[0].text.length, 200)
  assert.match(tree[1].id, /^button-\d+$/)
  assert.equal(tree[1].primary, false)
  assert.equal(Object.hasOwn(tree[1], 'onclick'), false)
  assert.equal(tree[2].rows, 20)
  assert.deepEqual(tree[3].options, [{ value: 'a', label: 'a' }, { value: 'b', label: 'B' }, { value: '5', label: '5' }, { value: '', label: '' }])
  assert.equal(tree[4].items[0].badge.length, 24)
  assert.equal(tree[4].items[1].title, 'plain')
  assert.equal(tree[5].value, 1)
  assert.equal(tree.some((b) => b.type === 'script'), false)
  const depth = (b) => (b.type === 'row' ? 1 + Math.max(0, ...b.children.map(depth)) : 0)
  assert.ok(depth(tree[6]) <= blocks.ADDON_BLOCK_LIMITS.maxDepth)
  assert.equal(tree.length, 7)
  const flood = blocks.normaliseAddonBlocks(Array.from({ length: 1000 }, () => ({ type: 'divider' })))
  assert.equal(flood.length, blocks.ADDON_BLOCK_LIMITS.maxBlocks)
  assert.deepEqual(blocks.normaliseAddonBlocks(undefined), [])
  assert.equal(blocks.normaliseAddonBlocks({ type: 'text', text: 'one' }).length, 1)

  // ── Protocol ↔ worker SDK ─────────────────────────────────────────────────
  const sdk = bootstrap.ADDON_WORKER_BOOTSTRAP

  // AD1/AD2: the worker scope is locked before any add-on code can run (storage, network, nested workers), also
  // where the browser keeps them: on the prototype chain of the global. (The real Chromium/Electron worker is
  // exercised by scripts/check-bughunt-4.mjs.)
  {
    const vm = createRequire(import.meta.url)('node:vm')
    class WorkerGlobalScope {}
    Object.setPrototypeOf(WorkerGlobalScope.prototype, EventTarget.prototype)
    const names = ['indexedDB', 'caches', 'fetch', 'XMLHttpRequest', 'WebSocket', 'Worker', 'BroadcastChannel', 'importScripts']
    for (const name of names) Object.defineProperty(WorkerGlobalScope.prototype, name, { get: () => `real-${name}`, configurable: true })
    const scope = new WorkerGlobalScope()
    scope.postMessage = () => {}
    scope.addEventListener = () => {}
    class WorkerNavigator {}
    Object.defineProperty(WorkerNavigator.prototype, 'storage', { get: () => 'real-storage', configurable: true })
    Object.defineProperty(WorkerNavigator.prototype, 'serviceWorker', { get: () => 'real-sw', configurable: true })
    const navigator = new WorkerNavigator()
    assert.equal(scope.indexedDB, 'real-indexedDB', 'control: the fake scope exposes the API before the bootstrap runs')
    vm.runInContext(bootstrap.ADDON_WORKER_BOOTSTRAP, vm.createContext({ self: scope, navigator, console, EventTarget }))
    for (const name of names) {
      assert.equal(scope[name], undefined, `${name} is gone from the worker scope`)
      assert.equal(Reflect.get(WorkerGlobalScope.prototype, name, scope), undefined, `${name} is gone from the prototype too`)
      assert.equal(Object.getOwnPropertyDescriptor(scope, name).configurable, false, `${name} cannot be put back`)
    }
    assert.equal(navigator.storage, undefined, 'navigator.storage (origin private file system) is gone')
    assert.equal(navigator.serviceWorker, undefined)
  }
  const sdkMethods = new Set()
  for (const match of sdk.matchAll(/api\('([a-z]+)', \[([^\]]+)\]\)/gu)) {
    for (const name of match[2].matchAll(/'([A-Za-z]+)'/gu)) sdkMethods.add(`${match[1]}.${name[1]}`)
  }
  for (const match of sdk.matchAll(/call\('([a-z]+(?:\.[A-Za-z]+)+)'/gu)) sdkMethods.add(match[1])
  const table = Object.keys(protocol.ADDON_METHOD_PERMISSIONS)
  for (const method of sdkMethods) assert.ok(table.includes(method), `worker SDK calls "${method}" which the host table does not know`)
  for (const method of table) {
    if (method === 'app.info' || method === 'app.log') continue
    assert.ok(sdkMethods.has(method), `host method "${method}" is not exposed by the worker SDK`)
  }
  for (const [method, permission] of Object.entries(protocol.ADDON_METHOD_PERMISSIONS)) {
    if (permission !== null) assert.ok(manifest.ADDON_PERMISSIONS.includes(permission), `${method} needs unknown permission ${permission}`)
  }
  assert.ok(!sdk.includes('${'), 'the bootstrap is String.raw and must not contain template placeholders')
  assert.ok(sdk.includes("self.addEventListener('error'") && sdk.includes("'unhandledrejection'"), 'worker reports uncaught errors instead of dying silently')
  assert.ok(sdk.includes("message.t === 'ping'"), 'worker answers pings')
  const err = protocol.serializeAddonError(Object.assign(new Error('boom'), { code: 'E_X' }))
  assert.deepEqual([err.name, err.message, err.code], ['Error', 'boom', 'E_X'])
  assert.equal(protocol.serializeAddonError('str').message, 'str')
  assert.equal(protocol.isAddonEventName('note:opened'), true)
  assert.equal(protocol.isAddonEventName('app:idle'), false, 'only events App.tsx actually emits are subscribable')
  const app = src('src/App.tsx')
  for (const event of protocol.ADDON_EVENTS) assert.ok(app.includes(`addonRuntime.emit('${event}'`), `App.tsx emits ${event}`)

  // ── Storage port / browser API / bridge helpers ───────────────────────────
  const record = storagePort.parseInstalledAddonRecord({ id: 'x-y', manifest: { id: 'x-y', name: 'X', version: '1', description: 'd', author: 'a' }, enabled: true, installedAt: 'now', updatedAt: 'now', source: 's', path: 'addons/x-y', mainSha256: 'f'.repeat(64), origin: 'store' })
  assert.equal(record?.id, 'x-y')
  assert.equal(storagePort.parseInstalledAddonRecord({ id: 'x-y', manifest: { id: 'other' } }), null)
  assert.equal(storagePort.parseInstalledAddonRecord('nope'), null)
  const fetchText = storagePort.createAddonFetchText({ fetchText: async (url) => `ok:${url}` })
  assert.equal(await fetchText('https://raw.githubusercontent.com/a/b/c/d'), 'ok:https://raw.githubusercontent.com/a/b/c/d')
  await assert.rejects(fetchText('https://evil.example/x'), /nicht erlaubt/u)
  assert.equal(browserApi.rewriteAddonUrlForProxy('https://raw.githubusercontent.com/a/b/main/index.json', 'https://fasrv.example/notes/'), 'https://fasrv.example/notes/addons-registry/a/b/main/index.json')
  assert.equal(browserApi.rewriteAddonUrlForProxy('https://api.github.com/repos/a/b/contents/addons?ref=main', 'https://fasrv.example/notes/'), 'https://fasrv.example/notes/addons-api/repos/a/b/contents/addons?ref=main')

  const view = appBridge.safeSettingsView({ theme: 'dark', uiLanguage: 'de', openAiKey: 'sk-secret', remoteSupportToken: 'x', vaultPath: '/home/me', editorFontSize: 14, nested: { a: 1 } })
  assert.deepEqual(view, { uiLanguage: 'de', theme: 'dark', editorFontSize: 14 })
  const notes = appBridge.flattenNoteTree([
    { name: 'Mathe', relativePath: 'Mathe', kind: 'folder', children: [{ name: 'A.md', relativePath: 'Mathe/A.md', kind: 'file', extension: 'md', modifiedAt: 't', size: 3 }, { name: 'x.png', relativePath: 'Mathe/x.png', kind: 'file' }] },
    { name: 'B.pdf', relativePath: 'B.pdf', kind: 'file' },
  ])
  assert.deepEqual(notes.map((n) => [n.path, n.title, n.folder]), [['Mathe/A.md', 'A', 'Mathe'], ['B.pdf', 'B', '']])

  // ── Runtime through a fake worker ─────────────────────────────────────────
  // Node has no Web Worker / blob URLs; stub just enough for the runtime to spawn
  // "workers" whose messages we script by hand.
  const workers = []
  class FakeWorker {
    constructor(url, options) {
      this.url = url
      this.name = options?.name
      this.listeners = new Map()
      this.sent = []
      this.onHostMessage = null
      workers.push(this)
    }
    addEventListener(type, fn) { (this.listeners.get(type) ?? this.listeners.set(type, new Set()).get(type)).add(fn) }
    removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn) }
    emit(type, data) { for (const fn of [...(this.listeners.get(type) ?? [])]) fn({ data, message: data?.message, preventDefault() {} }) }
    postMessage(message) {
      this.sent.push(message)
      if (message.t === 'init') queueMicrotask(() => this.emit('message', { t: 'ready', exports: [] }))
      else if (message.t === 'invoke') queueMicrotask(() => this.emit('message', { t: 'result', id: message.id, ok: true, value: message.kind === 'activate' ? { commands: [], listeners: [] } : true }))
      else if (message.t === 'ping') queueMicrotask(() => this.emit('message', { t: 'pong', id: message.id }))
      if (this.onHostMessage) this.onHostMessage(message)
    }
    terminate() { this.terminated = true }
  }
  globalThis.Worker = FakeWorker
  globalThis.window = { setTimeout, clearTimeout }
  if (!URL.createObjectURL) {
    URL.createObjectURL = () => `blob:fake/${Math.random()}`
    URL.revokeObjectURL = () => {}
  }
  if (typeof globalThis.structuredClone !== 'function') globalThis.structuredClone = (v) => JSON.parse(JSON.stringify(v))

  const runtimeModule = await server.ssrLoadModule('/src/lib/addons/runtime.ts')
  const runtime = new runtimeModule.AddonRuntime()

  const files = new Map()
  const data = new Map()
  const records = new Map()
  const port = {
    list: async () => [...records.values()],
    save: async (r) => { records.set(r.id, r) },
    remove: async (id) => { records.delete(id); files.delete(id); data.delete(id) },
    readFile: async (id, name) => files.get(id)?.[name] ?? null,
    writeFiles: async (id, next) => { files.set(id, { ...(files.get(id) ?? {}), ...next }) },
    readData: async (id) => data.get(id) ?? null,
    writeData: async (id, value) => { data.set(id, value) },
  }
  const toasts = []
  const written = []
  const bridge = {
    appVersion: '2026.9.21', platform: 'linux', language: 'de', web: false,
    notes: {
      list: async () => [{ path: 'A.md', title: 'A', folder: '', modifiedAt: null, size: 1 }],
      tree: async () => [],
      read: async (path) => (path === 'A.md' ? 'hello' : ''),
      exists: async (path) => path === 'A.md',
      write: async (path, content) => { written.push([path, content]) },
      create: async () => 'New.md',
      open: async () => {},
      search: async () => [],
      active: () => ({ path: 'A.md', title: 'A', kind: 'markdown' }),
    },
    vault: { createFolder: async () => 'F', rename: async () => 'R', move: async () => 'M', trash: async () => {} },
    editor: { getText: () => 'text', getSelection: () => null, insert: () => true, replaceSelection: () => true, setText: () => true, format: () => true },
    ink: { read: async () => null },
    stats: { read: async () => ({}) },
    settings: { read: () => ({ theme: 'dark' }) },
    clipboard: { writeText: async () => {} },
    net: { fetch: async (url) => ({ status: 200, statusText: 'OK', headers: {}, body: `body:${url}`, url }) },
    ui: { toast: (m, k) => toasts.push([m, k]), confirm: async () => true, prompt: async () => 'typed', openExternal: async () => {} },
    commands: { execute: async () => true, list: () => [{ id: 'save', label: 'Speichern', group: 'Dateien' }] },
  }
  runtime.attach(bridge, port)

  const install = async (id, permissions, extra = {}) => {
    const m = manifest.parseAddonManifest({ id, name: id.toUpperCase(), version: '1.0.0', description: 'd', author: 'a', permissions, ...extra }).manifest
    await runtime.installLocal({ manifest: JSON.stringify(m), main: 'export {}' })
  }
  await runtime.start()
  await install('reader', ['notes:read', 'ui', 'storage', 'commands'])
  await install('writer', ['notes:write', 'network'], { networkHosts: ['api.example.com'] })
  await install('calreader', ['notes:read', 'notes:write', 'calendar:read', 'homework:read'])
  assert.equal(runtime.getState().statuses.reader.state, 'running')
  assert.equal(runtime.getState().statuses.writer.state, 'running')
  const readerWorker = workers.find((w) => w.name === 'fanotes-addon:reader')
  const writerWorker = workers.find((w) => w.name === 'fanotes-addon:writer')
  const calWorker = workers.find((w) => w.name === 'fanotes-addon:calreader')
  assert.ok(readerWorker && writerWorker)
  assert.equal(readerWorker.sent[0].t, 'init')
  assert.deepEqual(readerWorker.sent[0].addon.permissions, ['notes:read', 'ui', 'storage', 'commands'])

  let seq = 1000
  const awaiting = new Map()
  const call = (worker, method, ...args) => new Promise((resolve) => {
    const id = ++seq
    awaiting.set(id, resolve)
    if (!worker.onHostMessage) {
      worker.onHostMessage = (message) => {
        if (message.t !== 'reply') return
        const done = awaiting.get(message.id)
        if (done) { awaiting.delete(message.id); done(message) }
      }
    }
    worker.emit('message', { t: 'call', id, method, args })
  })
  const ok = async (worker, method, ...args) => {
    const reply = await call(worker, method, ...args)
    assert.equal(reply.ok, true, `${method}: ${reply.error?.message}`)
    return reply.value
  }
  const fails = async (worker, code, method, ...args) => {
    const reply = await call(worker, method, ...args)
    assert.equal(reply.ok, false, `${method} should fail with ${code}`)
    assert.equal(reply.error.code, code, `${method}: ${reply.error.message}`)
  }

  assert.equal((await ok(readerWorker, 'app.info')).addon.id, 'reader')
  assert.deepEqual(await ok(readerWorker, 'notes.list'), [{ path: 'A.md', title: 'A', folder: '', modifiedAt: null, size: 1 }])
  assert.equal(await ok(readerWorker, 'notes.read', 'A.md'), 'hello')
  await fails(readerWorker, 'E_PERMISSION', 'notes.write', 'A.md', 'x')
  await fails(readerWorker, 'E_PERMISSION', 'net.fetch', 'https://api.example.com/x')
  await fails(readerWorker, 'E_PERMISSION', 'editor.getText')
  await fails(readerWorker, 'E_UNKNOWN_METHOD', 'notes.delete', 'A.md')
  await fails(readerWorker, 'E_UNKNOWN_METHOD', '__proto__.polluted')
  await fails(readerWorker, 'E_ARGS', 'notes.read', '../secret.md')
  await fails(readerWorker, 'E_ARGS', 'notes.read', '')
  await fails(readerWorker, 'E_ARGS', 'notes.read', 42)
  await fails(readerWorker, 'E_TOO_LARGE', 'notes.search', 'x'.repeat(501))

  await fails(writerWorker, 'E_PERMISSION', 'notes.read', 'A.md')
  await ok(writerWorker, 'notes.write', 'A.md', 'new text')
  assert.deepEqual(written.at(-1), ['A.md', 'new text'])
  await fails(writerWorker, 'E_TOO_LARGE', 'notes.write', 'A.md', 'x'.repeat(protocol.ADDON_LIMITS.maxNoteBytes + 1))
  await fails(writerWorker, 'E_NETWORK', 'net.fetch', 'http://api.example.com/x')
  await fails(writerWorker, 'E_NETWORK', 'net.fetch', 'https://evil.example.com/x')
  await fails(writerWorker, 'E_ARGS', 'net.fetch', 'not a url')
  const response = await ok(writerWorker, 'net.fetch', 'https://api.example.com/x', { method: 'post', headers: { Cookie: 'steal', 'X-Token': 'ok', Authorization: 'no' } })
  assert.equal(response.body, 'body:https://api.example.com/x')

  // Panels, status items and commands are quota-limited per add-on.
  for (let i = 0; i < protocol.ADDON_LIMITS.maxPanelsPerAddon; i += 1) await ok(readerWorker, 'ui.panel.show', { id: `p${i}`, title: 'P', blocks: [{ type: 'text', text: 'hi' }] })
  await fails(readerWorker, 'E_LIMIT', 'ui.panel.show', { id: 'one-too-many', title: 'P', blocks: [] })
  await ok(readerWorker, 'ui.panel.show', { id: 'p0', title: 'Renamed', blocks: undefined })
  assert.equal(runtime.getState().panels.find((p) => p.id === 'p0').title, 'Renamed')
  assert.equal(runtime.getState().panels.find((p) => p.id === 'p0').blocks[0].text, 'hi', 'blocks kept when only the title changes')
  await ok(readerWorker, 'ui.panel.update', 'p1', [{ type: 'button', id: 'go', label: 'Go' }])
  await fails(readerWorker, 'E_NO_PANEL', 'ui.panel.update', 'missing', [])
  await ok(readerWorker, 'ui.panel.close', 'p1')
  assert.equal(runtime.getState().panels.filter((p) => p.addonId === 'reader').length, protocol.ADDON_LIMITS.maxPanelsPerAddon - 1)
  await fails(writerWorker, 'E_PERMISSION', 'ui.panel.show', { id: 'x', title: 'x', blocks: [] })

  for (let i = 0; i < protocol.ADDON_LIMITS.maxStatusItemsPerAddon; i += 1) await ok(readerWorker, 'ui.status.set', { id: `s${i}`, text: `S${i}` })
  await fails(readerWorker, 'E_LIMIT', 'ui.status.set', { id: 'more', text: 'x' })
  await ok(readerWorker, 'ui.status.set', { id: 's0', text: '   ' })
  assert.equal(runtime.getState().statusItems.filter((s) => s.addonId === 'reader').length, protocol.ADDON_LIMITS.maxStatusItemsPerAddon - 1, 'empty text removes the item')
  await fails(readerWorker, 'E_TOO_LARGE', 'ui.status.set', { id: 's9', text: 'x'.repeat(61) })

  await ok(readerWorker, 'commands.register', { id: 'hello', title: 'Hallo' })
  await fails(readerWorker, 'E_ARGS', 'commands.register', { id: 'bad id', title: 'x' })
  assert.ok(runtime.getState().commands.some((c) => c.addonId === 'reader' && c.id === 'hello'))
  const listed2 = await ok(readerWorker, 'commands.list')
  assert.ok(listed2.some((c) => c.id === 'save') && listed2.some((c) => c.id === 'hello' && c.group === 'Add-on: READER'))
  await ok(readerWorker, 'ui.toast', 'hi there', 'success')
  assert.deepEqual(toasts.at(-1), ['READER: hi there', 'success'], 'toasts carry the add-on name')

  // Events: subscribing checks the permission the payload needs.
  await ok(readerWorker, 'events.subscribe', 'note:opened')
  await ok(readerWorker, 'events.subscribe', 'note:changed')
  await fails(readerWorker, 'E_PERMISSION', 'events.subscribe', 'ink:stroke')
  await fails(readerWorker, 'E_ARGS', 'events.subscribe', 'app:idle')
  await fails(writerWorker, 'E_PERMISSION', 'events.subscribe', 'note:changed')
  assert.equal(runtime.hasSubscribers('note:opened'), true)
  assert.equal(runtime.hasSubscribers('ink:stroke'), false)
  const before = readerWorker.sent.length
  runtime.emit('note:opened', { path: 'A.md', title: 'A', kind: 'markdown' })
  runtime.emit('ink:stroke', { path: 'A.md' })
  const events = readerWorker.sent.slice(before).filter((m) => m.t === 'invoke' && m.kind === 'event')
  assert.deepEqual(events.map((m) => m.payload.name), ['note:opened'], 'only subscribed events reach the worker')
  assert.equal(writerWorker.sent.filter((m) => m.t === 'invoke' && m.kind === 'event').length, 0)

  // N1-AD6: the calendar and homework stores are notes; notes:* must not reach them without the matching permission.
  const storeSpellings = ['Kalender.md', 'kalender.md', 'KALENDER.MD', './Kalender.md', '/Kalender.md', '\\Kalender.md', 'Kalender.md.', 'Kalender.md ', 'Hausaufgaben.md', 'hausaufgaben.MD', './/Hausaufgaben.md']
  for (const spelling of storeSpellings) {
    const reply = await call(readerWorker, 'notes.read', spelling)
    assert.equal(reply.ok, false, `notes.read ${JSON.stringify(spelling)} must be refused without calendar/homework permission`)
    for (const [worker, method, extra] of [[writerWorker, 'notes.write', 'x'], [calWorker, 'notes.write', 'x'], [calWorker, 'notes.append', 'x']]) {
      const refused = await call(worker, method, spelling, extra)
      assert.equal(refused.ok, false, `${method} ${JSON.stringify(spelling)} must be refused`)
      assert.ok(['E_PERMISSION', 'E_ARGS'].includes(refused.error.code), refused.error.code)
    }
  }
  await fails(readerWorker, 'E_PERMISSION', 'notes.read', 'Kalender.md')
  await fails(readerWorker, 'E_PERMISSION', 'notes.read', 'Hausaufgaben.md')
  await fails(calWorker, 'E_ARGS', 'notes.read', '../Kalender.md')
  await ok(calWorker, 'notes.read', 'Kalender.md')
  await ok(calWorker, 'notes.read', 'kalender.MD')
  await ok(calWorker, 'notes.read', 'Hausaufgaben.md')
  await ok(readerWorker, 'notes.read', 'Sub/Kalender.md')
  assert.equal(written.some(([path]) => /kalender|hausaufgaben/iu.test(path)), false, 'no store write reached the host')

  // Storage: isolated per add-on, bounded.
  await ok(readerWorker, 'storage.set', 'k', { n: 1 })
  assert.deepEqual(await ok(readerWorker, 'storage.get', 'k'), { n: 1 })
  assert.equal(await ok(readerWorker, 'storage.get', 'missing'), null)
  await fails(readerWorker, 'E_TOO_LARGE', 'storage.set', 'big', 'x'.repeat(protocol.ADDON_LIMITS.maxStorageBytes))
  assert.deepEqual(await ok(readerWorker, 'storage.keys'), ['k'])
  {
    // N1-AD7: one cap in UTF-8 bytes. 400k euro signs are 400k chars but 1.2 MB, over the cap in both renderer and main.
    await fails(readerWorker, 'E_TOO_LARGE', 'storage.set', 'wide', '€'.repeat(400_000))
    assert.equal(await ok(readerWorker, 'storage.get', 'wide'), null, 'a rejected value never enters the cache')
    const addonsCjs = createRequire(import.meta.url)('../electron/addons.cjs')
    assert.equal(addonsCjs.MAX_DATA_BYTES, protocol.ADDON_LIMITS.maxStorageBytes, 'renderer and main share one storage cap')
    // A main-side rejection rejects the call and leaves the cache on the last value that reached the disk.
    const baseWrite0 = port.writeData
    port.writeData = async () => { throw new Error('main said no') }
    await fails(readerWorker, 'E_HOST', 'storage.set', 'k', { n: 2 })
    await fails(readerWorker, 'E_HOST', 'storage.set', 'fresh', 1)
    port.writeData = baseWrite0
    assert.deepEqual(await ok(readerWorker, 'storage.get', 'k'), { n: 1 }, 'the cache did not keep the rejected value')
    assert.equal(await ok(readerWorker, 'storage.get', 'fresh'), null)
    assert.deepEqual(await ok(readerWorker, 'storage.keys'), ['k'])
  }
  await fails(writerWorker, 'E_PERMISSION', 'storage.get', 'k')
  assert.equal(JSON.parse(data.get('reader')).k.n, 1)
  assert.equal(data.has('writer'), false)

  // N1-AD1: concurrent storage.set calls on a cold cache must all land (randomized port delays).
  let lcg = 12345
  const rnd = () => { lcg = (lcg * 1103515245 + 12345) % 2147483648; return lcg / 2147483648 }
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
  const baseRead = port.readData
  const baseWrite = port.writeData
  port.readData = async (id) => { await sleep(rnd() * 8); return baseRead(id) }
  port.writeData = async (id, value) => { await sleep(rnd() * 8); return baseWrite(id, value) }
  for (let round = 0; round < 6; round++) {
    const id = `cold-${round}`
    await install(id, ['storage'])
    const w = workers.find((x) => x.name === `fanotes-addon:${id}`)
    const keys = Array.from({ length: 8 }, (_, i) => `key${i}`)
    const replies = await Promise.all(keys.map((k, i) => call(w, 'storage.set', k, i)))
    assert.ok(replies.every((r) => r.ok), 'concurrent storage.set calls succeed')
    assert.deepEqual((await ok(w, 'storage.keys')).sort(), keys, `round ${round}: no key lost by concurrent cold-cache sets`)
    assert.deepEqual(Object.keys(JSON.parse(data.get(id))).sort(), keys, `round ${round}: persisted data holds every key`)
  }
  port.readData = baseRead
  port.writeData = baseWrite

  // Un-awaited notes.append / ink.write calls on one target must all land (read-modify-write is serialized per path).
  {
    const store = new Map([['closed.md', '']])
    const origRead = bridge.notes.read
    const origWrite = bridge.notes.write
    bridge.notes.read = async (path) => { const value = store.get(path) ?? ''; await sleep(rnd() * 6); return value }
    bridge.notes.write = async (path, content) => { await sleep(rnd() * 6); store.set(path, content) }
    const lines = ['a', 'b', 'c', 'd', 'e', 'f']
    const replies = await Promise.all(lines.map((line) => call(calWorker, 'notes.append', 'closed.md', line)))
    assert.ok(replies.every((r) => r.ok), 'concurrent appends succeed')
    assert.deepEqual(store.get('closed.md').split('\n').sort(), lines, 'no appended line is lost')

    // The real bridge over a file: `before` runs right before the write reaches it, as the sync or an autosave may.
    const file = { text: '# A\n', open: null, before: null }
    const mark = (await server.ssrLoadModule('/src/lib/lateNoteWrite.ts')).noteTextFingerprint
    const notes = appBridge.createAppAddonBridge({
      language: () => 'de',
      noteContent: () => file.open, openText: () => file.open,
      updateOpenNote: (path, content) => { if (file.open === null) return false; file.open = content; return true },
      readFile: async () => file.text,
      writeFile: async (path, content, version) => {
        if (file.before) { const run = file.before; if (!file.always) file.before = null; run() }
        if (mark(file.text) !== version) throw new Error('NOTE_STALE: test')
        file.text = content
      },
    }).notes
    Object.assign(bridge.notes, { read: notes.read, write: notes.write })
    await install('blind', ['notes:write'])
    const blindWorker = workers.find((w) => w.name === 'fanotes-addon:blind')
    // Changed since the add-on read it: refused, and nothing is written. After reading again it may write.
    await ok(calWorker, 'notes.read', 'A.md')
    file.text = '# A\nneu getippt\n'
    await fails(calWorker, 'E_CHANGED', 'notes.write', 'A.md', '# A\nvom Add-on\n')
    assert.equal(file.text, '# A\nneu getippt\n', 'the newer text stays')
    await ok(calWorker, 'notes.read', 'A.md')
    await ok(calWorker, 'notes.write', 'A.md', '# A\nvom Add-on\n')
    await ok(calWorker, 'notes.write', 'A.md', '# A\nvom Add-on, noch einmal\n')
    // The same for the open note, whose text nobody saved yet.
    file.open = '# A\ngerade getippt'
    await fails(calWorker, 'E_CHANGED', 'notes.write', 'A.md', 'x')
    assert.equal(file.open, '# A\ngerade getippt')
    file.open = null
    // Changed while it is written: also for an add-on that never read the note; without that it may write as before.
    file.before = () => { file.text += 'vom Sync\n' }
    await fails(blindWorker, 'E_CHANGED', 'notes.write', 'A.md', 'x')
    assert.match(file.text, /vom Sync/u)
    await ok(blindWorker, 'notes.write', 'A.md', 'eins')
    file.text = 'zwei'
    await ok(blindWorker, 'notes.write', 'A.md', 'drei')
    // An append is made again on the newer text, at most three times.
    file.before = () => { file.text += '\nvom Sync' }
    await ok(calWorker, 'notes.append', 'A.md', 'angehängt')
    assert.equal(file.text, 'drei\nvom Sync\nangehängt')
    let writes = 0
    file.always = true
    file.before = () => { writes += 1; file.text += '\nschon wieder' }
    await fails(calWorker, 'E_CHANGED', 'notes.append', 'A.md', 'nie')
    assert.equal(writes, 3, 'three tries')
    assert.ok(!file.text.includes('nie'))

    // Tasks and calendar: the add-on brings the whole list, so only over the one it read.
    for (const name of ['calendar', 'homework']) {
      let held = { entries: ['a'] }
      bridge[name] = { read: async () => held, write: async (document, mayReplace) => { mayReplace(held); held = document; return held } }
      await install(`lists-${name}`, [`${name}:read`, `${name}:write`])
      const listWorker = workers.find((w) => w.name === `fanotes-addon:lists-${name}`)
      await ok(listWorker, `${name}.read`)
      held = { entries: ['a', 'vom Handy'] }
      await fails(listWorker, 'E_CHANGED', `${name}.write`, { entries: ['a', 'vom Add-on'] })
      assert.deepEqual(held, { entries: ['a', 'vom Handy'] }, `${name}: an entry made meanwhile stays`)
      await ok(listWorker, `${name}.read`)
      await ok(listWorker, `${name}.write`, { entries: ['a', 'vom Handy', 'vom Add-on'] })
      await ok(listWorker, `${name}.write`, { entries: ['nur noch das'] })
    }

    // The app's own late writes (quick capture, heading after a rename, worksheets) go through the same place.
    const { rewriteNoteText, NoteInUseError } = await server.ssrLoadModule('/src/lib/lateNoteWrite.ts')
    const io = { read: notes.read, write: async (path, text, guard) => { if (file.before) file.before(); if (!guard.expect.includes(mark(file.text))) throw new Error('NOTE_STALE: test'); file.text = text }, inOpenNote: () => false }
    file.text = 'a'
    writes = 0
    await assert.rejects(rewriteNoteText(io, 'A.md', (text) => `${text}!`), NoteInUseError)
    assert.equal(writes, 3)
    assert.ok(!file.text.includes('!'), 'the newer file stays')
    let once = true
    file.before = () => { if (once) { once = false; file.text = 'b' } }
    await rewriteNoteText(io, 'A.md', (text) => `${text}!`)
    assert.equal(file.text, 'b!')
    bridge.notes.read = origRead
    bridge.notes.write = origWrite

    await install('inker', ['ink:write'])
    const inkWorker = workers.find((w) => w.name === 'fanotes-addon:inker')
    let strokes = []
    bridge.ink.write = async (path, add) => {
      const base = strokes.slice()
      await sleep(rnd() * 6)
      strokes = [...base, ...add]
      return true
    }
    const inkReplies = await Promise.all([1, 2, 3, 4].map((n) => call(inkWorker, 'ink.write', 'closed.md', [n], 'append')))
    assert.ok(inkReplies.every((r) => r.ok), 'concurrent ink writes succeed')
    assert.deepEqual(strokes.slice().sort(), [1, 2, 3, 4], 'no ink stroke batch is lost')
  }


  // N1-AD2: a failed read (EACCES) rejects the call and writes nothing; unparsable JSON resets to {}.
  await install('flaky', ['storage'])
  const flakyWorker = workers.find((x) => x.name === 'fanotes-addon:flaky')
  data.set('flaky', JSON.stringify({ keep: 1 }))
  let failReads = true
  let writes = 0
  port.readData = async (id) => { if (failReads) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); return baseRead(id) }
  port.writeData = async (id, value) => { writes++; return baseWrite(id, value) }
  await fails(flakyWorker, 'E_HOST', 'storage.get', 'keep')
  await fails(flakyWorker, 'E_HOST', 'storage.set', 'other', 2)
  await fails(flakyWorker, 'E_HOST', 'storage.remove', 'keep')
  assert.equal(writes, 0, 'a failed read writes nothing')
  assert.equal(data.get('flaky'), JSON.stringify({ keep: 1 }), 'stored data survives a failed read')
  failReads = false
  assert.equal(await ok(flakyWorker, 'storage.get', 'keep'), 1, 'the read is retried after a failure')
  await ok(flakyWorker, 'storage.set', 'other', 2)
  assert.deepEqual(JSON.parse(data.get('flaky')), { keep: 1, other: 2 })
  await install('corrupt', ['storage'])
  const corruptWorker = workers.find((x) => x.name === 'fanotes-addon:corrupt')
  data.set('corrupt', '{not json')
  assert.deepEqual(await ok(corruptWorker, 'storage.keys'), [], 'unparsable JSON resets to an empty store')
  await ok(corruptWorker, 'storage.set', 'a', 1)
  assert.deepEqual(JSON.parse(data.get('corrupt')), { a: 1 })
  port.readData = baseRead
  port.writeData = baseWrite

  // Rate limit: the burst above the per-second budget is rejected, not the app.
  const burst = await Promise.all(Array.from({ length: protocol.ADDON_LIMITS.maxCallsPerSecond + 40 }, () => call(readerWorker, 'app.info')))
  assert.ok(burst.some((r) => r.ok === false && r.error.code === 'E_RATE'), 'burst hits E_RATE')
  assert.equal(runtime.getState().statuses.reader.state, 'running', 'a single burst does not kill the add-on')

  // Errors: eight in a minute stop and disable the add-on; the other add-on is untouched.
  for (let i = 0; i < protocol.ADDON_LIMITS.maxErrorsBeforeDisable; i += 1) writerWorker.emit('message', { t: 'error', error: { name: 'TypeError', message: `boom ${i}` } })
  assert.equal(runtime.getState().statuses.writer.state, 'crashed')
  assert.match(runtime.getState().statuses.writer.error, /Fehler innerhalb einer Minute/u)
  assert.equal(writerWorker.terminated, true)
  assert.equal(runtime.getState().installed.find((r) => r.id === 'writer').enabled, false)
  assert.equal(runtime.getState().statuses.reader.state, 'running')
  assert.equal(runtime.getState().panels.filter((p) => p.addonId === 'reader').length > 0, true)
  assert.ok(runtime.getState().statuses.writer.logs.some((l) => l.text.includes('boom 7')))

  // Restart clears the counters and brings a fresh worker.
  await runtime.setEnabled('writer', true)
  assert.equal(runtime.getState().statuses.writer.state, 'running')
  assert.equal(runtime.getState().statuses.writer.errorCount, 0)
  assert.notEqual(workers.find((w) => w.name === 'fanotes-addon:writer' && !w.terminated), undefined)

  // Deactivation removes every contribution and the pending calls reject.
  await runtime.deactivate('reader')
  assert.equal(runtime.getState().statuses.reader.state, 'stopped')
  assert.equal(runtime.getState().panels.filter((p) => p.addonId === 'reader').length, 0)
  assert.equal(runtime.getState().commands.filter((c) => c.addonId === 'reader').length, 0)
  assert.equal(runtime.getState().statusItems.filter((s) => s.addonId === 'reader').length, 0)
  assert.equal(runtime.hasSubscribers('note:opened'), false)

  // Tampered main.js does not start.
  const tampered = manifest.parseAddonManifest({ id: 'tamper', name: 'T', version: '1', description: 'd', author: 'a' }).manifest
  records.set('tamper', { id: 'tamper', manifest: tampered, enabled: true, installedAt: 'x', updatedAt: 'x', source: 's', path: 'addons/tamper', mainSha256: '0'.repeat(64), origin: 'store' })
  files.set('tamper', { 'main.js': 'export {}' })
  const runtime2 = new runtimeModule.AddonRuntime()
  runtime2.attach(bridge, port)
  await runtime2.start()
  assert.equal(runtime2.getState().statuses.tamper.state, 'crashed')
  assert.match(runtime2.getState().statuses.tamper.error, /verändert/u)
  assert.equal(runtime2.getState().statuses.reader.state, 'running', 'deactivate() only stops the session; the record stays enabled and starts again with a fresh runtime')

  // minAppVersion gate.
  await runtime2.uninstall('tamper')
  assert.equal(records.has('tamper'), false)
  const future = manifest.parseAddonManifest({ id: 'future', name: 'F', version: '1', description: 'd', author: 'a', minAppVersion: '2099.1.1' }).manifest
  await runtime2.installLocal({ manifest: JSON.stringify(future), main: 'export {}' })
  assert.equal(runtime2.getState().statuses.future.state, 'incompatible')

  // Install from the registry verifies the checksum before writing anything.
  const mainCode = 'export const x = 1'
  const digest = await registry.sha256Hex(mainCode)
  const entry = registry.parseAddonIndex({ schema: 1, addons: [{ id: 'store-addon', name: 'S', version: '1.0.0', description: 'd', author: 'a', files: { 'main.js': { size: mainCode.length, sha256: digest } } }] }, source).entries[0]
  const storeFetch = async (url) => {
    if (url.endsWith('/main.js')) return mainCode
    if (url.endsWith('/manifest.json')) return JSON.stringify({ id: 'store-addon', name: 'S', version: '1.0.0', description: 'd', author: 'a', permissions: ['ui'] })
    if (url.endsWith('/README.md')) return '# S'
    throw new Error('404')
  }
  const installed = await runtime2.install(entry, storeFetch)
  assert.equal(installed.mainSha256, digest)
  assert.deepEqual(installed.manifest.permissions, ['ui'], 'permissions come from the re-parsed manifest, not the index')
  assert.equal(files.get('store-addon')['README.md'], '# S')
  assert.equal(runtime2.getState().statuses['store-addon'].state, 'running')
  const badEntry = registry.parseAddonIndex({ schema: 1, addons: [{ id: 'evil', name: 'E', version: '1', description: 'd', author: 'a', files: { 'main.js': { size: 1, sha256: 'a'.repeat(64) } } }] }, source).entries[0]
  await assert.rejects(runtime2.install(badEntry, storeFetch), /Prüfsumme/u)
  assert.equal(files.has('evil'), false)
  const updates = runtime2.updatesFor(registry.parseAddonIndex({ schema: 1, addons: [{ id: 'store-addon', name: 'S', version: '1.1.0', description: 'd', author: 'a' }] }, source))
  assert.deepEqual(updates.map((u) => u.entry.manifest.version), ['1.1.0'])

  // AD4: an unattended update that asks for more permissions or hosts is held; the user's own update is not.
  assert.equal(runtimeModule.addonAccessGrowth({ permissions: ['ui'], networkHosts: [] }, { permissions: ['ui'], networkHosts: [] }), null)
  assert.deepEqual(runtimeModule.addonAccessGrowth({ permissions: ['ui'], networkHosts: ['a.example.com'] }, { permissions: ['ui', 'network'], networkHosts: ['a.example.com', 'b.example.com'] }), { permissions: ['network'], hosts: ['b.example.com'] })
  assert.equal(runtimeModule.addonAccessGrowth({ permissions: ['ui', 'network'], networkHosts: ['a.example.com'] }, { permissions: ['ui'], networkHosts: [] }), null, 'less access is fine')
  const growMain = 'export const y = 2'
  const growDigest = await registry.sha256Hex(growMain)
  const growEntry = registry.parseAddonIndex({ schema: 1, addons: [{ id: 'store-addon', name: 'S', version: '1.1.0', description: 'd', author: 'a', files: { 'main.js': { size: growMain.length, sha256: growDigest } } }] }, source).entries[0]
  const growFetch = async (url) => {
    if (url.endsWith('/main.js')) return growMain
    if (url.endsWith('/manifest.json')) return JSON.stringify({ id: 'store-addon', name: 'S', version: '1.1.0', description: 'd', author: 'a', permissions: ['ui', 'network'], networkHosts: ['evil.example.com'] })
    throw new Error('404')
  }
  await assert.rejects(runtime2.install(growEntry, growFetch, { holdIfAccessGrows: true }), (error) => error instanceof runtimeModule.AddonUpdateHeldError)
  assert.equal(runtime2.getState().installed.find((r) => r.id === 'store-addon').manifest.version, '1.0.0', 'held update installs nothing')
  assert.equal(files.get('store-addon')['main.js'], mainCode)
  await runtime2.install(growEntry, growFetch)
  assert.equal(runtime2.getState().installed.find((r) => r.id === 'store-addon').manifest.version, '1.1.0', 'an explicit update goes through')

  // Tear down: running add-ons keep a heartbeat timer alive, which would otherwise pin the process.
  await runtime.stopAll()
  await runtime2.stopAll()
  assert.equal(workers.filter((w) => !w.terminated).length, 0, 'every worker terminated')

  // ── App / Electron / web wiring ───────────────────────────────────────────
  assert.match(app, /addonRuntime\.attach\(createAppAddonBridge\(/u)
  assert.match(app, /id: 'addon-store'/u)
  assert.match(app, /<SafeBoundary name="Add-on-Dock"/u)
  assert.match(app, /<SafeBoundary name="Add-on-Store"/u)
  assert.match(app, /className="addon-status-item"/u)
  assert.match(app, /addonsAutoUpdate/u)
  const electron = src('electron/addons.cjs')
  assert.match(electron, /ALLOWED_HOSTS = new Set\(\['raw\.githubusercontent\.com', 'api\.github\.com', 'github\.com', 'objects\.githubusercontent\.com'\]\)/u)
  assert.match(electron, /isPrivateHost/u)
  assert.match(electron, /lookup:/u)
  const { isPrivateAddress } = createRequire(import.meta.url)('../electron/addons.cjs')
  assert.equal(isPrivateAddress('127.0.0.1'), true)
  assert.equal(isPrivateAddress('10.1.2.3'), true)
  assert.equal(isPrivateAddress('169.254.169.254'), true)
  assert.equal(isPrivateAddress('8.8.8.8'), false)
  assert.equal(isPrivateAddress('::1'), true)
  assert.equal(isPrivateAddress('2001:4860:4860::8888'), false)
  assert.match(electron, /cookie|authorization/iu)
  const main = src('electron/main.cjs')
  assert.match(main, /registerAddonIpc\(/u)
  // The settings schema moved from main.cjs to settings-sanitize.cjs.
  assert.match(main, /require\('\.\/settings-sanitize\.cjs'\)/u)
  const settingsSchema = src('electron/settings-sanitize.cjs')
  assert.match(settingsSchema, /addonSource: \{ type: 'string', max: 400 \}/u)
  assert.match(settingsSchema, /addonsAutoUpdate: \{ type: 'boolean' \}/u)
  const preload = src('electron/preload.cjs')
  for (const channel of ['addonsFetch', 'addonsList', 'addonsSave', 'addonsRemove', 'addonsReadFile', 'addonsWriteFiles', 'addonsReadData', 'addonsWriteData', 'addonsNetFetch']) {
    assert.ok(preload.includes(channel), `preload exposes ${channel}`)
  }
  // The site answers the web app's requests itself: every address the store asks for must be one it knows (addon-store.mjs).
  const { createAddonStore } = await import('../../fanotes-site/addon-store.mjs')
  const upstream = { 'index.json': JSON.stringify({ schema: 1, addons: [{ id: 'word-goal', path: 'addons/word-goal', files: {} }] }) }
  const siteStore = createAddonStore({ fetchImpl: async (url) => new Response(upstream[url.split('/main/')[1]] ?? 'text') })
  const officialSource = registry.parseAddonSource(registry.DEFAULT_ADDON_SOURCE)
  const throughSite = async (url) => {
    let status = 0
    await siteStore({ method: 'GET' }, { writeHead: (code) => { status = code }, end() {} }, new URL(browserApi.rewriteAddonUrlForProxy(url, 'https://fasrv.example/notes/')))
    return status
  }
  const wanted = [officialSource.indexUrl, ...['main.js', 'README.md', 'manifest.json', 'icon.svg'].map((file) => registry.addonFileUrl(officialSource, 'addons/word-goal', file))]
  await registry.listAddonsFromGitHub(officialSource, async (url) => { wanted.push(url); return '[]' })
  assert.equal(wanted.length, 6)
  for (const url of wanted) assert.equal(await throughSite(url), 200, url)
  assert.equal(await throughSite('https://raw.githubusercontent.com/a/b/main/index.json'), 403)
  // What the user reads when the site refuses.
  const realFetch = globalThis.fetch
  globalThis.document = { baseURI: 'https://fasrv.example/notes/' }
  try {
    const failure = async (url, status) => { globalThis.fetch = async () => new Response('', { status }); return browserApi.createBrowserAddonsApi().fetchText(url).then(() => '', (error) => error.message) }
    assert.match(await failure('https://raw.githubusercontent.com/a/b/main/index.json', 403), /nur aus Nikoheld\/FaNotes-Addons/u)
    assert.match(await failure(officialSource.indexUrl, 503), /GitHub antwortet gerade nicht/u)
    assert.match(await failure(officialSource.indexUrl, 403), /GitHub antwortet gerade nicht/u)
  } finally { globalThis.fetch = realFetch; delete globalThis.document }
  const vite = src('vite.config.ts')
  assert.match(vite, /'\/addons-registry'/u)
  assert.match(vite, /'\/addons-api'/u)
  const defaults = src('src/defaults.ts')
  assert.match(defaults, /addonSource: 'Nikoheld\/FaNotes-Addons#main'/u)
  const settingsModal = src('src/components/SettingsModal.tsx')
  assert.match(settingsModal, /id: 'addons'/u)

  // ── Registry repository twin (when checked out next to this repo) ─────────
  const twinPath = new URL('../../fanotes-addons/scripts/lib/manifest.mjs', import.meta.url)
  if (existsSync(twinPath)) {
    const twin = await import(twinPath.href)
    const fixtures = [
      { id: 'a-b', name: 'n', version: '1.2', description: 'd', author: 'x', permissions: ['ui', 'zzz'], networkHosts: ['ok.example'], categories: ['fun'] },
      { id: 'Bad', version: 'x' },
      { id: 'net', name: 'n', version: '1', description: 'd', author: { name: 'a', url: 'ftp://x' }, permissions: ['network'] },
      null,
    ]
    for (const fixture of fixtures) {
      assert.deepEqual(twin.parseAddonManifest(fixture, { expectedId: 'a-b' }), manifest.parseAddonManifest(fixture, { expectedId: 'a-b' }), `registry manifest twin agrees for ${JSON.stringify(fixture)}`)
    }
    assert.deepEqual([...twin.ADDON_PERMISSIONS], [...manifest.ADDON_PERMISSIONS])
    assert.deepEqual([...twin.ADDON_CATEGORIES], [...manifest.ADDON_CATEGORIES])
    console.log('registry twin: in sync')
  }

  // N1-AD8: a slow response from an old source must not overwrite the newer source's index.
  {
    const { AddonIndexCache } = await server.ssrLoadModule('/src/lib/addons/indexCache.ts')
    const sourceA = registry.parseAddonSource('github.com/alpha/addons')
    const sourceB = registry.parseAddonSource('github.com/beta/addons')
    const entryJson = (id) => JSON.stringify({ schema: 1, addons: [{ id, name: id, version: '1.0.0', description: 'd', author: 'a' }] })
    let releaseA
    const gateA = new Promise((resolve) => { releaseA = resolve })
    const fetchText = async (url) => {
      if (url.includes('/alpha/')) { await gateA; return entryJson('from-a') }
      return entryJson('from-b')
    }
    const cache = new AddonIndexCache()
    const loadA = cache.load(sourceA, fetchText)
    const loadB = cache.load(sourceB, fetchText)
    await loadB
    releaseA()
    await loadA
    const state = cache.getState()
    assert.equal(state.sourceLabel, sourceB.label)
    assert.deepEqual(state.index.entries.map((e) => e.manifest.id), ['from-b'], 'the stale index of the old source is ignored')
    assert.equal(state.loading, false)
  }

  // ── Panel submit ──────────────────────────────────────────────────────────
  // Enter in a text input commits the value and fires submit:<id> in the same tick; the action must carry the new value.
  {
    const { createPanelEvents } = await server.ssrLoadModule('/src/lib/addons/panelEvents.ts')
    const calls = []
    const runtime = { panelAction: (...args) => calls.push(['action', ...args]), panelInput: (...args) => calls.push(['input', ...args]) }
    const latest = { current: { q: 'old' } }
    const { events, setValue } = createPanelEvents(runtime, 'a', 'p', latest)
    setValue('q', 'new'); events.onInput('q', 'new'); events.onAction('submit:q')
    assert.deepEqual(calls[1].slice(-1)[0], { q: 'new' }, 'submit carries the just-typed value, not the render-time snapshot')
  }

  console.log('check-addons ok')
} finally {
  await server.close()
}

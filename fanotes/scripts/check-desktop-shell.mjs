// QA round 2026-12-02 (qa-desktop-shell): window, accelerators, updater and packaging regressions.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, chmodSync, existsSync, readdirSync, rmSync, linkSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const appRoot = fileURLToPath(new URL('..', import.meta.url))
const read = (relative) => readFileSync(join(appRoot, relative), 'utf8')

// D-2: the hidden default menu must not keep reload / force-reload / dev-tools accelerators in a packaged app.
{
  const { disableUnsafeAccelerators } = require('../electron/shell-accelerators.cjs')
  const make = () => [
    { role: 'fileMenu', submenu: { items: [{ role: 'quit', enabled: true }] } },
    { role: 'viewMenu', submenu: { items: [
      { role: 'reload', enabled: true }, { role: 'forceReload', enabled: true }, { role: 'toggleDevTools', enabled: true },
      { role: 'resetZoom', enabled: true }, { role: 'zoomIn', enabled: true }, { role: 'zoomOut', enabled: true }, { role: 'togglefullscreen', enabled: true },
    ] } },
  ]
  const packaged = make()
  assert.equal(disableUnsafeAccelerators(packaged, { packaged: true }), 6)
  const view = packaged[1].submenu.items
  for (const item of view) assert.equal(item.enabled, item.role === 'togglefullscreen', item.role)
  assert.equal(packaged[0].submenu.items[0].enabled, true, 'quit stays')
  const dev = make()
  assert.equal(disableUnsafeAccelerators(dev, { packaged: false }), 3, 'dev keeps reload and dev tools')
  assert.match(read('electron/main.cjs'), /disableUnsafeAccelerators\(defaultMenu\.items/)
}

// D-3: AltGr (Ctrl+Alt on Windows) is never a shortcut modifier, so `\` and `|` can be typed.
{
  const { isPrimaryModifier } = await import('../src/lib/shortcutModifiers.ts')
  const altGr = { ctrlKey: true, metaKey: false, altKey: true, getModifierState: (key) => key === 'AltGraph' }
  assert.equal(isPrimaryModifier(altGr), false)
  assert.equal(isPrimaryModifier({ ctrlKey: true, metaKey: false, altKey: false, getModifierState: () => false }), true)
  assert.equal(isPrimaryModifier({ ctrlKey: false, metaKey: true, altKey: false }), true)
  assert.equal(isPrimaryModifier({ ctrlKey: false, metaKey: false, altKey: true }), false)
  const app = read('src/App.tsx')
  assert.match(app, /const mod = isPrimaryModifier\(event\)/)
  assert.match(app, /mod && !event\.altKey && \(event\.key === '\\\\' \|\| event\.code === 'Backslash'/, 'split shortcut ignores Alt combos')
}

// D-13: when Node's fetch fails at the network level the updater retries through Electron's net stack.
{
  const { createProxyAwareFetch } = require('../electron/updater.cjs')
  const failing = async () => { throw new TypeError('fetch failed') }
  const asset = 'https://objects.githubusercontent.com/x'
  const netOk = (finalUrl) => ({ fetch: async (url, options) => ({ status: 200, url: finalUrl ?? url, redirectOption: options.redirect, body: { cancel: async () => {} } }) })
  const feed = 'https://fanotes.fasrv.ch/api/v1/updates/releases'
  const viaNet = await createProxyAwareFetch({ primary: failing, getNet: () => netOk() })(feed, { redirect: 'manual' })
  assert.equal(viaNet.status, 200)
  assert.equal(viaNet.redirectOption, 'follow', 'net.fetch rejects manual redirects')
  const primaryOk = createProxyAwareFetch({ primary: async () => ({ status: 204 }), getNet: () => { throw new Error('net must not be used') } })
  assert.equal((await primaryOk(asset, {})).status, 204, 'a working Node fetch is untouched')
  await assert.rejects(createProxyAwareFetch({ primary: failing, getNet: () => netOk('https://evil.example/x') })(feed, {}), /fetch failed/, 'redirect to a foreign host is refused')
  await assert.rejects(createProxyAwareFetch({ primary: failing, getNet: () => netOk() })('https://evil.example/a', {}), /fetch failed/, 'only update hosts')
  await assert.rejects(createProxyAwareFetch({ primary: failing, getNet: () => null })(feed, {}), /fetch failed/, 'no Electron net: original error')
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(createProxyAwareFetch({ primary: failing, getNet: () => netOk() })(feed, { signal: controller.signal }), /fetch failed/, 'an aborted check is not retried')
}

// D-15 / D-16 / D-17: the Linux install helper keeps the app launchable on every failure path.
if (process.platform !== 'win32') {
  const { INSTALL_HELPER } = require('../electron/updater.cjs')
  const root = mkdtempSync(join(tmpdir(), 'fanotes-helper-'))
  try {
    const helper = join(root, 'install.sh')
    writeFileSync(helper, INSTALL_HELPER, { mode: 0o700 })
    const good = `#!/bin/sh\nif [ "$1" = --fanotes-self-test ]; then printf '{"ok":true,"version":"2.0.0"}' >"$FANOTES_SELF_TEST_FILE"; exit 0; fi\nsleep 1\n`
    const sha = (text) => createHash('sha256').update(text).digest('hex')
    const waitFor = (file, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (existsSync(file)) return true; spawnSync('sleep', ['0.1']) } return existsSync(file) }
    const marker = (dir, name) => `#!/bin/sh\necho "$@" >"${join(dir, name)}"\n`
    const run = (dir, target, staged, extraEnv = {}) => spawnSync('/bin/sh', [helper, '99999999', target, staged, sha(readFileSync(staged, 'utf8')), '1.0.0', '2.0.0', join(dir, 'log.txt'), join(dir, 'install-result.json'), 'relaunch', '--keep-me'], { env: { ...process.env, ...extraEnv }, encoding: 'utf8' })
    const result = (dir) => JSON.parse(readFileSync(join(dir, 'install-result.json'), 'utf8'))

    // D-15: copy failure (read-only install directory): result written, no orphan, old version relaunched.
    if (process.getuid?.() !== 0) {
      const dir = join(root, 'ro'); const bin = join(dir, 'bin'); mkdirSync(bin, { recursive: true })
      writeFileSync(join(bin, 'FaNotes.AppImage'), marker(dir, 'old-started.txt'), { mode: 0o755 })
      writeFileSync(join(dir, 'staged.AppImage'), good, { mode: 0o755 })
      chmodSync(bin, 0o555)
      const done = run(dir, join(bin, 'FaNotes.AppImage'), join(dir, 'staged.AppImage'))
      chmodSync(bin, 0o755)
      assert.equal(done.status, 20, done.stderr)
      assert.equal(result(dir).ok, false)
      assert.equal(result(dir).reason, 'copy-failed')
      assert.deepEqual(readdirSync(bin), ['FaNotes.AppImage'], 'no orphaned temporary file')
      assert.ok(waitFor(join(dir, 'old-started.txt')), 'the old version is started again')
      assert.match(readFileSync(join(dir, 'old-started.txt'), 'utf8'), /--keep-me/)
    }

    // D-16: success leaves exactly the new file (backup is a hard link, replaced atomically, removed after sync).
    {
      const dir = join(root, 'ok'); mkdirSync(dir)
      const target = join(dir, 'FaNotes.AppImage')
      writeFileSync(target, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      writeFileSync(join(dir, 'staged.AppImage'), good, { mode: 0o755 })
      const done = spawnSync('/bin/sh', [helper, '99999999', target, join(dir, 'staged.AppImage'), sha(good), '1.0.0', '2.0.0', join(dir, 'log.txt'), join(dir, 'install-result.json'), 'quiet'], { encoding: 'utf8' })
      assert.equal(done.status, 0, done.stderr)
      assert.equal(readFileSync(target, 'utf8'), good)
      assert.equal(result(dir).ok, true)
      assert.deepEqual(readdirSync(dir).filter((name) => name.includes('fanotes-')), [], 'no backup or temporary file is left')
    }

    // D-16: a failing new version restores the old file by one rename (the old content is back, no gap).
    {
      const dir = join(root, 'rollback'); mkdirSync(dir)
      const target = join(dir, 'FaNotes.AppImage')
      const old = marker(dir, 'old-started.txt')
      writeFileSync(target, old, { mode: 0o755 })
      const broken = '#!/bin/sh\nexit 1\n'
      writeFileSync(join(dir, 'staged.AppImage'), broken, { mode: 0o755 })
      const done = run(dir, target, join(dir, 'staged.AppImage'))
      assert.equal(done.status, 18, done.stderr)
      assert.equal(readFileSync(target, 'utf8'), old)
      assert.equal(result(dir).reason, 'self-test-failed')
      assert.deepEqual(readdirSync(dir).filter((name) => name.includes('fanotes-')), [])
    }

    // D-17: first migration of a tar.gz / distro install fails (no FUSE): the original install starts again
    // and the managed launcher entry is removed.
    {
      const dir = join(root, 'migrate'); mkdirSync(dir)
      const target = join(dir, 'user', 'FaNotes.AppImage')
      const original = join(dir, 'fanotes-original')
      writeFileSync(original, marker(dir, 'original-started.txt'), { mode: 0o755 })
      const desktop = join(dir, 'fanotes.desktop')
      writeFileSync(desktop, '[Desktop Entry]\nX-FaNotes-Managed=true\n')
      const foreign = join(dir, 'foreign.desktop')
      writeFileSync(foreign, '[Desktop Entry]\nName=mine\n')
      writeFileSync(join(dir, 'staged.AppImage'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
      const done = run(dir, target, join(dir, 'staged.AppImage'), { FANOTES_FALLBACK_EXEC: original, FANOTES_MANAGED_DESKTOP: desktop })
      assert.equal(done.status, 18, done.stderr)
      assert.equal(existsSync(target), false)
      assert.equal(existsSync(desktop), false, 'the launcher entry of the failed migration is removed')
      assert.ok(waitFor(join(dir, 'original-started.txt')), 'the original install is started again')
      const done2 = run(dir, target, join(dir, 'staged.AppImage'), { FANOTES_FALLBACK_EXEC: original, FANOTES_MANAGED_DESKTOP: foreign })
      assert.equal(done2.status, 18)
      assert.equal(existsSync(foreign), true, 'a launcher entry the user wrote is never deleted')
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

console.log('desktop shell: accelerators passed')

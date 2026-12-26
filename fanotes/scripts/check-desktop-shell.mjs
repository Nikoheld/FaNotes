// QA round 2026-12-02 (qa-desktop-shell): window, accelerators, updater and packaging regressions.
import './lib/test-run.cjs'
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

// D-9 / D-10: AppRun preamble never blocks a start; it explains a restricted user namespace and offers opt-ins.
if (process.platform !== 'win32') {
  const { linuxAppRunPreamble, linuxNodeStart, linuxOzoneAppRunExecLine, linuxPackageLauncher } = require('../electron/startup-preflight.cjs')
  const root = mkdtempSync(join(tmpdir(), 'fanotes-apprun-'))
  try {
    const bin = join(root, 'fanotes')
    writeFileSync(bin, '#!/bin/sh\nprintf "%s\\n" "$*" "${ELECTRON_OZONE_PLATFORM_HINT:-}"\n', { mode: 0o755 })
    const launcher = join(root, 'AppRun')
    writeFileSync(launcher, `#!/usr/bin/env bash\nset -euo pipefail\n${linuxAppRunPreamble(`"${bin}"`)}\n${linuxOzoneAppRunExecLine(`"${bin}"`)}\n`, { mode: 0o755 })
    const proc = join(root, 'proc'); mkdirSync(join(proc, 'sys/kernel'), { recursive: true })
    const launch = (env, ...args) => spawnSync('bash', [launcher, ...args], { env: { PATH: process.env.PATH, FANOTES_PROC_ROOT: proc, ...env }, encoding: 'utf8' })
    // Unrestricted system: unchanged X11 start.
    let done = launch({}, 'a.md')
    assert.equal(done.status, 0, done.stderr)
    assert.match(done.stdout, /^--ozone-platform=x11 --ozone-platform-hint=x11 a\.md\nx11\n/)
    assert.equal(done.stderr, '')
    // Restricted (Ubuntu 24.04): the app still starts, with a clear message and no --no-sandbox.
    writeFileSync(join(proc, 'sys/kernel/apparmor_restrict_unprivileged_userns'), '1\n')
    done = launch({}, 'a.md')
    assert.equal(done.status, 0)
    assert.match(done.stderr, /apparmor_restrict_unprivileged_userns=0/)
    assert.doesNotMatch(done.stdout, /no-sandbox/)
    // Explicit opt-in only.
    done = launch({ FANOTES_ALLOW_NO_SANDBOX: '1' }, 'a.md')
    assert.match(done.stdout, /--no-sandbox a\.md/)
    done = launch({ FANOTES_ALLOW_NO_SANDBOX: '1' })
    assert.equal(done.status, 0, 'no arguments under set -u')
    // Wayland is opt-in and needs a Wayland session.
    done = launch({ FANOTES_OZONE_PLATFORM: 'wayland', WAYLAND_DISPLAY: 'wayland-0' })
    assert.match(done.stdout, /^--ozone-platform=wayland --ozone-platform-hint=wayland\nwayland\n/)
    done = launch({ FANOTES_OZONE_PLATFORM: 'wayland' })
    assert.match(done.stdout, /^--ozone-platform=x11/, 'no WAYLAND_DISPLAY: stays on X11')
    // FN-35 / FN-37: a start as plain Node gets no Chromium switch ("bad option"), and `--mcp` is such a start.
    const node = join(root, 'node-start', 'fanotes')
    mkdirSync(join(root, 'node-start', 'resources'), { recursive: true })
    writeFileSync(node, '#!/bin/sh\nprintf "%s|" "node=${ELECTRON_RUN_AS_NODE:-}" "$@"\n', { mode: 0o755 })
    const asar = join(root, 'node-start', 'resources', 'app.asar')
    writeFileSync(asar, '')
    writeFileSync(join(root, 'AppRun2'), `#!/usr/bin/env bash\nset -euo pipefail\n${linuxNodeStart(`"${node}"`)}\n${linuxAppRunPreamble(`"${node}"`)}\n${linuxOzoneAppRunExecLine(`"${node}"`)}\n`)
    writeFileSync(join(root, 'package-launcher'), linuxPackageLauncher(`"${node}"`))
    for (const file of ['AppRun2', 'package-launcher']) {
      const start = (env, ...args) => spawnSync('bash', [join(root, file), ...args], { env: { PATH: process.env.PATH, FANOTES_PROC_ROOT: proc, HOME: root, ...env }, encoding: 'utf8' })
      done = start({ ELECTRON_RUN_AS_NODE: '1', FANOTES_ALLOW_NO_SANDBOX: '1', WAYLAND_DISPLAY: 'wayland-0' }, '/copy/my entry.cjs', '--user-data', 'x')
      assert.equal(done.stdout, 'node=1|/copy/my entry.cjs|--user-data|x|', `${file}: the arguments pass unchanged`)
      assert.equal(done.stderr, '', `${file}: nothing about a sandbox that plain Node does not have`)
      done = start({}, '--mcp', '--user-data', 'x')
      assert.equal(done.stdout, `node=1|${asar}/electron/fanotes-mcp.cjs|--mcp|--user-data|x|`, `${file}: --mcp is one plain Node process`)
      done = start({}, 'a.md')
      assert.match(done.stdout, /^node=\|--ozone-platform=x11\|--ozone-platform-hint=x11\|a\.md\|/u, `${file}: a normal start is unchanged`)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
  assert.match(read('scripts/harden-appimage.cjs'), /linuxNodeStart\([\s\S]*linuxAppRunPreamble\(/, 'the AppImage launcher asks for a Node start first')
}

// D-55: the Qwen helper finds python on PATH without spawning the `command` shell builtin.
if (process.platform !== 'win32') {
  const { findOnPath } = require('../electron/qwen-vision.cjs')
  const dir = mkdtempSync(join(tmpdir(), 'fanotes-path-'))
  try {
    writeFileSync(join(dir, 'python3'), '#!/bin/sh\n', { mode: 0o755 })
    writeFileSync(join(dir, 'notexec'), 'x', { mode: 0o644 })
    assert.equal(findOnPath('python3', `/nonexistent:${dir}`), join(dir, 'python3'))
    assert.equal(findOnPath('notexec', dir), null)
    assert.equal(findOnPath('python3', '/nonexistent'), null)
    assert.equal(findOnPath('../python3', dir), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// D-54b: a timed-out engine takes its whole process group with it (soffice -> soffice.bin).
if (process.platform !== 'win32') {
  const { runProcess } = require('../electron/office-engines.cjs')
  const dir = mkdtempSync(join(tmpdir(), 'fanotes-pg-'))
  try {
    const pidFile = join(dir, 'grandchild.pid')
    const result = await runProcess({ command: '/bin/sh', args: ['-c', `sleep 30 & echo $! > "${pidFile}"; wait`], timeoutMs: 600 })
    assert.equal(result.timedOut, true)
    const grandchild = Number(readFileSync(pidFile, 'utf8').trim())
    await new Promise((resolve) => setTimeout(resolve, 200))
    let alive = true
    try { process.kill(grandchild, 0) } catch { alive = false }
    assert.equal(alive, false, 'the grandchild process is gone')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

// D-54d: imported text files in UTF-8 (with BOM), UTF-16 and Windows-1252.
{
  const { decodeImportedText } = require('../electron/text-decode.cjs')
  assert.equal(decodeImportedText(Buffer.from('\uFEFFGrüße ß', 'utf8')), 'Grüße ß')
  assert.equal(decodeImportedText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Grüße', 'utf16le')])), 'Grüße')
  assert.equal(decodeImportedText(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('Grüße', 'utf16le').swap16()])), 'Grüße')
  assert.equal(decodeImportedText(Buffer.from([0x47, 0x72, 0xfc, 0xdf, 0x65])), 'Grüße', 'Windows-1252 fallback')
  assert.equal(decodeImportedText(Buffer.from('plain', 'utf8')), 'plain')
}

// D-8: NODE_OPTIONS and --inspect fuses are off in packaged builds. RunAsNode stays on because the MCP server and the
// OS-search entry points run as `ELECTRON_RUN_AS_NODE=1 <app> <script>`.
{
  const { build } = JSON.parse(read('package.json'))
  assert.equal(build.electronFuses?.enableNodeOptionsEnvironmentVariable, false)
  assert.equal(build.electronFuses?.enableNodeCliInspectArguments, false)
  assert.notEqual(build.electronFuses?.runAsNode, false, 'MCP and OS search need ELECTRON_RUN_AS_NODE')
  assert.match(read('electron/os-search-linux.cjs'), /ELECTRON_RUN_AS_NODE=1/)
}

// D-12: the minimum window size follows a small work area.
{
  const shell = require('../electron/shell-state.cjs')
  assert.deepEqual(shell.minimumWindowSize({ width: 1093, height: 582 }), { width: 940, height: 582 })
  assert.deepEqual(shell.minimumWindowSize({ width: 800, height: 400 }), { width: 800, height: 440 })
  assert.deepEqual(shell.minimumWindowSize({ width: 300, height: 200 }), { width: 640, height: 440 })
  assert.deepEqual(shell.minimumWindowSize({ width: 1920, height: 1040 }), { width: 940, height: 640 })
  assert.deepEqual(shell.minimumWindowSize(null), { width: 940, height: 640 })
  // A tiling session (Hyprland) gets a tile of half or a quarter of the screen: smaller minimum, whatever the work area.
  assert.deepEqual(shell.minimumWindowSize({ width: 1920, height: 1040 }, { tiling: true }), { width: 560, height: 420 })
  assert.deepEqual(shell.minimumWindowSize(null, { tiling: true }), { width: 560, height: 420 })
  assert.match(shell.TILING_PAGE_CSS, /min-width: 0/)
  const restored = shell.restoreWindowState({ width: 1480, height: 940 }, [{ x: 0, y: 0, width: 1093, height: 582 }])
  assert.equal(restored.height, 582, 'a restored window is clamped to a small work area')
  assert.match(read('electron/main.cjs'), /minWidth: minimumSize\.width/)
}

// D-49: an offline device is told so instead of blaming the school network.
{
  const { diagnoseUpdateFailure } = require('../electron/updater.cjs')
  const dnsError = Object.assign(new Error('getaddrinfo ENOTFOUND api.github.com'), { code: 'ENOTFOUND' })
  const offline = diagnoseUpdateFailure({ phase: 'check', url: 'https://api.github.com/x', error: dnsError, offline: true })
  assert.equal(offline.kind, 'offline')
  assert.doesNotMatch(offline.message, /Schul/)
  const online = diagnoseUpdateFailure({ phase: 'check', url: 'https://api.github.com/x', error: dnsError, offline: false })
  assert.equal(online.kind, 'dns')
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

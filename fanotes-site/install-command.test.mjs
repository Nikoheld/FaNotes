// The one-command install (public/install.sh, public/install.ps1) and the release info the page shows next to it.
// .github/workflows/install-command.yml installs the real packages on Ubuntu and Windows. Here install.sh runs with a
// small fake package and with fake curl, sudo and ldconfig, so every path is covered without a download.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { describeGithubRelease, pickGithubPackage } from './github-release.mjs'

const publicDir = join(dirname(fileURLToPath(import.meta.url)), 'public')
const read = (name) => readFileSync(join(publicDir, name), 'utf8')
const script = read('install.sh')
const skip = process.platform !== 'linux' || process.arch !== 'x64' ? 'Linux x64 only' : process.getuid() === 0 ? 'runs as root' : existsSync('/usr/bin/fanotes') ? 'FaNotes package installed' : false

// "AI" at byte 8 like a real AppImage; a file without an interpreter line is run by the calling shell.
const fakePackage = (version) => `: ;: ;:;AI=1
[ "$1" = --appimage-extract ] || exit 1
mkdir -p "squashfs-root/$(dirname "$2")"
echo "X-AppImage-Version=${version}" > "squashfs-root/$2"
`
const CURL = `#!/bin/sh
out=; head=0; url=
while [ $# -gt 0 ]; do
  case "$1" in -o) out="$2"; shift ;; -w|--retry|--connect-timeout) shift ;; -I) head=1 ;; -*) ;; *) url="$1" ;; esac
  shift
done
[ "$head" = 1 ] && { printf '%s' "$FAKE_ADDRESS"; exit 0; }
case "$url" in
  */download/appimage) echo load >> "$FAKE/downloads"; cat "$FAKE/package" > "$out" ;;
  */SHA256SUMS) cat "$FAKE/sums" > "$out" ;;
  *) exit 22 ;;
esac
`

const machine = () => {
  const dir = mkdtempSync(join(tmpdir(), 'fanotes-install-'))
  const home = join(dir, 'home with $pace')
  const bin = join(dir, 'bin')
  for (const path of [home, bin]) mkdirSync(path)
  const shim = (name, text) => writeFileSync(join(bin, name), text, { mode: 0o755 })
  shim('curl', CURL)
  shim('sudo', '#!/bin/sh\necho "$*" >> "$FAKE/sudo"\n')
  shim('ldconfig', '#!/bin/sh\necho "	libfuse.so.2 (libc6,x86-64) => /lib/libfuse.so.2"\n')
  for (const name of ['update-desktop-database', 'gtk-update-icon-cache']) shim(name, '#!/bin/sh\n')
  const run = ({ version = '2026.11.6', content = version, sums, address, args = [], shell = 'bash', input = script, env = {} } = {}) => {
    const body = fakePackage(content)
    writeFileSync(join(dir, 'package'), body)
    writeFileSync(join(dir, 'sums'), sums ?? `${createHash('sha256').update(body).digest('hex')}  FaNotes-${version}-x86_64.AppImage\n`)
    const result = spawnSync(shell, ['-s', '--', ...args], {
      input,
      encoding: 'utf8',
      env: {
        PATH: `${bin}:${process.env.PATH}`, HOME: home, LANG: 'en_US.UTF-8', FAKE: dir,
        FAKE_ADDRESS: address ?? `https://github.com/Nikoheld/FaNotes/releases/download/v${version}/FaNotes-${version}-x86_64.AppImage`, ...env,
      },
    })
    return { status: result.status, text: result.stdout + result.stderr }
  }
  const target = join(home, '.local/opt/FaNotes/FaNotes.AppImage')
  return {
    home, run, target,
    command: join(home, '.local/bin/fanotes'),
    desktop: join(home, '.local/share/applications/fanotes.desktop'),
    installed: () => (existsSync(target) ? /Version=([\w.-]+)/u.exec(readFileSync(target, 'utf8'))[1] : null),
    downloads: () => (existsSync(join(dir, 'downloads')) ? readFileSync(join(dir, 'downloads'), 'utf8').split('\n').length - 1 : 0),
    done: () => rmSync(dir, { recursive: true, force: true }),
  }
}
const on = (name, body) => test(name, { skip }, () => { const m = machine(); try { body(m) } finally { m.done() } })

on('a fresh install: package, command, menu entry, nothing left over; again: no second download', (m) => {
  for (const shell of ['bash', 'sh']) {
    const result = m.run({ shell })
    assert.equal(result.status, 0, result.text)
    assert.match(result.text, /FaNotes 2026\.11\.6 is installed/u)
  }
  assert.equal(m.downloads(), 1)
  assert.equal(m.installed(), '2026.11.6')
  assert.ok(lstatSync(m.target).mode & 0o100)
  assert.equal(readlinkSync(m.command), m.target)
  const desktop = readFileSync(m.desktop, 'utf8')
  // Like desktopEscape in fanotes/electron/updater.cjs, and marked so that the updater keeps the entry up to date.
  assert.ok(desktop.includes(`Exec="${m.target.replace('$', '\\$')}" %U\n`), desktop)
  assert.match(desktop, /^X-FaNotes-Managed=true$/mu)
  assert.deepEqual(readdirSync(dirname(m.target)), ['FaNotes.AppImage'])
})

on('a newer release replaces an older one, an older one never a beta', (m) => {
  m.run({ version: '2026.11.5' })
  assert.equal(m.run({ version: '2026.11.6' }).status, 0)
  assert.equal(m.installed(), '2026.11.6')
  writeFileSync(m.target, fakePackage('2026.12.1-beta.11'))
  const kept = m.run({ version: '2026.11.6' })
  assert.equal(kept.status, 0, kept.text)
  assert.equal(m.installed(), '2026.12.1-beta.11')
  assert.equal(m.run({ version: '2026.12.1' }).status, 0)
  assert.equal(m.installed(), '2026.12.1', 'the stable release comes after its betas')
})

on('a wrong checksum, a missing one or another address installs nothing', (m) => {
  for (const options of [
    { sums: `${'0'.repeat(64)}  FaNotes-2026.11.6-x86_64.AppImage\n` },
    { sums: '' },
    { address: '' },
    { address: 'https://example.org/v2026.11.6/FaNotes-2026.11.6-x86_64.AppImage' },
    { content: '2026.11.5' },
    { args: ['--nonsense'] },
  ]) {
    const result = m.run(options)
    assert.equal(result.status, 1, JSON.stringify(options))
    assert.equal(m.installed(), null)
    assert.ok(!existsSync(m.command) && !existsSync(m.desktop))
  }
  assert.deepEqual(readdirSync(dirname(m.target)), [])
})

on('a script that arrives only in part does nothing', (m) => {
  for (const share of [0.3, 0.7, 0.99]) m.run({ input: script.slice(0, Math.floor(script.length * share)) })
  assert.ok(!existsSync(join(m.home, '.local')))
})

on('an AppImage put at ~/.local/bin/fanotes by hand is updated in its place; other files there stay', (m) => {
  mkdirSync(dirname(m.command), { recursive: true })
  writeFileSync(m.command, fakePackage('2026.11.5'), { mode: 0o755 })
  assert.equal(m.run().status, 0)
  assert.match(readFileSync(m.command, 'utf8'), /Version=2026\.11\.6/u)
  assert.equal(m.installed(), null)
  writeFileSync(m.command, '#!/bin/sh\necho mine\n')
  mkdirSync(dirname(m.desktop), { recursive: true })
  writeFileSync(m.desktop, '[Desktop Entry]\nName=Mine\n')
  assert.equal(m.run().status, 0)
  assert.match(readFileSync(m.command, 'utf8'), /mine/u)
  assert.match(readFileSync(m.desktop, 'utf8'), /Mine/u)
})

on('--uninstall removes the app and leaves notes and settings', (m) => {
  m.run()
  const notes = join(m.home, '.config/FaNotes/settings.json')
  mkdirSync(dirname(notes), { recursive: true })
  writeFileSync(notes, '{}')
  const result = m.run({ args: ['--uninstall'] })
  assert.equal(result.status, 0, result.text)
  for (const path of [m.target, m.command, m.desktop]) assert.ok(!existsSync(path), path)
  assert.ok(existsSync(notes))
})

test('both scripts and the page agree on addresses and file names', () => {
  const page = read('index.html')
  const windows = read('install.ps1')
  assert.ok(page.includes('>curl -fsSL https://fanotes.fasrv.ch/install.sh | bash</code>'))
  assert.ok(page.includes('>powershell -c "irm https://fanotes.fasrv.ch/install.ps1 | iex"</code>'))
  const release = { tag_name: 'v2026.11.6', assets: ['FaNotes-2026.11.6-x86_64.AppImage', 'FaNotes-Setup-2026.11.6-x64.exe'].map((name) => ({ name })) }
  for (const [text, kind, pattern] of [[script, 'appimage', 'FaNotes-$version-x86_64.AppImage'], [windows, 'windows-installer', 'FaNotes-Setup-$version-x64.exe']]) {
    assert.ok(text.includes('https://github.com/Nikoheld/FaNotes/releases/download'))
    assert.equal(pickGithubPackage([release], 'stable', kind).fileName, pattern.replace('$version', '2026.11.6'))
    assert.ok(text.includes(pattern), kind)
  }
  // Windows PowerShell 5.1 may read the file in the system code page.
  // eslint-disable-next-line no-control-regex
  assert.match(windows, /^[\x00-\x7f]*$/u)
})

test('the page shows the release its buttons lead to', () => {
  const asset = (name, size = 5) => ({ name, size, digest: `sha256:${'a'.repeat(64)}` })
  const release = (version, extra = {}) => ({
    tag_name: `v${version}`, published_at: '2026-11-29T17:00:44Z', body: '\n- Eins\n- Zwei\r\ntext\n',
    assets: [asset(`FaNotes-${version}-x86_64.AppImage`, 7), asset(`FaNotes-${version}-x86_64.tar.gz`), asset(`FaNotes-Setup-${version}-x64.exe`), asset(`FaNotes-Portable-${version}-x64.exe`), asset('SHA256SUMS')], ...extra,
  })
  const list = [release('2026.12.1-beta.11'), release('2026.11.5'), release('2026.11.6')]
  const shown = describeGithubRelease(list)
  assert.equal(shown.version, '2026.11.6')
  assert.deepEqual(shown.packages.appimage, { fileName: 'FaNotes-2026.11.6-x86_64.AppImage', sizeBytes: 7, sha256: 'a'.repeat(64) })
  assert.deepEqual(shown.changes, ['Eins', 'Zwei'])
  assert.equal(shown.releasedAt, '2026-11-29T17:00:44.000Z')
  assert.equal(pickGithubPackage(list, 'stable', 'checksums').url, 'https://github.com/Nikoheld/FaNotes/releases/download/v2026.11.6/SHA256SUMS')
  assert.equal(describeGithubRelease([]), null)
  assert.equal(describeGithubRelease([release('2026.11.6', { assets: [asset('FaNotes-2026.11.6-x86_64.AppImage')] })]), null)
})

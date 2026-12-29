// Windows-only bugs, checked on any OS: busy-file retry, names NTFS cannot hold, NTFS case rules, byte order marks.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isWindowsAlias, originalName, windowsName, WindowsNames } from '../electron/windowsNames.mjs'
import { createServer } from 'vite'
import { removeFolder, tempFolder } from './lib/temp-folder.cjs'

const require = createRequire(import.meta.url)
const appRoot = fileURLToPath(new URL('..', import.meta.url))
const { renameWithRetry, openWithRetry, retryWhileBusy } = require('../electron/fs-retry.cjs')
const { isWindowsUnsafeSegment, isWindowsUnsafePath, safeEntryName, samePhysicalPath } = require('../electron/entry-names.cjs')
const { hasBom, stripBom } = require('../electron/line-endings.cjs')
const { createSyncHost } = require('../electron/sync.cjs')

const busy = (code) => Object.assign(new Error(code), { code })

// A file held by Defender / OneDrive: rename and open are retried with backoff on Windows only.
{
  const waits = []
  const wait = async (ms) => { waits.push(ms) }
  let calls = 0
  await renameWithRetry('a', 'b', { platform: 'win32', wait, rename: async () => { calls += 1; if (calls < 4) throw busy(['EBUSY', 'EPERM', 'EACCES'][calls - 1]) } })
  assert.equal(calls, 4)
  assert.deepEqual(waits, [20, 40, 80])
  calls = 0
  await assert.rejects(renameWithRetry('a', 'b', { platform: 'linux', wait, rename: async () => { calls += 1; throw busy('EPERM') } }), { code: 'EPERM' })
  assert.equal(calls, 1, 'no retry outside Windows')
  calls = 0
  await assert.rejects(renameWithRetry('a', 'b', { platform: 'win32', wait, rename: async () => { calls += 1; throw busy('ENOENT') } }), { code: 'ENOENT' })
  assert.equal(calls, 1, 'other errors are not retried')
  calls = 0
  await assert.rejects(retryWhileBusy(async () => { calls += 1; throw busy('EBUSY') }, { platform: 'win32', wait, delays: [1, 2] }), { code: 'EBUSY' })
  assert.equal(calls, 3, 'gives up after the last delay')
  assert.equal(await openWithRetry('x', 0, 0o600, { platform: 'win32', wait, open: async () => 'handle' }), 'handle')
}

// Names Windows cannot hold.
for (const name of ['a:b.md', 'C:x', 'CON', 'con.md', 'Nul.txt', 'COM1.md', 'lpt9', 'COM\u00b9.md', 'CONIN$', 'note.', 'note ', 'what?.md', 'a|b', 'a"b', '<x>', 'a*b', 'tab\tname', '']) {
  assert.ok(isWindowsUnsafeSegment(name), `${JSON.stringify(name)} must be unsafe`)
}
for (const name of ['Notiz.md', 'COM10.md', 'console.md', 'a b.md', '.fanotes', 'Mathe (2).md', 'auxiliary.md', 'Ü.md']) {
  assert.ok(!isWindowsUnsafeSegment(name), `${name} must be safe`)
}
assert.ok(isWindowsUnsafePath('Mathe/CON/Notiz.md'))
assert.ok(isWindowsUnsafePath('Mathe/Zeit 12:30.md'))
assert.ok(!isWindowsUnsafePath('Mathe/Zeit 12-30.md'))
assert.throws(() => safeEntryName('COM\u00b2.md', 'x'))
assert.throws(() => safeEntryName('CONOUT$', 'x'))

// NTFS ignores case: moving into the same folder spelled differently is not a move.
assert.ok(samePhysicalPath('C:\\Vault\\Notes', 'c:\\vault\\notes', 'win32'))
assert.ok(!samePhysicalPath('/vault/Notes', '/vault/notes', 'linux'))

// Notepad's byte order mark.
assert.ok(hasBom('\uFEFF# Titel'))
assert.equal(stripBom('\uFEFF# Titel'), '# Titel')
assert.equal(stripBom('# Titel'), '# Titel')

// The sync host never writes a name Windows would turn into a stream or a device.
{
  const root = tempFolder('fanotes-win-review-')
  try {
    const user = tempFolder('fanotes-win-review-user-')
    const make = (platform) => createSyncHost({ vaultRoot: async () => root, userDataDirectory: user, safeStorage: { isEncryptionAvailable: () => false }, platform })
    const bytes = new Uint8Array([104, 105])
    const windows = make('win32')
    for (const bad of ['Mathe/a:b.md', 'CON.md', 'Ordner/nul.txt', 'Notiz.md.', 'x/y ']) {
      await assert.rejects(windows.write(bad, bytes, 0), /Windows/u, bad)
    }
    await windows.write('Mathe/Zeit 12-30.md', bytes, 0)
    assert.equal(readFileSync(join(root, 'Mathe', 'Zeit 12-30.md'), 'utf8'), 'hi')
    await make('linux').write('Mathe/a:b.md', bytes, 0)
    removeFolder(user)
  } finally {
    removeFolder(root)
  }
}

// The engine never accepts an unsafe physical Windows name. The remote-to-disk
// round trip through the actual server is in check-sync-windows-names.mjs.
for (const part of ['A?.md', 'A？.md', '‛？?.md', 'CON', 'COM¹.txt', 'lpt9', 'ABC~1', 'End.', 'End ',
  'A<>:"|*?.md', ...Array.from({ length: 31 }, (_, i) => 'C' + String.fromCharCode(i + 1) + '.txt')]) {
  const disk = windowsName(part)
  assert.ok(!isWindowsUnsafeSegment(disk))
  assert.equal(originalName(disk), part)
  assert.equal(originalName(windowsName(part, 3)), part)
}
for (const part of ['.fnw-..', '.fnw-.fanotes', '.fnw1-.hidden', '.fnw1-/x', '.fnw-？‛', '.fnw1-\\', '.fnw-plain']) {
  assert.ok(!isWindowsAlias(part), part)
}
const paths = new WindowsNames()
for (const pair of [['A?.md', 'A？.md'], ['ωσ?.md', 'Ως?.md'], ['ü?.md', 'u\u0308?.md']]) {
  const [a, b] = pair.map((name) => paths.local(name))
  assert.notEqual(a.normalize('NFC').toUpperCase(), b.normalize('NFC').toUpperCase())
  assert.deepEqual([originalName(a), originalName(b)], pair)
}
{
  const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
  try {
    const { isSyncablePath, isWindowsUnsafeSyncName } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
    assert.ok(isSyncablePath('Mathe/a:b.md'))
    assert.ok(isSyncablePath('Mathe/a:b.md', { windowsNames: false }))
    for (const bad of ['Mathe/a:b.md', 'CON.md', 'Mathe/aux/x.md', 'Notiz.md.', 'Frage?.md', 'COM\u00b3.md']) {
      assert.ok(!isSyncablePath(bad, { windowsNames: true }), `${bad} must not sync to Windows`)
    }
    assert.ok(isSyncablePath('Mathe/Zeit 12-30.md', { windowsNames: true }))
    assert.ok(isSyncablePath('.fanotes/settings.json', { windowsNames: true }))
    assert.ok(isWindowsUnsafeSyncName('nul'))
  } finally {
    await vite.close()
  }
}

// Source guards for the wiring that cannot run off Windows.
const main = readFileSync(join(appRoot, 'electron/main.cjs'), 'utf8')
assert.match(main, /process\.platform === 'win32' && isWindowsUnsafePath\(trimmed\)/u, 'vault paths reject Windows-unsafe names on Windows')
assert.match(main, /else await renameWithRetry\(temporaryPath, targetPath\)/u, 'atomicWrite retries a busy target')
assert.match(readFileSync(join(appRoot, 'electron', 'relocate-path.cjs'), 'utf8'), /rename = renameWithRetry/u, 'moves retry a busy file')
assert.match(main, /require\('\.\/relocate-path\.cjs'\)/u, 'moves go through relocatePath')
assert.match(main, /stripBom\(buffer\.toString\('utf8'\)\)/u, 'read-file drops the byte order mark')
for (const file of ['sync.cjs', 'note-history.cjs', 'onenote-importer.cjs']) {
  assert.match(readFileSync(join(appRoot, 'electron', file), 'utf8'), /renameWithRetry\(/u, `${file} retries busy renames`)
}
assert.match(readFileSync(join(appRoot, 'electron', 'local-mcp-vault.cjs'), 'utf8'), /await replaceRead\(/u, 'a note the AI access changes is replaced with retries')
assert.match(readFileSync(join(appRoot, 'electron', 'replace-read.cjs'), 'utf8'), /retryWhileBusy\(\(\) => runStep\(/u, 'and so is every note')
assert.match(main, /createSyncHost\(\{[\s\S]*?\n    replaceFile: replaceRead,\n/u, 'and what the sync downloads')
// Relaunch arguments follow the CommandLineToArgvW rules: the PowerShell helper doubles backslashes before a quote
// and before the closing quote. Take the two -replace patterns from the helper source and check them with a decoder.
{
  const updater = readFileSync(join(appRoot, 'electron/updater.cjs'), 'utf8')
  const line = updater.split('\n').find((item) => item.includes("-replace '(\\\\*)\"'"))
  assert.ok(line, 'helper quotes arguments with the backslash rules')
  const quote = (value) => `"${value.replace(/(\\*)"/gu, '$1$1\\"').replace(/(\\+)$/u, '$1$1')}"`
  const decode = (text) => { // CommandLineToArgvW for one quoted argument
    let out = ''
    let i = 1
    for (;;) {
      let slashes = 0
      while (text[i] === '\\') { slashes += 1; i += 1 }
      if (text[i] === '"') {
        out += '\\'.repeat(slashes >> 1)
        if (slashes & 1) { out += '"'; i += 1; continue }
        assert.equal(i, text.length - 1, 'an unescaped quote ends the argument')
        return out
      }
      out += '\\'.repeat(slashes) + text[i]
      i += 1
    }
  }
  for (const value of ['--user-data-dir=C:\\Users\\x\\', '--user-data-dir=C:\\Data Dir\\', '--a="b"', '--a=C:\\x\\"y', '--plain=1', '--two=\\\\']) {
    assert.equal(decode(quote(value)), value, value)
  }
  assert.equal(quote('--p=C:\\x\\'), '"--p=C:\\x\\\\"', 'trailing backslash is doubled')
}

// Linked folders compare like NTFS does, and an overlong path is recorded once, not retried.
const locations = readFileSync(join(appRoot, 'electron/folder-locations.cjs'), 'utf8')
assert.ok(!/(real|previous|otherReal|absolute|fromReal) === (vault|real|base|toReal)/u.test(locations), 'no case-sensitive path equality left')
assert.equal((locations.match(/samePhysicalPath\(/gu) ?? []).length, 6)
const engine = readFileSync(join(appRoot, 'src/lib/sync/engine.ts'), 'utf8')
assert.match(engine, /if \(windows && this\.tooLong\(path\)\) \{\s*this\.rememberUnsupported\(entry\.id, meta\.path\)\s*return \{ result: 'noop', path: null \}/u, 'not left on the retry list')
assert.match(engine, /private rememberUnsupported\(id: string, path: string\) \{\s*if \(!this\.state \|\| this\.state\.unsupported\?\.some\([^\n]*\) return/u, 'logged once')
assert.match(engine, /\[\.\.\.this\.failures, \.\.\.this\.unsupportedNames, \.\.\.saved\]/u, 'shown in the failure list')
console.log('Windows review checks passed')

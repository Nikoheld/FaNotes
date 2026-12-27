'use strict'

// Windows "Open with" for .md/.markdown (build/installer.nsh), proven with the real registry (CI job "System search",
// Windows): the NSIS lines that matter are run through reg.exe exactly as written, so what the installer writes and what
// the uninstaller removes is what is checked, not a copy of it.
//   - after the install FaNotes is listed under "Open with" for both extensions, with a file type name, an icon and the
//     open command, and is registered in the default apps list;
//   - another program's default for the extension stays (the extension's own value is never written);
//   - after the uninstall nothing of it is left, and the other program's default is still there.
// On other systems only the text of the installer is checked. The portable EXE has no installer: no code of the app
// writes these keys (checked below).
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const root = path.resolve(__dirname, '..')
const nsh = fs.readFileSync(path.join(root, 'build', 'installer.nsh'), 'utf8')
const macro = (name) => {
  const start = nsh.indexOf(`!macro ${name}`)
  assert.ok(start >= 0, `macro ${name} exists`)
  return nsh.slice(start, nsh.indexOf('!macroend', start))
}
const relevant = (line) => /Markdown|\\\.md\b|\\\.markdown\b|RegisteredApplications|Software\\FaNotes/u.test(line) && /^\s*(WriteRegStr|WriteRegNone|DeleteRegKey|DeleteRegValue)\b/u.test(line)
const install = macro('customInstall').split('\n').filter(relevant)
const uninstall = macro('customUnInstall').split('\n').filter(relevant)

// ---- text checks (every platform) ----
const text = install.join('\n')
assert.match(text, /WriteRegNone HKCU "Software\\Classes\\\.md\\OpenWithProgids" "FaNotes\.Markdown"/u)
assert.match(text, /WriteRegNone HKCU "Software\\Classes\\\.markdown\\OpenWithProgids" "FaNotes\.Markdown"/u)
assert.match(text, /WriteRegStr HKCU "Software\\Classes\\FaNotes\.Markdown" "" "Markdown-Dokument \(FaNotes\)"/u)
assert.match(text, /FaNotes\.Markdown\\DefaultIcon/u)
assert.match(text, /FaNotes\.Markdown\\shell\\open\\command/u)
assert.match(text, /WriteRegStr HKCU "Software\\RegisteredApplications" "FaNotes" "Software\\FaNotes\\Capabilities"/u)
assert.ok(!install.some((line) => /WriteRegStr HKCU "Software\\Classes\\\.(md|markdown)" ""/u.test(line)), 'the extension\'s default value is never written')
assert.ok(!install.some((line) => /UserChoice/u.test(line)), 'UserChoice is Windows\' to set')
assert.ok(uninstall.some((line) => /DeleteRegKey HKCU "Software\\Classes\\FaNotes\.Markdown"/u.test(line)))
assert.ok(uninstall.some((line) => /DeleteRegValue HKCU "Software\\Classes\\\.md\\OpenWithProgids" "FaNotes\.Markdown"/u.test(line)))
assert.ok(uninstall.some((line) => /DeleteRegValue HKCU "Software\\RegisteredApplications" "FaNotes"/u.test(line)))
assert.ok(uninstall.some((line) => /DeleteRegKey HKCU "Software\\FaNotes\\Capabilities"/u.test(line)))
assert.ok(!uninstall.some((line) => /DeleteRegKey HKCU "Software\\Classes\\\.(md|markdown)"\s*$/u.test(line)), 'the extension keys themselves (another program\'s) are not deleted')
// The portable EXE has no installer: nothing in the app registers the file type.
for (const file of fs.readdirSync(path.join(root, 'electron')).filter((name) => name.endsWith('.cjs') && !name.endsWith('.test.cjs'))) {
  assert.ok(!/FaNotes\.Markdown|OpenWithProgids/u.test(fs.readFileSync(path.join(root, 'electron', file), 'utf8')), `${file} does not write file type registrations`)
}
assert.match(fs.readFileSync(path.join(root, 'electron', 'markdown-default.cjs'), 'utf8'), /ms-settings:defaultapps\?registeredAppUser=/u)

if (process.platform !== 'win32') {
  console.log('markdown windows: installer text ok (the registry part runs on Windows only, see os-search.yml)')
  process.exit(0)
}

// ---- real registry (Windows) ----
const instDir = path.join(process.env.RUNNER_TEMP || process.env.TEMP || 'C:\\Windows\\Temp', 'FaNotes Md Test')
const reg = (...args) => spawnSync('reg.exe', args, { encoding: 'utf8', windowsHide: true })
const args = (line) => [...line.matchAll(/"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|(\/ifempty)/gu)].map((match) => (match[1] ?? match[2] ?? match[3]).replace('$INSTDIR', instDir).replace('${APP_EXECUTABLE_FILENAME}', 'FaNotes.exe'))
const run = (line) => {
  const [command, ...rest] = line.trim().split(/\s+/u)
  const parts = args(line)
  const ifEmpty = parts[0] === '/ifempty'
  if (ifEmpty) parts.shift()
  const key = `HKCU\\${parts[0]}`
  if (command === 'WriteRegStr') {
    const result = parts[1] === '' ? reg('add', key, '/ve', '/d', parts[2], '/f') : reg('add', key, '/v', parts[1], '/d', parts[2], '/f')
    assert.equal(result.status, 0, `${line}: ${result.stderr}`)
  } else if (command === 'WriteRegNone') {
    assert.equal(reg('add', key, '/v', parts[1], '/t', 'REG_NONE', '/f').status, 0, line)
  } else if (command === 'DeleteRegValue') {
    reg('delete', key, '/v', parts[1], '/f')
  } else if (command === 'DeleteRegKey') {
    // /ifempty: only when the key has no values and no subkeys (a plain `reg query` lists them).
    if (ifEmpty && reg('query', key).stdout.trim().split(/\r?\n/u).filter(Boolean).length > 1) return
    reg('delete', key, '/f')
  }
  void rest
}
const value = (key, name = '') => {
  const result = name ? reg('query', `HKCU\\${key}`, '/v', name) : reg('query', `HKCU\\${key}`, '/ve')
  if (result.status !== 0) return 'MISSING'
  const line = result.stdout.split(/\r?\n/u).find((entry) => /REG_/u.test(entry)) ?? ''
  return line.replace(/^\s*\S+\s+REG_\w+\s*/u, '').trim()
}
const exists = (key) => reg('query', `HKCU\\${key}`).status === 0
const cleanup = () => { for (const key of ['Software\\Classes\\.md', 'Software\\Classes\\.markdown', 'Software\\Classes\\FaNotes.Markdown', 'Software\\FaNotes']) reg('delete', `HKCU\\${key}`, '/f'); reg('delete', 'HKCU\\Software\\RegisteredApplications', '/v', 'FaNotes', '/f') }

cleanup()
// Another program already is the default for .md and for .markdown.
for (const extension of ['.md', '.markdown']) assert.equal(reg('add', `HKCU\\Software\\Classes\\${extension}`, '/ve', '/d', 'OtherEditor.md', '/f').status, 0)
try {
  for (const line of install) run(line)
  for (const extension of ['.md', '.markdown']) {
    assert.equal(value(`Software\\Classes\\${extension}`), 'OtherEditor.md', `the default for ${extension} stays`)
    assert.ok(reg('query', `HKCU\\Software\\Classes\\${extension}\\OpenWithProgids`, '/v', 'FaNotes.Markdown').stdout.includes('REG_NONE'), `${extension} lists FaNotes under Open with`)
  }
  assert.equal(value('Software\\Classes\\FaNotes.Markdown'), 'Markdown-Dokument (FaNotes)')
  assert.equal(value('Software\\Classes\\FaNotes.Markdown\\DefaultIcon'), `${instDir}\\FaNotes.exe,0`)
  assert.equal(value('Software\\Classes\\FaNotes.Markdown\\shell\\open\\command'), `"${instDir}\\FaNotes.exe" "%1"`)
  assert.equal(value('Software\\RegisteredApplications', 'FaNotes'), 'Software\\FaNotes\\Capabilities')
  assert.equal(value('Software\\FaNotes\\Capabilities\\FileAssociations', '.md'), 'FaNotes.Markdown')
  assert.equal(value('Software\\FaNotes\\Capabilities\\FileAssociations', '.markdown'), 'FaNotes.Markdown')
  // What Explorer reads (the merged classes view) lists FaNotes under "Open with".
  const merged = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "([Microsoft.Win32.Registry]::ClassesRoot.OpenSubKey('.md\\OpenWithProgids').GetValueNames()) -join ','"], { encoding: 'utf8' }).stdout.trim()
  assert.ok(merged.split(',').includes('FaNotes.Markdown'), `merged view: ${merged}`)

  for (const line of uninstall) run(line)
  for (const extension of ['.md', '.markdown']) {
    assert.equal(value(`Software\\Classes\\${extension}`), 'OtherEditor.md', `the default for ${extension} still is the other program's after the uninstall`)
    assert.equal(reg('query', `HKCU\\Software\\Classes\\${extension}\\OpenWithProgids`, '/v', 'FaNotes.Markdown').status === 0, false, `${extension} no longer lists FaNotes`)
  }
  assert.equal(exists('Software\\Classes\\FaNotes.Markdown'), false)
  assert.equal(value('Software\\RegisteredApplications', 'FaNotes'), 'MISSING')
  assert.equal(exists('Software\\FaNotes\\Capabilities'), false)
  assert.equal(exists('Software\\FaNotes'), false)
  console.log('markdown windows: ok')
} finally {
  cleanup()
}

'use strict'

// Windows only (CI job "os-search"): registers the .fnsearch handler with the real reg.exe, checks what
// Windows Search reads (the merged HKEY_CLASSES_ROOT view: the plain-text PersistentHandler, the open command),
// that FaNotes' own check agrees, and that unregistering leaves nothing behind.
//   node scripts/check-os-search-windows.cjs
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const path = require('node:path')
const windows = require('../electron/os-search-windows.cjs')

if (process.platform !== 'win32') {
  console.log('os search windows: skipped (not Windows)')
  process.exit(0)
}

const exe = path.join(process.env.RUNNER_TEMP || process.env.TEMP || 'C:\\Windows\\Temp', 'FaNotes Test', 'FaNotes.exe')
const ps = (script) => {
  const run = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' })
  return { status: run.status, out: (run.stdout || '').trim(), err: (run.stderr || '').trim() }
}
// HKEY_CLASSES_ROOT is the merged view Windows Search and Explorer use (HKCU\Software\Classes wins over HKLM).
const classesRoot = (subKey, name = '') => ps(`$k = [Microsoft.Win32.Registry]::ClassesRoot.OpenSubKey('${subKey}'); if ($k) { [string]$k.GetValue('${name}') } else { 'MISSING' }`).out

;(async () => {
  assert.equal(await windows.isRegistered(exe), false, 'not registered before the test')
  assert.equal(await windows.register(exe), true, 'register through reg.exe')

  assert.equal(classesRoot('.fnsearch'), 'FaNotes.SearchIndex')
  assert.equal(classesRoot('.fnsearch', 'Content Type'), 'text/plain')
  assert.equal(classesRoot('.fnsearch', 'PerceivedType'), 'text')
  assert.equal(classesRoot('.fnsearch\\PersistentHandler'), windows.PLAIN_TEXT_HANDLER)
  assert.equal(classesRoot('FaNotes.SearchIndex\\shell\\open\\command'), `"${exe}" --open-sidecar "%1"`)
  // The handler GUID must exist as a registered persistent handler on this Windows (it is part of the OS).
  assert.notEqual(classesRoot(`CLSID\\${windows.PLAIN_TEXT_HANDLER}`), 'MISSING', 'plain-text persistent handler exists in this Windows')
  // Explorer resolves the association through the shell: the extension must map to the FaNotes command.
  const assoc = spawnSync('cmd.exe', ['/d', '/c', 'assoc', '.fnsearch'], { encoding: 'utf8' }).stdout || ''
  assert.match(assoc, /\.fnsearch=FaNotes\.SearchIndex/u)
  assert.equal(await windows.isRegistered(exe), true)
  assert.equal(await windows.isRegistered('C:\\Elsewhere\\Other.exe'), false)

  await windows.unregister()
  assert.equal(classesRoot('.fnsearch'), 'MISSING')
  assert.equal(classesRoot('FaNotes.SearchIndex'), 'MISSING')
  assert.equal(await windows.isRegistered(exe), false)
  console.log('os search windows: ok')
})().catch((error) => { console.error(error); windows.unregister().finally(() => process.exit(1)) })

'use strict'

// Windows Search: `.fnsearch` sidecars are plain text. Registering the extension with the built-in
// plain-text PersistentHandler makes the indexer read their content, so a search in the Start menu or
// Explorer finds a note by its text; opening such a result starts FaNotes, which jumps to the real note.
//
// The same entries are written by the NSIS installer (build/installer.nsh), by the Settings action
// (portable build, or after switching the setting on again) and removed again by both uninstall paths.
// Everything is per user (HKCU\Software\Classes), no elevation.

const path = require('node:path')
const { execFile } = require('node:child_process')

const EXTENSION = '.fnsearch'
const PROG_ID = 'FaNotes.SearchIndex'
/** The plain-text IFilter's persistent handler shipped with Windows (CLSID_PlainTextPersistentHandler). */
const PLAIN_TEXT_HANDLER = '{5e941d80-bf96-11cd-b579-08002b30bfeb}'
const CLASSES = 'HKCU\\Software\\Classes'

/** `exe` is the FaNotes executable (the installed .exe, or the portable file). */
function registryEntries(exe) {
  if (typeof exe !== 'string' || !exe || /["\r\n\0]/u.test(exe)) throw new Error('invalid FaNotes executable path')
  return [
    { key: `${CLASSES}\\${EXTENSION}`, name: '', value: PROG_ID },
    { key: `${CLASSES}\\${EXTENSION}`, name: 'Content Type', value: 'text/plain' },
    { key: `${CLASSES}\\${EXTENSION}`, name: 'PerceivedType', value: 'text' },
    { key: `${CLASSES}\\${EXTENSION}\\PersistentHandler`, name: '', value: PLAIN_TEXT_HANDLER },
    { key: `${CLASSES}\\${PROG_ID}`, name: '', value: 'FaNotes search index' },
    { key: `${CLASSES}\\${PROG_ID}\\DefaultIcon`, name: '', value: `${exe},0` },
    { key: `${CLASSES}\\${PROG_ID}\\shell\\open\\command`, name: '', value: `"${exe}" --open-sidecar "%1"` },
  ]
}

/** The two top-level keys that hold everything (deleting both removes all entries). */
const ownedKeys = () => [`${CLASSES}\\${EXTENSION}`, `${CLASSES}\\${PROG_ID}`]

/** `reg.exe` argument lists for the entries, in order. */
const addCommands = (exe) => registryEntries(exe).map((entry) => ['add', entry.key, ...(entry.name ? ['/v', entry.name] : ['/ve']), '/t', 'REG_SZ', '/d', entry.value, '/f'])
const deleteCommands = () => ownedKeys().map((key) => ['delete', key, '/f'])

const runReg = (args) => new Promise((resolve) => {
  try {
    execFile('reg.exe', args, { timeout: 15_000, windowsHide: true }, (error, stdout) => resolve({ ok: !error, stdout: String(stdout ?? '') }))
  } catch {
    resolve({ ok: false, stdout: '' })
  }
})

/** Tells the shell that file associations changed, so Explorer and the indexer notice at once. */
const notifyShell = () => new Promise((resolve) => {
  const script = "Add-Type -Namespace W -Name N -MemberDefinition '[System.Runtime.InteropServices.DllImport(\"shell32.dll\")] public static extern void SHChangeNotify(int e, uint f, IntPtr a, IntPtr b);'; [W.N]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)"
  try { execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 15_000, windowsHide: true }, () => resolve()) } catch { resolve() }
})

async function register(exe, { run = runReg, notify = notifyShell } = {}) {
  for (const args of addCommands(exe)) {
    const result = await run(args)
    if (!result.ok) return false
  }
  await notify()
  return true
}

async function unregister({ run = runReg, notify = notifyShell } = {}) {
  for (const args of deleteCommands()) await run(args)
  await notify()
  return true
}

/** True when the extension is registered with the plain-text handler and opens with `exe`. */
async function isRegistered(exe, { run = runReg } = {}) {
  const handler = await run(['query', `${CLASSES}\\${EXTENSION}\\PersistentHandler`, '/ve'])
  if (!handler.ok || !handler.stdout.toLowerCase().includes(PLAIN_TEXT_HANDLER)) return false
  const command = await run(['query', `${CLASSES}\\${PROG_ID}\\shell\\open\\command`, '/ve'])
  return command.ok && (!exe || command.stdout.toLowerCase().includes(exe.toLowerCase()))
}

/** Folders Windows Search indexes by default (per user): the profile without AppData, plus the known folders. */
function defaultIndexedRoots(env = process.env) {
  const profile = env.USERPROFILE || ''
  const roots = [profile].filter(Boolean)
  for (const key of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) if (env[key]) roots.push(env[key])
  return roots
}

/** Whether `folder` is covered by the default index scope (inside the user profile, not under AppData). */
function isUnderDefaultIndex(folder, env = process.env) {
  const target = path.win32.resolve(folder).toLowerCase()
  const profile = (env.USERPROFILE || '').toLowerCase()
  if (!profile) return false
  const inside = (root) => target === root || target.startsWith(`${root}\\`)
  if (!inside(path.win32.resolve(profile).toLowerCase())) return defaultIndexedRoots(env).some((root) => inside(path.win32.resolve(root).toLowerCase()))
  return !inside(`${path.win32.resolve(profile).toLowerCase()}\\appdata`)
}

module.exports = { EXTENSION, PLAIN_TEXT_HANDLER, PROG_ID, addCommands, deleteCommands, isRegistered, isUnderDefaultIndex, ownedKeys, register, registryEntries, unregister }

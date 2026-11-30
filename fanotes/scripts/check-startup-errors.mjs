// First-run and startup errors: no raw English/technical text, paths, errno codes or IPC prefixes reach the user
// (src/lib/fileErrors.ts), the fatal screen keeps technical text behind "Details", and the what's-new card survives a pending setup.
// Pure node: `node --experimental-strip-types scripts/check-startup-errors.mjs`.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describeStartupFailure, friendlyFileError, friendlyVaultError, sanitizeToastMessage } from '../src/lib/fileErrors.ts'
import { decideWhatsNew, whatsNewDuringOnboarding } from '../src/lib/whatsNew.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8')
const failures = []
const test = (name, fn) => { try { fn() } catch (error) { failures.push(`${name}: ${error.message.split('\n')[0]}`) } }
const LEAK = /[A-Za-z]:\\|\/home\/|\/tmp\/|\bE[A-Z]{3,}\b|Error invoking|TypeError|Failed to|at \S+ \(|\.tmp\b/u
const ipc = (inner) => new Error(`Error invoking remote method 'fanotes:x': Error: ${inner}`)

test('English runtime texts give way to the fallback', () => {
  for (const text of ['Failed to fetch', 'TypeError: Cannot read properties of undefined (reading \'x\')', 'Load failed', 'Unexpected token < in JSON at position 0', 'NetworkError when attempting to fetch resource.', 'Something went wrong while reading the response']) {
    assert.equal(friendlyFileError(new Error(text), 'Fallback.'), 'Fallback.', text)
    assert.equal(friendlyFileError(text, 'Fallback.'), 'Fallback.', text)
  }
})
test('German texts pass, with and without marker words', () => {
  assert.equal(friendlyFileError(new Error('Der Ordner ist schreibgeschützt.'), 'F'), 'Der Ordner ist schreibgeschützt.')
  assert.equal(friendlyFileError(ipc('Die Notiz konnte nicht gespeichert werden.'), 'F'), 'Die Notiz konnte nicht gespeichert werden.')
  assert.equal(friendlyFileError('Passwort falsch.', 'F'), 'Passwort falsch.')
})
test('German text that names a path or errno is replaced', () => {
  assert.equal(friendlyFileError(new Error('Der Standard-Vault kann nicht unter /home/x/Dokumente/FaNotes angelegt werden.'), 'F'), 'F')
  assert.equal(friendlyFileError(new Error('Der Ordner C:\\Users\\x\\Docs ist nicht lesbar.'), 'F'), 'F')
})
test('forward-slash Windows paths and single-segment absolute paths give way to the fallback', () => {
  assert.equal(friendlyFileError(new Error('Die Notiz C:/Mathe.md konnte nicht gelesen werden.'), 'F'), 'F')
  assert.equal(friendlyFileError(new Error('Die Datei /notes.md ist nicht lesbar.'), 'F'), 'F')
  assert.equal(friendlyFileError(new Error('Die Datei „/notes.md“ ist nicht lesbar.'), 'F'), 'F')
  assert.equal(friendlyFileError(new Error('Das Laufwerk D:/ ist nicht bereit.'), 'F'), 'F')
  assert.equal(friendlyFileError(new Error('Ordner und Dateien, z. B. Mathe/Algebra, sind gemeint.'), 'F'), 'Ordner und Dateien, z. B. Mathe/Algebra, sind gemeint.')
  assert.equal(friendlyFileError(new Error('Der Wert 1/2 ist ungültig.'), 'F'), 'Der Wert 1/2 ist ungültig.')
  assert.equal(sanitizeToastMessage('Die Notiz C:/Mathe.md fehlt.'), 'Die Notiz Mathe.md fehlt.')
})
test('every errno gets a German sentence without technical text', () => {
  for (const code of ['EPERM', 'EACCES', 'EBUSY', 'ENOENT', 'ENOSPC', 'ENOTDIR', 'EISDIR', 'EEXIST', 'EROFS', 'EMFILE', 'ENAMETOOLONG', 'ENOTEMPTY', 'EXDEV', 'EIO', 'ETIMEDOUT', 'ENETUNREACH', 'ECONNREFUSED']) {
    const message = friendlyFileError(ipc(`${code}: x, open '/home/u/vault/a.md'`), 'fallback')
    assert.ok(message !== 'fallback' && !LEAK.test(message) && /[.]$/u.test(message), `${code}: ${message}`)
  }
})
test('the vault-unreachable toast never carries the raw error', () => {
  for (const raw of [ipc("ENOTDIR: not a directory, scandir '/mnt/nas/FaNotes'"), new Error("ENOENT: no such file or directory, stat '/mnt/x'"), new Error('Failed to fetch'), new Error('Vault-Stammordner ist ungültig')]) {
    const message = friendlyVaultError(raw)
    assert.ok(!LEAK.test(message), message)
    assert.match(message, /^[A-ZÄÖÜ]/u)
  }
  assert.equal(friendlyVaultError(new Error("ENOTDIR: not a directory, scandir '/mnt/nas'")), 'Der Vault-Ordner wurde nicht gefunden.')
  assert.equal(friendlyVaultError(new Error('boom')), 'Der Vault ist nicht erreichbar.')
})
test('error toasts are sanitized, plain German toasts are not', () => {
  assert.equal(sanitizeToastMessage('Nichts Technisches'), 'Nichts Technisches')
  assert.equal(sanitizeToastMessage('Failed to fetch'), 'Die Aktion ist fehlgeschlagen.')
  assert.equal(sanitizeToastMessage("ENOTDIR: not a directory, scandir '/a/b'"), 'Der Pfad verweist nicht auf einen Ordner.')
  assert.ok(!LEAK.test(sanitizeToastMessage('TypeError: x is not a function')))
  assert.equal(sanitizeToastMessage('Gespeichert unter Mathe/Algebra/Notiz.md.'), 'Gespeichert unter Mathe/Algebra/Notiz.md.')
  assert.equal(sanitizeToastMessage('Der Ordner /home/u/Vault/Mathe ist leer.'), 'Der Ordner Mathe ist leer.')
})
test('fatal screen: German summary, technical text only as details', () => {
  const own = describeStartupFailure('Die sichere Desktop-Schnittstelle fehlt. Bitte FaNotes als Desktop-App starten.')
  assert.deepEqual(own, { summary: 'Die sichere Desktop-Schnittstelle fehlt. Bitte FaNotes als Desktop-App starten.', details: null })
  const raw = describeStartupFailure("Error invoking remote method 'fanotes:bootstrap': Error: ENOENT: no such file or directory, open '/home/u/.config/FaNotes/config.json'")
  assert.equal(raw.summary, 'Die Datei wurde nicht gefunden.')
  assert.ok(raw.details && !/Error invoking/u.test(raw.details))
  const english = describeStartupFailure('TypeError: x is not a function')
  assert.equal(english.summary, 'FaNotes konnte nicht gestartet werden.')
  assert.equal(english.details, 'TypeError: x is not a function')
  assert.ok(describeStartupFailure('x'.repeat(5000)).details.length <= 600)
})
test('first-run setup and fatal screen use the sanitizers', () => {
  assert.match(read('src/components/FirstRunOnboarding.tsx'), /setError\(friendlyFileError\(reason,/u)
  assert.doesNotMatch(read('src/components/FirstRunOnboarding.tsx'), /reason instanceof Error \? reason\.message/u)
  const app = read('src/App.tsx')
  assert.match(app, /friendlyVaultError\(error\)\} Du kannst in den Einstellungen/u)
  assert.match(app, /<FatalDetails raw=\{fatalError\} \/>/u)
  assert.doesNotMatch(app, /<code>\{fatalError\}<\/code>/u)
})
test('the existing-folder question cannot trap the user in a loop', () => {
  const main = read('electron/main.cjs')
  const block = main.slice(main.indexOf('function askExistingDefaultVault'), main.indexOf('async function ensureDefaultVault'))
  assert.match(block, /buttons: \['Diesen Ordner verwenden', 'Anderen Ordner wählen …', 'FaNotes beenden'\]/u)
  assert.match(block, /cancelId: 2/u)
  assert.match(block, /response === 2/u)
})
test('a due what\'s-new card survives a pending setup', () => {
  const cards = ['2026.11.6']
  const base = { onboardingRequired: true, cardVersions: cards }
  const upgrade = decideWhatsNew({ ...base, currentVersion: '2026.11.6', lastSeen: '2026.10.1' })
  assert.equal(upgrade.action, 'show')
  assert.equal(whatsNewDuringOnboarding(upgrade, true), 'decide-again')
  assert.equal(whatsNewDuringOnboarding(upgrade, false), 'proceed')
  const fresh = decideWhatsNew({ ...base, currentVersion: '2026.11.6', lastSeen: '' })
  assert.equal(whatsNewDuringOnboarding(fresh, true), 'record-later')
})

if (failures.length) { console.error(failures.join('\n')); process.exit(1) }
console.log('startup error checks passed')

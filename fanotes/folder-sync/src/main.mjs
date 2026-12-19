import './runtime.mjs'
import { SyncApi, SyncApiError } from '../../src/lib/sync/api.ts'
import { SyncEngine } from '../../src/lib/sync/engine.ts'
import hostModule from '../../electron/sync.cjs'
import { DEFAULT_CONFIG_FILE, readConfig } from './config.mjs'
import { errorWord, FolderTrouble, stateTrouble, UserError } from './errors.mjs'
import { readAnchor, setUpFolder } from './guard.mjs'
import { createSafeStorage, requireSealed, strictSecrets } from './secrets.mjs'
import { createService } from './service.mjs'
import { checkStateDir, isLocked, makeStateDir, probeState, readJson, sendRequest, takeLock, writeJson } from './state-dir.mjs'
import { ask, requireTerminal } from './terminal.mjs'

/* global __APP_VERSION__ */
const VERSION = __APP_VERSION__

const HELP = `FaNotes folder sync ${VERSION}

Usage: fanotes-folder-sync <command> [--config <file>]

  setup                   mark the folder and create the state directory (once; --adopt takes over a marked folder)
  login                   sign in to the FaNotes account (asks in the terminal)
  run                     keep the folder in sync until stopped
  status                  show what the service is doing (--json for programs,
                          --names lists the files that are not synced)
  sync-now                look at the folder and the account now
  confirm-deletions       decide about many files that are missing from the folder:
                          delete them on all devices, or bring them back with --restore
  logout                  end the sign-in; all files stay

Config file: ${DEFAULT_CONFIG_FILE} unless --config names another one.
`

const COMMANDS = { setup: ['--adopt'], login: [], run: [], status: ['--json', '--names'], 'sync-now': [], 'confirm-deletions': ['--restore'], logout: [], help: [] }

const parseArguments = (argv) => {
  const [command = 'help', ...rest] = argv
  if (['-h', '--help'].includes(command)) return { command: 'help', flags: new Set() }
  if (!Object.hasOwn(COMMANDS, command)) throw new UserError('Unknown command. "help" lists the commands.')
  const flags = new Set()
  let file = DEFAULT_CONFIG_FILE
  for (let index = 0; index < rest.length; index += 1) {
    if (rest[index] === '--config' && rest[index + 1]) { file = rest[index + 1]; index += 1 }
    else if (COMMANDS[command].includes(rest[index])) flags.add(rest[index])
    // The argument is not repeated: it could be a password somebody typed here.
    else throw new UserError(command === 'login' ? 'login takes no name and no password as an argument. It asks for both.' : `Unknown argument for ${command}.`)
  }
  return { command, flags, file }
}

const print = (text) => process.stdout.write(`${text}\n`)
const log = (level, event, details = {}) => process.stdout.write(`${JSON.stringify({ time: new Date().toISOString(), level, event, ...details })}\n`)

const checkAnchor = (config) => {
  const anchor = readAnchor(config.stateDir)
  if (anchor.folder !== config.folder) throw new UserError('The config file names another folder than the one that was set up. Use a new state directory for a new folder, or run "setup --adopt" if the folder moved.')
  return anchor
}
const lock = async (config) => { try { return await takeLock(config.stateDir) } catch (error) { throw stateTrouble(error) } }
const isRunning = async (config) => isLocked(config.stateDir)

const setup = async (config, flags) => {
  makeStateDir(config.stateDir)
  if (await isRunning(config)) throw new UserError('The service is running. Stop it before the setup.')
  if (readJson(config.stateDir, 'folder.json') && !flags.has('--adopt')) throw new UserError('This state directory belongs to a folder already. "setup --adopt" records the folder of the config file anew; its marker has to be there.')
  const { fsType } = await setUpFolder({ config, adopt: flags.has('--adopt'), writeState: (name, value) => writeJson(config.stateDir, name, value) })
  print(`The folder is set up (file system ${fsType}). Next: login.`)
}

const loginError = (error) => {
  if (!(error instanceof SyncApiError)) return new UserError(`The sign-in failed (${errorWord(error)}). Nothing was changed.`)
  if (error.offline) return new UserError('The sync server cannot be reached. Nothing was changed.')
  if (error.status === 401 || error.status === 403 || error.status === 404) return new UserError('The name or the password is wrong.')
  if (error.status === 429) return new UserError('Too many attempts. Please wait a few minutes.')
  return new UserError(`The server refused the sign-in (${error.status}).`)
}

/** Signs in with the engine itself. It never touches the folder: the cycle gate stays shut and the host lists nothing. */
const signIn = async (config, who, password) => {
  const safeStorage = createSafeStorage(config)
  const inner = strictSecrets(hostModule.createSyncHost({ vaultRoot: async () => config.folder, userDataDirectory: config.stateDir, safeStorage }), config, safeStorage)
  const closed = async () => { throw new Error('not during sign-in') }
  const engine = new SyncEngine(new SyncApi(config.server))
  engine.attach({ ...inner, scan: closed, read: closed, write: closed, remove: closed, stat: closed, unavailable: async () => [] }, {
    platform: 'linux', deviceName: () => config.deviceName, automatic: () => false, vaultSync: () => false, appVersion: () => VERSION, mergeBases: config.mergeBases,
  })
  try {
    await engine.login(who, password)
    await engine.kdfUpgradeSettled()
    const snapshot = engine.getState()
    if (snapshot.foreignVault !== null && snapshot.foreignVault !== undefined) {
      await engine.logout()
      throw new UserError('This folder was synced with another account before. It stays with that account: use another folder and another state directory for this one. You are not signed in.')
    }
  } catch (error) {
    throw error instanceof UserError ? error : loginError(error)
  } finally { engine.dispose() }
}

const login = async (config) => {
  requireTerminal()
  checkStateDir(config.stateDir)
  checkAnchor(config)
  if (await isRunning(config) && readJson(config.stateDir, 'status.json')?.state !== 'signed-out') throw new UserError('The service is running and signed in. Run "logout" first.')
  const who = (await ask('User name or e-mail: ', { more: true })).trim()
  if (!who) throw new UserError('Cancelled.')
  const password = await ask('Password (not shown): ', { secret: true })
  if (!password) throw new UserError('Cancelled.')
  await signIn(config, who, password)
  print('Signed in. A running service goes on by itself; otherwise start it now.')
}

const makeService = (config, logTo, isOwner) => {
  const safeStorage = createSafeStorage(config)
  requireSealed(config)
  return createService({ config, anchor: checkAnchor(config), appVersion: VERSION, safeStorage, log: logTo, isOwner })
}

const run = async (config) => {
  checkStateDir(config.stateDir)
  checkAnchor(config)
  const release = await lock(config)
  if (!release) throw new UserError('Another folder sync is running with this state directory.')
  process.once('exit', release)
  const service = makeService(config, log, release.held)
  const stop = () => {
    log('info', 'stopping')
    void service.stop()
    // A file call that hangs on a dead share must not hold the process.
    setTimeout(() => process.exit(0), 10_000).unref()
  }
  process.once('SIGTERM', stop)
  process.once('SIGINT', stop)
  log('info', 'started', { version: VERSION })
  const code = await service.run()
  log('info', 'stopped')
  process.exit(code)
}

const size = (bytes) => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`)

const EXPLAIN = {
  'folder-missing': 'the folder cannot be opened', 'not-mounted': 'the share is not mounted', 'wrong-file-system': 'the folder lies on another file system than at setup',
  'marker-missing': 'the marker of the setup is missing: this may be the wrong folder or an empty one', 'marker-mismatch': 'the marker belongs to another setup', 'folder-taken-over': 'another state directory or computer took this folder over with "setup --adopt"',
  'io-error': 'the share reports input/output errors', 'not-answering': 'the share does not answer', 'listing-incomplete': 'the folder cannot be listed completely',
  'not-writable': 'the folder cannot be written', 'folder-full': 'the share is full',
  'state-full': 'the disk with the state directory is full', 'state-not-writable': 'the state directory cannot be read or written', 'too-many-files': 'more than 100000 files', 'too-deep': 'folders nested too deeply',
  'session-ended': 'the sign-in expired or was ended on another device: run "login"', 'not-signed-in': 'run "login"', 'folder-of-another-account': 'the folder was synced with another account',
  'update-required': 'the server asks for a newer version of this service', 'server-busy': 'the server asked for a pause', offline: 'the server cannot be reached',
  'deletions-need-confirmation': 'many files are missing: run "confirm-deletions"', 'no-room-in-account': 'the account is full', 'server-full': 'the server has no room at the moment; uploads are tried again', 'sync-failed': 'the last round failed and is repeated',
}

const NOT_SYNCED = {
  name: 'the name is not possible on Windows, or differs only in case from another', incomplete: 'the end of the file is missing', 'open-elsewhere': 'open in another program',
  link: 'a link, or behind one', 'no-room': 'no room in the account', 'too-large': 'too large', damaged: 'damaged', unreadable: 'cannot be read or written (input/output error); tried again', refused: 'refused by the server',
}

const status = async (config, flags) => {
  checkStateDir(config.stateDir)
  const running = await isRunning(config)
  const value = readJson(config.stateDir, 'status.json')
  // The service cannot write this down by itself when the disk is full.
  try { await probeState(config.stateDir) } catch (error) { if (value) Object.assign(value, { state: 'paused', reason: stateTrouble(error).kind ?? 'state-not-writable' }) }
  if (flags.has('--json')) print(JSON.stringify({ running, ...value }, null, 2))
  else if (!value) print(running ? 'The service is starting.' : 'The service has not run yet.')
  else {
    print(`Service:       ${running ? `running (process ${value.pid})` : 'not running; below is what it last reported'}`)
    print(`State:         ${value.state}${value.reason ? ` - ${EXPLAIN[value.reason] ?? value.reason}` : ''}, since ${value.since}`)
    print(`Last sync:     ${value.lastSyncAt ?? 'never'}`)
    print(`Files:         ${value.syncedFiles} synced, ${value.filesInFolder} in the folder`)
    if (value.progress) print(`Now:           ${value.progress.phase} ${value.progress.done} of ${value.progress.total}`)
    if (value.heldDeletions.count) print(`Missing files: ${value.heldDeletions.count}, not deleted anywhere until you decide: confirm-deletions`)
    if (value.stillBeingWritten) print(`Waiting:       ${value.stillBeingWritten} still being written`)
    if (value.waitingForConversion) print(`Conversion:    ${value.waitingForConversion} waiting`)
    if (value.waitingChangesFromOtherDevices) print(`From others:   ${value.waitingChangesFromOtherDevices} changes wait for a file that is in use here`)
    if (value.conflictCopies) print(`Conflicts:     ${value.conflictCopies} notes with a conflict copy`)
    for (const [kind, count] of Object.entries(value.notSynced)) print(`Not synced:    ${count} (${NOT_SYNCED[kind] ?? kind})`)
    // JSON strings: a name may hold characters that a terminal would act on.
    if (flags.has('--names')) for (const { kind, name } of readJson(config.stateDir, 'not-synced.json') ?? []) print(`  ${kind}: ${JSON.stringify(name)}`)
    if (value.serverPauseUntil) print(`Server pause:  until ${value.serverPauseUntil}`)
    const { uploads, uploadedBytes, downloads, downloadedBytes, deletes, converted } = value.sinceStart
    print(`Since start:   ${uploads} uploads (${size(uploadedBytes)}), ${downloads} downloads (${size(downloadedBytes)}), ${deletes} deletes sent, ${converted} notes converted`)
  }
  return !running ? 3 : ['ok', 'starting', 'syncing'].includes(value?.state) ? 0 : 1
}

/** Asks the running service, or does it here while none runs. */
const request = async (config, kind, data = {}) => {
  const answer = await sendRequest(config.stateDir, kind, data, { alive: () => isRunning(config) }).catch((error) => { throw stateTrouble(error) })
  if (!answer) throw new UserError('The service did not answer.')
  return answer
}

const outcome = (result) => {
  print(`${result.state}${result.reason ? ` - ${EXPLAIN[result.reason] ?? result.reason}` : ''}; ${result.syncedFiles} files synced${result.heldDeletions ? `, ${result.heldDeletions} missing files wait for confirm-deletions` : ''}`)
  return result.state === 'ok' ? 0 : 1
}

const syncNow = async (config) => {
  checkStateDir(config.stateDir)
  checkAnchor(config)
  const release = await lock(config)
  if (!release) return outcome(await request(config, 'sync-now'))
  const service = makeService(config, () => undefined)
  const stop = () => { void service.stop() }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  await service.begin()
  const result = await service.syncOnce()
  await service.stop()
  release()
  return outcome(result)
}

const confirmDeletions = async (config, flags) => {
  checkStateDir(config.stateDir)
  checkAnchor(config)
  const restore = flags.has('--restore')
  const held = readJson(config.stateDir, 'status.json')?.heldDeletions
  if (!held?.count) { print('No deletions wait for a confirmation.'); return 0 }
  requireTerminal()
  print(`${held.count} synced files have been missing from the folder since ${held.since}.`)
  const answer = await ask(restore ? 'Bring them back into the folder? Type yes: ' : 'Delete them in the account and on ALL devices? Type yes: ')
  if (answer.trim().toLowerCase() !== 'yes') { print('Nothing was changed.'); return 1 }
  const data = { token: held.token, action: restore ? 'restore' : 'delete' }
  const release = await lock(config)
  let result
  if (release) {
    const service = makeService(config, () => undefined)
    result = service.deletions.confirm(data.token, data.action)
    release()
  } else result = await request(config, 'confirm-deletions', data)
  if (!result.ok) throw new UserError(result.reason === 'changed' ? `The number of missing files changed meanwhile (now ${result.count}). Look at the status and confirm again.` : 'No deletions wait for a confirmation any more.')
  print(`Confirmed for ${result.count} files. ${release ? 'It happens at the next start.' : 'It happens now.'}`)
  return 0
}

const logout = async (config) => {
  checkStateDir(config.stateDir)
  checkAnchor(config)
  const release = await lock(config)
  if (!release) await request(config, 'logout')
  else {
    const service = makeService(config, () => undefined)
    await service.begin()
    if (service.engine.getState().account) await service.engine.logout()
    await service.stop()
    release()
  }
  print('Signed out. All files stay in the folder and in the account.')
  return 0
}

const main = async () => {
  process.umask(0o077)
  const { command, flags, file } = parseArguments(process.argv.slice(2))
  if (command === 'help') { process.stdout.write(HELP); return 0 }
  // The shared modules print names in some warnings; nothing but the lines written above leaves this process.
  for (const level of ['log', 'info', 'warn', 'error', 'debug']) console[level] = () => undefined
  const config = readConfig(file)
  const commands = { setup, login, run, status, 'sync-now': syncNow, 'confirm-deletions': confirmDeletions, logout }
  return await commands[command](config, flags) ?? 0
}

const fail = (error) => {
  process.stderr.write(error instanceof UserError ? `${error.message}\n` : error instanceof FolderTrouble ? `Stopped: ${EXPLAIN[error.kind] ?? error.kind}.\n` : `Unexpected error (${errorWord(error)}).\n`)
  process.exit(error instanceof UserError ? 2 : 70)
}
process.on('uncaughtException', fail)
process.on('unhandledRejection', (error) => log('error', 'internal', { kind: errorWord(error) }))
main().then((code) => process.exit(code), fail)

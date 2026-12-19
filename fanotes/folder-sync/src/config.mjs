import fs from 'node:fs'
import path from 'node:path'
import { UserError } from './errors.mjs'

export const DEFAULT_CONFIG_FILE = '/etc/fanotes-folder-sync/config.json'

const DEFAULTS = {
  deviceName: 'Folder sync',
  server: null,
  mount: { required: true, types: [] },
  pollSeconds: 30,
  settleSeconds: 20,
  remoteSeconds: 60,
  maxDeletes: 20,
  maxDeletePercent: 10,
  trashDays: 30,
  keepReplaced: true,
  windowsNames: true,
  attachments: true,
  convert: true,
  mergeBases: false,
  ignore: [],
  localFolders: [],
  secretKeyCredential: null,
  exitAfterPausedMinutes: 0,
}

const NUMBERS = {
  pollSeconds: [1, 3600], settleSeconds: [1, 3600], remoteSeconds: [1, 86_400],
  maxDeletes: [0, 100_000], maxDeletePercent: [0, 100], trashDays: [1, 3650], exitAfterPausedMinutes: [0, 1440],
}

const inside = (parent, child) => {
  const relative = path.relative(parent, child)
  return relative === '' || (relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

export const checkConfig = (raw) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new UserError('The config file must hold a JSON object.')
  for (const key of Object.keys(raw)) if (!(key in DEFAULTS) && key !== 'folder' && key !== 'stateDir') throw new UserError(`Unknown setting in the config file: ${key}`)
  const config = { ...DEFAULTS, ...raw, mount: { ...DEFAULTS.mount, ...raw.mount } }
  for (const key of ['folder', 'stateDir']) {
    if (typeof config[key] !== 'string' || !path.isAbsolute(config[key])) throw new UserError(`"${key}" must be an absolute path.`)
    config[key] = path.resolve(config[key])
  }
  if (config.folder === '/') throw new UserError('"folder" cannot be the root of the file system.')
  if (inside(config.folder, config.stateDir) || inside(config.stateDir, config.folder)) throw new UserError('"stateDir" must lie outside the synced folder, and the folder outside the state directory.')
  for (const [key, [low, high]] of Object.entries(NUMBERS)) {
    if (typeof config[key] !== 'number' || !Number.isFinite(config[key]) || config[key] < low || config[key] > high) throw new UserError(`"${key}" must be a number from ${low} to ${high}.`)
  }
  for (const key of ['keepReplaced', 'windowsNames', 'attachments', 'convert', 'mergeBases']) if (typeof config[key] !== 'boolean') throw new UserError(`"${key}" must be true or false.`)
  for (const key of ['ignore', 'localFolders']) if (!Array.isArray(config[key]) || config[key].some((item) => typeof item !== 'string' || !item)) throw new UserError(`"${key}" must be a list of texts.`)
  if (typeof config.mount.required !== 'boolean') throw new UserError('"mount.required" must be true or false.')
  if (!Array.isArray(config.mount.types) || config.mount.types.some((item) => typeof item !== 'string')) throw new UserError('"mount.types" must be a list of file system types.')
  for (const key of Object.keys(config.mount)) if (key !== 'required' && key !== 'types') throw new UserError(`Unknown setting in the config file: mount.${key}`)
  if (typeof config.deviceName !== 'string' || !config.deviceName.trim() || config.deviceName.length > 80) throw new UserError('"deviceName" must be a name of at most 80 characters.')
  if (config.secretKeyCredential !== null && !/^[\w.-]{1,100}$/u.test(String(config.secretKeyCredential))) throw new UserError('"secretKeyCredential" must be the name of a systemd credential.')
  if (config.server !== null) {
    let url
    try { url = new URL(config.server) } catch { throw new UserError('"server" must be a URL.') }
    const local = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) throw new UserError('"server" must use https.')
    config.server = url.origin
  }
  return config
}

export const readConfig = (file) => {
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch (error) { throw new UserError(`The config file ${file} cannot be read (${error.code}).`) }
  let raw
  try { raw = JSON.parse(text) } catch { throw new UserError(`The config file ${file} is not valid JSON.`) }
  return checkConfig(raw)
}

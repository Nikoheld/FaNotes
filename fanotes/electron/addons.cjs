'use strict'

// Main-process backend for the add-on store.
//
// Two jobs: (1) download registry files from GitHub – the renderer's CSP only
// permits same-origin/fasrv connections, and we only ever want GitHub hosts
// for add-ons anyway – and (2) keep installed add-ons in
// <userData>/addons/<id>/ with an addons.json manifest list. Nothing here
// touches the vault; a broken add-on file can never corrupt a note.

const dns = require('node:dns')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const https = require('node:https')
const net = require('node:net')
const path = require('node:path')

const ALLOWED_HOSTS = new Set(['raw.githubusercontent.com', 'api.github.com', 'github.com', 'objects.githubusercontent.com'])
const MAX_FETCH_BYTES = 2_000_000
const FETCH_TIMEOUT_MS = 20_000
const MAX_REDIRECTS = 3
const ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/u
const FILE_PATTERN = /^[A-Za-z0-9_.-]{1,80}$/u
const MAX_FILE_BYTES = 2_000_000
const MAX_DATA_BYTES = 1_000_000 // keep equal to ADDON_LIMITS.maxStorageBytes (src/lib/addons/protocol.ts); both count UTF-8 bytes
const MAX_RECORDS = 500
const MAX_RECORD_BYTES = 256 * 1024
const MAX_RECORDS_FILE_BYTES = 2 * 1024 * 1024

const assertAllowedUrl = (rawUrl) => {
  let parsed
  try {
    parsed = new URL(String(rawUrl))
  } catch {
    throw new Error('Ungültige Add-on-Adresse.')
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || !ALLOWED_HOSTS.has(parsed.hostname)) {
    throw new Error(`Diese Adresse ist für Add-ons nicht erlaubt: ${parsed.hostname || rawUrl}`)
  }
  return parsed
}

const requestOnce = (url, redirectsLeft) => new Promise((resolve, reject) => {
  const request = https.get(url, {
    headers: {
      'User-Agent': 'FaNotes-AddonStore',
      Accept: 'application/vnd.github.raw+json, text/plain, application/json;q=0.9, */*;q=0.1',
    },
    timeout: FETCH_TIMEOUT_MS,
  }, (response) => {
    const status = response.statusCode ?? 0
    if (status >= 300 && status < 400 && response.headers.location) {
      response.resume()
      if (redirectsLeft <= 0) {
        reject(new Error('Zu viele Weiterleitungen.'))
        return
      }
      try {
        const next = assertAllowedUrl(new URL(response.headers.location, url).toString())
        resolve(requestOnce(next, redirectsLeft - 1))
      } catch (error) {
        reject(error)
      }
      return
    }
    if (status < 200 || status >= 300) {
      response.resume()
      reject(new Error(status === 404 ? `Nicht gefunden (404): ${url.pathname}` : `HTTP ${status} beim Laden von ${url.hostname}${url.pathname}`))
      return
    }
    const chunks = []
    let total = 0
    response.on('data', (chunk) => {
      total += chunk.length
      if (total > MAX_FETCH_BYTES) {
        request.destroy(new Error('Die Datei ist größer als 2 MB.'))
        return
      }
      chunks.push(chunk)
    })
    response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    response.on('error', reject)
  })
  request.on('timeout', () => request.destroy(new Error('Zeitüberschreitung beim Laden.')))
  request.on('error', reject)
})

const fetchAddonText = async (rawUrl) => requestOnce(assertAllowedUrl(rawUrl), MAX_REDIRECTS)

const NET_MAX_BYTES = 5_000_000
const NET_TIMEOUT_MS = 20_000
const NET_ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'])
const NET_RESPONSE_HEADERS = ['content-type', 'content-length', 'cache-control', 'etag', 'last-modified', 'x-ratelimit-remaining', 'retry-after', 'location']

const isPrivateIPv4 = (address) => {
  const parts = address.split('.').map(Number)
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return true
  const [a, b] = parts
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
}

/** True for loopback, private, link-local, multicast and non-global addresses. */
const isPrivateAddress = (address) => {
  const value = String(address || '').toLowerCase().split('%', 1)[0]
  if (value.startsWith('::ffff:')) return isPrivateAddress(value.slice('::ffff:'.length))
  if (net.isIP(value) === 4) return isPrivateIPv4(value)
  if (net.isIP(value) !== 6) return true
  if (value === '::' || value === '::1') return true
  const first = Number.parseInt(value.split(':', 1)[0] || '0', 16)
  return !(first >= 0x2000 && first <= 0x3fff)
}

const isPrivateHost = (hostname) => {
  const host = hostname.toLowerCase().replace(/\.$/u, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true
  if (/^\d+$/u.test(host)) return true
  if (net.isIP(host)) return isPrivateAddress(host)
  return host.includes(':')
}

const resolvePublicAddresses = (hostname) => new Promise((resolveAddresses, rejectAddresses) => {
  dns.lookup(hostname, { all: true, verbatim: true }, (error, addresses) => {
    if (error) rejectAddresses(error)
    else resolveAddresses(Array.isArray(addresses) ? addresses : [])
  })
})

const publicAddressesFor = async (hostname) => {
  if (net.isIP(hostname)) {
    if (isPrivateAddress(hostname)) throw new Error('Add-ons dürfen keine privaten oder lokalen Adressen aufrufen.')
    return [{ address: hostname, family: net.isIP(hostname) }]
  }
  let addresses
  try {
    addresses = await resolvePublicAddresses(hostname)
  } catch {
    throw new Error('Der Add-on-Host konnte nicht aufgelöst werden.')
  }
  if (!addresses.length || addresses.some((entry) => isPrivateAddress(entry.address))) {
    throw new Error('Add-ons dürfen keine privaten oder lokalen Adressen aufrufen.')
  }
  return addresses
}

/**
 * Outbound request on behalf of an add-on with the "network" permission. The
 * renderer already checked the host against the manifest; this side enforces
 * https, blocks private ranges, caps size/time and never forwards cookies.
 */
/** Same rule as the renderer's manifest check: exact host or `*.suffix`. */
const hostMatchesPattern = (hostname, pattern) => {
  const host = String(hostname).toLowerCase()
  const rule = pattern.toLowerCase()
  if (rule.startsWith('*.')) {
    const suffix = rule.slice(1)
    return host.endsWith(suffix) && host.length > suffix.length
  }
  return host === rule
}

const fetchForAddon = (rawUrl, rawInit, redirectsLeft = MAX_REDIRECTS) => new Promise((resolve, reject) => {
  let url
  try {
    url = new URL(String(rawUrl))
  } catch {
    reject(new Error('Ungültige URL.'))
    return
  }
  if (url.protocol !== 'https:' || url.username || url.password || isPrivateHost(url.hostname)) {
    reject(new Error('Add-ons dürfen nur öffentliche https-Adressen aufrufen.'))
    return
  }
  const init = rawInit && typeof rawInit === 'object' ? rawInit : {}
  // The manifest's networkHosts apply to every hop: a redirect may not leave them.
  if (Array.isArray(init.allowedHosts) && !init.allowedHosts.some((pattern) => typeof pattern === 'string' && hostMatchesPattern(url.hostname, pattern))) {
    reject(new Error(`${url.hostname} steht nicht in "networkHosts" des Add-ons.`))
    return
  }
  const method = NET_ALLOWED_METHODS.has(String(init.method || 'GET').toUpperCase()) ? String(init.method || 'GET').toUpperCase() : 'GET'
  const headers = { 'User-Agent': 'FaNotes-Addon', Accept: '*/*' }
  if (init.headers && typeof init.headers === 'object') {
    for (const [key, value] of Object.entries(init.headers).slice(0, 20)) {
      if (typeof value !== 'string' || !/^[A-Za-z0-9-]{1,64}$/u.test(key)) continue
      if (/^(cookie|host|origin|referer|content-length|transfer-encoding|connection)$/iu.test(key)) continue
      headers[key] = value.slice(0, 2000)
    }
  }
  const body = typeof init.body === 'string' && method !== 'GET' && method !== 'HEAD' ? init.body.slice(0, 2_000_000) : undefined
  if (body !== undefined) headers['Content-Length'] = String(Buffer.byteLength(body, 'utf8'))
  publicAddressesFor(url.hostname).then((pinned) => {
  const request = https.request(url, {
    method,
    headers,
    timeout: NET_TIMEOUT_MS,
    lookup: (_hostname, options, callback) => {
      const done = typeof options === 'function' ? options : callback
      if (typeof options === 'object' && options?.all) done(null, pinned)
      else done(null, pinned[0].address, pinned[0].family)
    },
  }, (response) => {
    const status = response.statusCode ?? 0
    if (status >= 300 && status < 400 && response.headers.location && redirectsLeft > 0 && (method === 'GET' || method === 'HEAD')) {
      response.resume()
      let next
      try {
        next = new URL(response.headers.location, url).toString()
      } catch {
        reject(new Error('Ungültige Weiterleitung.'))
        return
      }
      resolve(fetchForAddon(next, init, redirectsLeft - 1))
      return
    }
    const chunks = []
    let total = 0
    response.on('data', (chunk) => {
      total += chunk.length
      if (total > NET_MAX_BYTES) {
        request.destroy(new Error('Die Antwort ist größer als 5 MB.'))
        return
      }
      chunks.push(chunk)
    })
    response.on('end', () => {
      const picked = {}
      for (const name of NET_RESPONSE_HEADERS) {
        const value = response.headers[name]
        if (typeof value === 'string') picked[name] = value.slice(0, 2000)
      }
      resolve({ status, statusText: response.statusMessage || '', headers: picked, body: Buffer.concat(chunks).toString('utf8'), url: url.toString() })
    })
    response.on('error', reject)
  })
  request.on('timeout', () => request.destroy(new Error('Zeitüberschreitung bei der Anfrage.')))
  request.on('error', reject)
  if (body !== undefined) request.write(body)
  request.end()
  }).catch(reject)
})

const createAddonStore = (rootDir) => {
  const recordsFile = path.join(rootDir, 'addons.json')
  let queue = Promise.resolve()
  const serial = (task) => {
    const run = queue.then(task, task)
    queue = run.catch(() => undefined)
    return run
  }

  const ensureRoot = () => fsp.mkdir(rootDir, { recursive: true })

  const safeId = (id) => {
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) throw new Error('Ungültige Add-on-ID.')
    return id
  }

  const safeFile = (name) => {
    if (typeof name !== 'string' || !FILE_PATTERN.test(name) || name.includes('..')) throw new Error('Ungültiger Dateiname.')
    return name
  }

  const addonDir = (id) => path.join(rootDir, safeId(id))

  const writeAtomic = async (target, content) => {
    const temp = `${target}.${process.pid}.${Date.now()}.tmp`
    try {
      // Exclusive and O_NOFOLLOW: never write through something planted at the temporary name.
      const handle = await fsp.open(temp, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0), 0o600)
      try {
        await handle.writeFile(content, 'utf8')
        await handle.sync()
      } finally {
        await handle.close()
      }
      await fsp.rename(temp, target)
    } catch (error) {
      await fsp.rm(temp, { force: true }).catch(() => {})
      throw error
    }
  }

  const boundedRecord = (record) => {
    if (!record || typeof record !== 'object' || Array.isArray(record) || typeof record.id !== 'string') {
      throw new Error('Ungültiger Add-on-Eintrag.')
    }
    const state = { bytes: 0 }
    const visit = (value, depth) => {
      if (state.bytes > MAX_RECORD_BYTES) throw new Error('Der Add-on-Eintrag ist zu groß.')
      if (depth > 8) throw new Error('Ungültiger Add-on-Eintrag.')
      if (value == null || typeof value === 'boolean') {
        state.bytes += 8
        return
      }
      if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw new Error('Ungültiger Add-on-Eintrag.')
        state.bytes += 24
        return
      }
      if (typeof value === 'string') {
        state.bytes += Buffer.byteLength(value, 'utf8')
        if (state.bytes > MAX_RECORD_BYTES) throw new Error('Der Add-on-Eintrag ist zu groß.')
        return
      }
      if (Array.isArray(value)) {
        if (value.length > 400) throw new Error('Ungültiger Add-on-Eintrag.')
        for (const item of value) visit(item, depth + 1)
        return
      }
      if (typeof value === 'object') {
        const keys = Object.keys(value)
        if (keys.length > 80) throw new Error('Ungültiger Add-on-Eintrag.')
        for (const key of keys) {
          state.bytes += Buffer.byteLength(key, 'utf8')
          visit(value[key], depth + 1)
        }
        return
      }
      throw new Error('Ungültiger Add-on-Eintrag.')
    }
    visit(record, 0)
    return JSON.parse(JSON.stringify(record))
  }

  const readRecords = async () => {
    try {
      const info = await fsp.lstat(recordsFile)
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('addons.json ist ungültig.')
      if (info.size > MAX_RECORDS_FILE_BYTES) throw new Error('Die Add-on-Liste ist zu groß.')
      const parsed = JSON.parse(await fsp.readFile(recordsFile, 'utf8'))
      if (Array.isArray(parsed)) return parsed
      throw new SyntaxError('addons.json is not a list')
    } catch (error) {
      if (error && error.code === 'ENOENT') return []
      if (error instanceof SyntaxError) {
        // The next save replaces the file, so a damaged list is moved aside first (the add-on files stay on disk).
        console.warn('addons.json ist beschädigt und wird neu angelegt:', error?.message ?? error)
        const copy = `${recordsFile}.corrupt-${new Date().toISOString().replace(/[:.]/gu, '-')}`
        await fsp.rename(recordsFile, copy).catch(() => {})
        return []
      }
      throw error
    }
  }

  const writeRecords = async (records) => {
    await ensureRoot()
    const snapshot = JSON.stringify(records.slice(0, MAX_RECORDS), null, 2)
    if (Buffer.byteLength(snapshot, 'utf8') > MAX_RECORDS_FILE_BYTES) throw new Error('Die Add-on-Liste ist zu groß.')
    await writeAtomic(recordsFile, snapshot)
  }

  return {
    list: () => serial(readRecords),
    save: (record) => serial(async () => {
      const stored = boundedRecord(record)
      safeId(stored.id)
      const records = (await readRecords()).filter((item) => !item || item.id !== stored.id)
      records.push(stored)
      await writeRecords(records)
    }),
    remove: (id) => serial(async () => {
      const dir = addonDir(id)
      const records = (await readRecords()).filter((item) => !item || item.id !== id)
      await writeRecords(records)
      await fsp.rm(dir, { recursive: true, force: true })
      await fsp.rm(path.join(rootDir, `${id}.data.json`), { force: true })
    }),
    readFile: async (id, name) => {
      const target = path.join(addonDir(id), safeFile(name))
      try {
        return await fsp.readFile(target, 'utf8')
      } catch (error) {
        if (error && error.code === 'ENOENT') return null
        throw error
      }
    },
    writeFiles: (id, files) => serial(async () => {
      const dir = addonDir(id)
      if (!files || typeof files !== 'object') throw new Error('Keine Dateien übergeben.')
      await fsp.mkdir(dir, { recursive: true })
      for (const [name, content] of Object.entries(files)) {
        if (typeof content !== 'string') continue
        if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) throw new Error(`${name} ist größer als 2 MB.`)
        await writeAtomic(path.join(dir, safeFile(name)), content)
      }
    }),
    readData: async (id) => {
      try {
        return await fsp.readFile(path.join(rootDir, `${safeId(id)}.data.json`), 'utf8')
      } catch (error) {
        if (error && error.code === 'ENOENT') return null
        throw error
      }
    },
    writeData: (id, value) => serial(async () => {
      if (typeof value !== 'string') throw new Error('Add-on-Daten müssen ein String sein.')
      if (Buffer.byteLength(value, 'utf8') > MAX_DATA_BYTES) throw new Error('Der Add-on-Speicher ist auf 1 MB begrenzt.')
      await ensureRoot()
      await writeAtomic(path.join(rootDir, `${safeId(id)}.data.json`), value)
    }),
  }
}

const ADDON_IPC = Object.freeze({
  fetch: 'fanotes:addons-fetch',
  list: 'fanotes:addons-list',
  save: 'fanotes:addons-save',
  remove: 'fanotes:addons-remove',
  readFile: 'fanotes:addons-read-file',
  writeFiles: 'fanotes:addons-write-files',
  readData: 'fanotes:addons-read-data',
  writeData: 'fanotes:addons-write-data',
  netFetch: 'fanotes:addons-net-fetch',
})

/** Registers the add-on IPC surface; `handle` is main.cjs' trusted-sender wrapper. */
const registerAddonIpc = (handle, store) => {
  handle(ADDON_IPC.fetch, (_event, url) => fetchAddonText(url))
  handle(ADDON_IPC.list, () => store.list())
  handle(ADDON_IPC.save, (_event, record) => store.save(record))
  handle(ADDON_IPC.remove, (_event, id) => store.remove(id))
  handle(ADDON_IPC.readFile, (_event, id, name) => store.readFile(id, name))
  handle(ADDON_IPC.writeFiles, (_event, id, files) => store.writeFiles(id, files))
  handle(ADDON_IPC.readData, (_event, id) => store.readData(id))
  handle(ADDON_IPC.writeData, (_event, id, value) => store.writeData(id, value))
  handle(ADDON_IPC.netFetch, (_event, url, init) => fetchForAddon(url, init))
}

module.exports = { ADDON_IPC, ALLOWED_HOSTS, MAX_DATA_BYTES, MAX_RECORD_BYTES, assertAllowedUrl, createAddonStore, fetchAddonText, fetchForAddon, hostMatchesPattern, isPrivateAddress, isPrivateHost, registerAddonIpc }

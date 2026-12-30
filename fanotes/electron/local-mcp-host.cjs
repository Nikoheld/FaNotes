'use strict'

// Main-process side of the local MCP server: runs the optional loopback HTTP
// transport while Settings → KI-Zugriff (MCP) has it switched on, and tells
// the settings page how a client can start the stdio server. No Electron
// import (the caller passes what it knows), so it is testable in plain Node.

const fs = require('node:fs')
const path = require('node:path')
const { createLocalMcpServer } = require('./local-mcp.cjs')
const { createHttpTransport, loadTokenStore, regenerateToken, saveTokenStore } = require('./local-mcp-transport.cjs')
const { normalizeExcluded } = require('./local-mcp-vault.cjs')

// Files a headless `ELECTRON_RUN_AS_NODE=1 <AppImage> <copy>/fanotes-mcp.cjs` start needs. An AppImage
// is a squashfs mount that only exists while the image runs, so the entry is copied next to the
// user data, where a client can point at it (and the path survives updates of the AppImage).
const MCP_RUNTIME_FILES = [
  'fanotes-mcp.cjs', 'local-mcp.cjs', 'local-mcp-transport.cjs', 'local-mcp-vault.cjs', 'local-mcp-host.cjs',
  'german-search.cjs', 'fs-retry.cjs', 'exclusion-list.cjs', 'note-companions.cjs', 'famd.cjs', 'famd-owner.cjs', 'famdOwner.mjs', 'famdOwners.mjs', 'famdV2.mjs', 'famdPack.mjs', 'noteAnnotation.mjs', 'officeSource.mjs',
  // .fanote archives: read, and written with their version history.
  'fanote-layout.cjs', 'fanote-store.cjs', 'fanote-core.bundle.cjs', 'exclusive-publish.cjs', 'replace-read.cjs', 'replace-read-worker.cjs', 'fanote-history.cjs', 'fanote-zip-pool.cjs', 'fanote-zip-worker.cjs', 'bitmap-png.cjs',
  // Every change keeps the version before it; linked folders are found like in the app.
  'note-history.cjs', 'noteHistoryPolicy.mjs', 'folder-guard.cjs', 'entry-presence.cjs', 'folder-locations.cjs', 'entry-names.cjs', 'windowsNames.mjs',
]

/** Copies the stdio server files to `<userData>/mcp`; returns the entry path, or '' when that failed. */
const syncMcpRuntime = (userData, sourceDir = __dirname) => {
  const target = path.join(userData, 'mcp')
  try {
    fs.mkdirSync(target, { recursive: true })
    for (const name of MCP_RUNTIME_FILES) {
      const from = path.join(sourceDir, name)
      const to = path.join(target, name)
      const data = fs.readFileSync(from)
      let same = false
      try { same = data.equals(fs.readFileSync(to)) } catch { same = false }
      if (same) continue
      // A client may start the copy at any moment: it never finds half a file.
      const temporary = `${to}.${process.pid}.tmp`
      fs.writeFileSync(temporary, data)
      fs.renameSync(temporary, to)
    }
    return path.join(target, 'fanotes-mcp.cjs')
  } catch {
    return ''
  }
}

/** `ready` settles what an earlier run of the app left half written; no request sees the vault before it. */
const createLocalMcpHost = ({ userData, getState, ready = async () => {}, packaged = false, execPath = process.execPath, appImage = '', version }) => {
  const server = createLocalMcpServer({
    version,
    context: async () => {
      await ready()
      const state = getState()
      return {
        enabled: state.settings.mcpEnabled === true && Boolean(state.vaultPath),
        writeAccess: state.settings.mcpWriteAccess === true,
        vaultPath: state.vaultPath ?? '',
        folders: state.folders,
        excludedFolders: normalizeExcluded(state.settings.mcpExcludedFolders, state.vaultPath),
        newNotes: state.newNotes ? await state.newNotes() : null,
      }
    },
  })
  let transport = null
  let running = null
  let starting = Promise.resolve()
  let lastError = ''

  const stop = async () => {
    const current = transport
    transport = null
    running = null
    if (current) await current.close()
  }

  const start = async () => {
    const store = loadTokenStore(userData)
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const candidate = createHttpTransport({ server, getToken: () => loadTokenStore(userData).token, port: attempt === 0 ? store.port : 0 })
      try {
        const port = await candidate.listen()
        if (port !== store.port) saveTokenStore(userData, { ...loadTokenStore(userData), port })
        transport = candidate
        running = port
        lastError = ''
        return
      } catch (error) {
        await candidate.close()
        lastError = error?.code === 'EADDRINUSE' ? 'port busy' : 'could not start'
      }
    }
  }

  /** Starts or stops the HTTP transport to match the settings. Serialised. */
  const apply = (settings) => {
    const wanted = settings.mcpEnabled === true && settings.mcpHttpEnabled === true
    starting = starting.catch(() => {}).then(async () => {
      if (wanted && !transport) await start()
      else if (!wanted && transport) await stop()
    })
    return starting
  }

  /** After an update, brings the copy an AI program starts up to this version. Makes no copy where there is none. */
  const refreshRuntime = () => {
    if (appImage && fs.existsSync(path.join(userData, 'mcp', 'fanotes-mcp.cjs'))) syncMcpRuntime(userData)
  }

  const info = () => {
    const store = loadTokenStore(userData)
    let entry = path.join(__dirname, 'fanotes-mcp.cjs')
    let copied = false
    if (appImage) {
      const copy = syncMcpRuntime(userData)
      if (copy) { entry = copy; copied = true }
    }
    return {
      httpRunning: running !== null,
      httpUrl: `http://127.0.0.1:${running ?? store.port}/mcp`,
      // The token itself never leaves the main process through info(); see revealToken().
      httpTokenHint: store.token ? `${store.token.slice(0, 6)}… (${store.token.length})` : '',
      httpError: lastError,
      stdio: {
        packaged,
        appImage,
        execPath,
        entryPath: entry,
        copied,
        platform: process.platform,
        userData,
      },
    }
  }

  const regenerate = () => { regenerateToken(userData); return info() }

  /** One-shot reveal for an explicit "show / copy token" action. */
  const revealToken = () => ({ token: loadTokenStore(userData).token })

  return { apply, info, refreshRuntime, regenerate, revealToken, stop }
}

module.exports = { createLocalMcpHost, syncMcpRuntime, MCP_RUNTIME_FILES }

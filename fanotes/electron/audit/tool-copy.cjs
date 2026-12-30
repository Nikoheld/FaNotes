'use strict'

// An AppImage is a disk that is only there while the app runs, so its audit tool is copied into the profile, where an
// agent can start it at any time (as local-mcp-host.cjs does for the MCP server). The copy says which version it is; one
// of another version gets no permission (session.cjs), and the app renews it.

const { createHash } = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { auditFolder } = require('./pseudonyms.cjs')
const { LIST, collect } = require('./own-words.cjs')

/** Everything fanotes-audit.cjs loads, below `electron/`. access.test.cjs compares it with what the files ask for. */
const TOOL_FILES = Object.freeze([
  'audit/access-log.cjs', 'audit/core.cjs', 'audit/fanotes-audit.cjs', 'audit/figures.cjs', 'audit/host.cjs', 'audit/journal.cjs', 'audit/kept.cjs', 'audit/live-client.cjs', 'audit/live-tools.cjs', 'audit/live-wire.cjs', 'audit/metrics.cjs', 'audit/old-files-tools.cjs', 'audit/own-words.cjs', 'audit/past.cjs', 'audit/permission.cjs', 'audit/pseudonyms.cjs',
  'audit/reader.cjs', 'audit/readonly.cjs', 'audit/redact.cjs', 'audit/report-tools.cjs', 'audit/rules.bundle.cjs', 'audit/runner.cjs', 'audit/session.cjs', 'audit/settings-classes.cjs', 'audit/tablet.cjs', 'audit/tools.cjs', 'audit/vault-audit.cjs',
  'audit/readers/conversions.cjs', 'audit/readers/journal.cjs', 'audit/readers/profile.cjs', 'audit/readers/vault.cjs',
  'diagnostics.cjs', 'entry-names.cjs', 'entry-presence.cjs', 'exclusion-list.cjs', 'exclusive-publish.cjs', 'famd-owner.cjs', 'famd.cjs', 'famdOwner.mjs', 'famdOwners.mjs', 'famdPack.mjs', 'famdV2.mjs', 'fanote-aliases.cjs', 'fanote-companion.cjs', 'fanote-core.bundle.cjs', 'fanote-history.cjs', 'fanote-import.cjs', 'fanote-layout.cjs', 'fanote-store.cjs', 'fanote-zip-pool.cjs',
  'folder-guard.cjs', 'folder-locations.cjs', 'fs-retry.cjs', 'german-search.cjs', 'ink-arrival.cjs', 'inkStrokeMatch.mjs', 'local-mcp.cjs', 'local-mcp-transport.cjs', 'local-mcp-vault.cjs', 'main-lag.cjs', 'note-companions.cjs', 'note-history.cjs', 'noteAnnotation.mjs', 'noteHistoryPolicy.mjs',
  'officeSource.mjs', 'pen-bindings.cjs', 'replace-read-worker.cjs', 'replace-read.cjs', 'settings-sanitize.cjs', 'share-source.cjs', 'tablet-buttons.cjs', 'windowsNames.mjs',
])

const toolFolder = (userData) => path.join(auditFolder(userData), 'tool')

const fileOf = (target, name) => path.join(target, 'electron', ...name.split('/'))
const COPIED = Object.freeze([...TOOL_FILES, `audit/${LIST}`])
/** One checksum over the whole copy; '' when a file is missing. */
const sumOf = (target) => {
  const hash = createHash('sha256')
  try { for (const name of COPIED) hash.update(`${name}\0`).update(fs.readFileSync(fileOf(target, name))) } catch { return '' }
  return hash.digest('hex')
}

/**
 * Path of the copied entry; '' when there is no whole copy of this version and none could be made. Looks at every byte
 * (3 ms): a copy that a crash or a full disk damaged is made again.
 */
function copyTool(userData, version, source = path.join(__dirname, '..')) {
  const target = toolFolder(userData)
  const stamp = path.join(target, 'package.json')
  const entry = fileOf(target, 'audit/fanotes-audit.cjs')
  const stampOf = (sum) => `${JSON.stringify({ name: 'fanotes-audit', version, private: true, sum })}\n`
  try {
    const sum = sumOf(target)
    if (sum && fs.readFileSync(stamp, 'utf8') === stampOf(sum)) return entry
  } catch { /* none yet */ }
  try {
    // The version goes last: a copy that was cut short has none.
    fs.rmSync(stamp, { force: true })
    const write = (name, data) => {
      const file = fileOf(target, name)
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      fs.writeFileSync(file, data, { mode: 0o600 })
    }
    for (const name of TOOL_FILES) write(name, fs.readFileSync(path.join(source, ...name.split('/'))))
    write(`audit/${LIST}`, JSON.stringify([...collect(source)]))
    fs.writeFileSync(stamp, stampOf(sumOf(target)), { mode: 0o600 })
    return entry
  } catch { return '' }
}

module.exports = { TOOL_FILES, copyTool, toolFolder }

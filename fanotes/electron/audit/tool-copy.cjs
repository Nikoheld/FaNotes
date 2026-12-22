'use strict'

// An AppImage is a disk that is only there while the app runs, so its audit tool is copied into the profile, where an
// agent can start it at any time (as local-mcp-host.cjs does for the MCP server). The copy says which version it is; one
// of another version gets no permission (session.cjs), and the app renews it.

const fs = require('node:fs')
const path = require('node:path')
const { auditFolder } = require('./pseudonyms.cjs')
const { LIST, collect } = require('./own-words.cjs')

/** Everything fanotes-audit.cjs loads, below `electron/`. access.test.cjs compares it with what the files ask for. */
const TOOL_FILES = Object.freeze([
  'audit/access-log.cjs', 'audit/core.cjs', 'audit/fanotes-audit.cjs', 'audit/figures.cjs', 'audit/host.cjs', 'audit/journal.cjs', 'audit/metrics.cjs', 'audit/own-words.cjs', 'audit/permission.cjs', 'audit/pseudonyms.cjs',
  'audit/reader.cjs', 'audit/readonly.cjs', 'audit/redact.cjs', 'audit/rules.bundle.cjs', 'audit/runner.cjs', 'audit/session.cjs', 'audit/settings-classes.cjs', 'audit/tools.cjs', 'audit/vault-audit.cjs',
  'audit/readers/conversions.cjs', 'audit/readers/journal.cjs', 'audit/readers/profile.cjs', 'audit/readers/vault.cjs',
  'diagnostics.cjs', 'entry-names.cjs', 'exclusion-list.cjs', 'exclusive-publish.cjs', 'famd.cjs', 'famdPack.mjs', 'famdV2.mjs', 'fanote-companion.cjs', 'fanote-core.bundle.cjs', 'fanote-import.cjs', 'fanote-layout.cjs', 'fanote-store.cjs',
  'folder-locations.cjs', 'fs-retry.cjs', 'german-search.cjs', 'local-mcp.cjs', 'local-mcp-transport.cjs', 'local-mcp-vault.cjs', 'main-lag.cjs', 'note-companions.cjs', 'note-history.cjs', 'noteAnnotation.mjs', 'noteHistoryPolicy.mjs',
  'officeSource.mjs', 'pen-bindings.cjs', 'settings-sanitize.cjs', 'tablet-buttons.cjs',
])

const toolFolder = (userData) => path.join(auditFolder(userData), 'tool')

/** Path of the copied entry; '' when there is no copy of this version and none could be made. */
function copyTool(userData, version, source = path.join(__dirname, '..')) {
  const target = toolFolder(userData)
  const stamp = path.join(target, 'package.json')
  const entry = path.join(target, 'electron', 'audit', 'fanotes-audit.cjs')
  const wanted = `${JSON.stringify({ name: 'fanotes-audit', version, private: true })}\n`
  try { if (fs.readFileSync(stamp, 'utf8') === wanted && fs.existsSync(entry)) return entry } catch { /* none yet */ }
  try {
    // The version goes last: a copy that was cut short has none.
    fs.rmSync(stamp, { force: true })
    for (const name of TOOL_FILES) {
      const file = path.join(target, 'electron', ...name.split('/'))
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
      fs.writeFileSync(file, fs.readFileSync(path.join(source, ...name.split('/'))), { mode: 0o600 })
    }
    fs.writeFileSync(path.join(target, 'electron', 'audit', LIST), JSON.stringify([...collect(source)]), { mode: 0o600 })
    fs.writeFileSync(stamp, wanted, { mode: 0o600 })
    return entry
  } catch { return '' }
}

module.exports = { TOOL_FILES, copyTool, toolFolder }

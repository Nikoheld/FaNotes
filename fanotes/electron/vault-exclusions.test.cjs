'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { applyFor, recordFor } = require('./vault-exclusions.cjs')

const root = '/srv/vault-x'
const stored = recordFor({}, root, { syncExcludedFolders: 'Privat', mcpExcludedFolders: 'Geheim' })

test('a read without a vault blanks the lists but the map keeps them for the vault chosen next', () => {
  const blanked = applyFor(stored, null, { syncExcludedFolders: 'old' })
  assert.equal(blanked.syncExcludedFolders, '')
  // A config write for no vault must leave the map alone.
  assert.deepEqual(recordFor(stored, null, blanked), stored)
  // Writing the blanked lists under the vault would delete its entry: the lists must be re-applied first.
  assert.deepEqual(recordFor(stored, root, blanked), {})
  const restored = applyFor(stored, root, blanked)
  assert.equal(restored.syncExcludedFolders, 'Privat')
  assert.equal(restored.mcpExcludedFolders, 'Geheim')
  assert.deepEqual(recordFor(stored, root, restored), stored)
})

// main.cjs cannot be loaded without Electron, so the two call sites that decide the outcome are checked as source.
const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8')

test('persistConfig records the lists for the requested vault, not for the last-known fallback written to disk', () => {
  const body = main.slice(main.indexOf('async function persistConfig('))
  const record = body.indexOf('vaultExclusionLists.recordFor(vaultExclusions, vaultPath, settings)')
  const fallback = body.indexOf('vaultPath = vaultRecovery.vaultPathForDisk(vaultPath, lastKnownVaultPath)')
  assert.ok(record > 0 && fallback > 0 && record < fallback)
})

test('the first vault chosen on start gets its stored exclusion lists before the config is written', () => {
  const body = main.slice(main.indexOf('const selectInitialVault = singleFlight('))
  const apply = body.indexOf('vaultExclusionLists.applyFor(vaultExclusions, preparedVault.vaultPath, currentSettings)')
  const persist = body.indexOf('await persistConfig({')
  assert.ok(apply > 0 && persist > 0 && apply < persist)
})

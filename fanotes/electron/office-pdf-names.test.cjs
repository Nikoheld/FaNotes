'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { legacyOfficePdfNameTaken, officePdfDiscardTargets } = require('./office-pdf-names.cjs')
const { stemGroupTaken } = require('./note-companions.cjs')
const { companionNotePath } = require('./famd.cjs')

test('a legacy candidate is skipped when an archive with the same logical path exists', () => {
  assert.equal(legacyOfficePdfNameTaken('X.pdf', new Set(['x.fanote']), stemGroupTaken), true)
  assert.equal(legacyOfficePdfNameTaken('Ä.pdf', new Set(['ä.fanote']), stemGroupTaken), true)
  assert.equal(legacyOfficePdfNameTaken('Ä.pdf', new Set(['ä.fanote'.normalize('NFC')]), stemGroupTaken), true)
  assert.equal(legacyOfficePdfNameTaken('X.pdf', new Set(['y.fanote']), stemGroupTaken), false)
  assert.equal(legacyOfficePdfNameTaken('X.pdf', new Set(['x.famd']), stemGroupTaken), true)
  assert.equal(legacyOfficePdfNameTaken('X.pdf', new Set(['x.pdf']), stemGroupTaken), true)
  assert.equal(legacyOfficePdfNameTaken('X.pdf', new Set(), stemGroupTaken), false)
})

test('discard targets of a legacy entry never include the same-stem archive', () => {
  const targets = officePdfDiscardTargets('d/X.pdf', { companionPath: companionNotePath })
  assert.deepEqual(targets, ['d/X.pdf', 'd/X.famd'])
  assert.ok(!targets.includes('d/X.fanote'))
})

test('discard targets of an archive entry include the archive first', () => {
  const targets = officePdfDiscardTargets('d/X.pdf', { archive: true, companionPath: companionNotePath })
  assert.deepEqual(targets, ['d/X.fanote', 'd/X.pdf', 'd/X.famd'])
})

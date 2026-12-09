'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const { importedNoteIn, safeSegment } = require('./onenote-importer.cjs')

test('a page whose title has an inner "..." is still recognised as imported', () => {
  const vault = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-onenote-idx-')))
  try {
    const title = safeSegment('Wait... what happened')
    assert.equal(title, 'Wait... what happened')
    fs.mkdirSync(path.join(vault, 'Section'))
    fs.writeFileSync(path.join(vault, 'Section', `${title}.md`), '# x')
    const entry = { path: `Section/${title}.md`, paths: [`Section/${title}.md`] }
    const destination = { physical: vault, logical: '' }
    assert.equal(importedNoteIn(entry, destination, vault), `Section/${title}.md`)
  } finally {
    fs.rmSync(vault, { recursive: true, force: true })
  }
})

test('an index entry that climbs out of the vault is still ignored', () => {
  const vault = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-onenote-idx-')))
  try {
    fs.writeFileSync(path.join(vault, 'a.md'), '# a')
    const destination = { physical: vault, logical: '' }
    assert.equal(importedNoteIn({ path: 'x/../a.md' }, destination, vault), null)
    assert.equal(importedNoteIn({ path: '../a.md' }, destination, vault), null)
  } finally {
    fs.rmSync(vault, { recursive: true, force: true })
  }
})

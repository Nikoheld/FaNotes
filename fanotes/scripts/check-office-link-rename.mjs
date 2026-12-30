// A converted Office PDF note stays linked to its .docx/.pptx when either one is renamed.
// The link is the recorded source path (older versions) plus, since this change, a content hash
// of the source; lookup falls back to size + mtime / hash when the recorded file is gone.
// Run: node scripts/check-office-link-rename.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { officeSourceMatches, officeSourceNeedsHash, parseOfficeSource } from '../electron/officeSource.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const hashA = 'a'.repeat(64)
const hashB = 'b'.repeat(64)
const base = { path: 'Klasse/Aufsatz.docx', size: 5000, mtimeMs: 1_700_000_000_000, engine: 'builtin' }

// Format: the hash is additive, a bad one is dropped, an old record (no hash) still parses.
assert.deepEqual(parseOfficeSource(base), base)
assert.equal(parseOfficeSource({ ...base, sha256: hashA }).sha256, hashA)
assert.equal('sha256' in parseOfficeSource({ ...base, sha256: 'xyz' }), false)
assert.equal(parseOfficeSource({ ...base, sha256: hashA, unknownFutureField: 1 }).unknownFutureField, undefined)

// Old name-based behaviour is unchanged.
assert.equal(officeSourceMatches(base, 'Klasse/Aufsatz.docx', true), true)
assert.equal(officeSourceMatches(base, 'Klasse2/Aufsatz.docx', false), true, 'folder renamed')
assert.equal(officeSourceMatches(base, 'Klasse2/Aufsatz.docx', true), false, 'recorded file still exists: another document')
assert.equal(officeSourceMatches(base, 'Klasse/Anderes.docx', false), false, 'no current info: unrelated name does not match')

// The .docx was renamed outside the app (recorded path gone): same size and mtime is the same file.
const same = { size: 5000, mtimeMs: 1_700_000_000_000 }
assert.equal(officeSourceMatches(base, 'Klasse/Essay.docx', false, same), true, 'renamed docx, size + mtime')
assert.equal(officeSourceMatches(base, 'Klasse/Essay.docx', false, { ...same, mtimeMs: same.mtimeMs + 1500 }), true, 'two-second mtime rounding')
assert.equal(officeSourceMatches(base, 'Klasse/Essay.docx', false, { ...same, mtimeMs: same.mtimeMs + 60_000 }), false, 'edited since')
assert.equal(officeSourceMatches(base, 'Klasse/Essay.docx', false, { ...same, size: 5001 }), false)
assert.equal(officeSourceMatches(base, 'Klasse/Essay.docx', true, same), false, 'recorded file still there: another document')
// With a hash the content decides, even when the mtime changed (a copy tool touched it).
const hashed = { ...base, sha256: hashA }
assert.equal(officeSourceMatches(hashed, 'Essay.docx', false, { ...same, mtimeMs: 1, sha256: hashA }), true)
assert.equal(officeSourceMatches(hashed, 'Essay.docx', false, { ...same, sha256: hashB }), false)
assert.equal(officeSourceMatches(hashed, 'Essay.docx', false, same), true, 'hash not computed: size + mtime')
assert.equal(officeSourceNeedsHash(hashed, same), true)
assert.equal(officeSourceNeedsHash(hashed, { ...same, size: 1 }), false)
assert.equal(officeSourceNeedsHash(base, same), false, 'old record has no hash')

// Wiring in the main process.
const main = readFileSync(join(root, 'electron/main.cjs'), 'utf8')
const find = main.slice(main.indexOf('async function findLinkedOfficePdf('), main.indexOf('async function retargetOfficeLinks('))
assert.match(find, /officePdfName\(stem, format, index\)/u, 'the name-based match stays as the first lookup')
assert.match(find, /readdir\(target\)/u, 'same-folder fallback')
assert.match(find, /officeSourceMatches\(source, sharedEntryPath\(relativePath\), recordedExists\.get\(source\.path\), current/u)
assert.match(find, /officeSourceNeedsHash\(/u)
assert.match(find, /mutateFamdCompanion\(best\.pdfPath/u, 'a link found by content is healed')
const importBlock = main.slice(main.indexOf('async function importOfficeDocument('), main.indexOf('handle(IPC.importOfficeDocument'))
assert.match(importBlock, /sha256 = crypto\.createHash\('sha256'\)/u)
assert.match(importBlock, /\.\.\.\(sha256 \? \{ sha256 \} : \{\}\)/u)
// The notice stays mounted across note switches: a late answer for the previous note must not be shown.
const notice = readFileSync(join(root, 'src/components/OfficeSourceNotice.tsx'), 'utf8')
assert.match(notice, /if \(pathRef\.current === asked\) setStatus\(next\)/u, 'refresh ignores an answer for another note')
assert.match(notice, /pathRef\.current === asked\) setStatus\(null\)/u, 'refresh ignores an error for another note')

console.log('office-link-rename ok')

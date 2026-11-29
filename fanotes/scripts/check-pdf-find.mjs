// Unit checks for the PDF find bar's pure helpers (pattern validation, regex replacement, replace-all over text boxes).
import assert from 'node:assert/strict'
import { compilePdfFind, pdfReplaceAllInFields, pdfReplacementAt, pdfFindRanges, replaceInText } from '../src/lib/pdfFind.ts'

const query = (extra) => ({ search: '', replace: '', caseSensitive: false, wholeWord: false, regexp: false, ...extra })
const replaceFirstAll = (text, q) => {
  const pattern = compilePdfFind(q)
  return replaceInText(text, pdfFindRanges(text, pattern, 999), (_m, range) => pdfReplacementAt(text, range, pattern, q))
}

// N1-E3: whole word must not make an invalid regular expression valid.
assert.equal(compilePdfFind(query({ search: 'a)(b', regexp: true, wholeWord: true })), 'invalid')
assert.equal(compilePdfFind(query({ search: 'a)(b', regexp: true })), 'invalid')
assert.ok(compilePdfFind(query({ search: 'a|b', regexp: true, wholeWord: true })) instanceof RegExp)
assert.ok(compilePdfFind(query({ search: 'a)(b', wholeWord: true })) instanceof RegExp, 'plain text is escaped')

// N1-E2: the pattern is evaluated in the context of the whole text.
assert.equal(replaceFirstAll('foo bar bar', query({ search: '(?<=foo )bar', replace: 'X', regexp: true })), 'foo X bar')
assert.equal(replaceFirstAll('bar bar', query({ search: '^bar', replace: 'X', regexp: true })), 'X bar')
assert.equal(replaceFirstAll('bar bar', query({ search: 'bar$', replace: 'X', regexp: true })), 'bar X')
assert.equal(replaceFirstAll('foobar foobaz', query({ search: 'foo(?=baz)', replace: 'X', regexp: true })), 'foobar Xbaz')
assert.equal(replaceFirstAll('a1 b2', query({ search: '([a-z])(\\d)', replace: '$2$1', regexp: true })), '1a 2b')
assert.equal(replaceFirstAll('Hello hello', query({ search: 'hello', replace: 'x.y' })), 'x.y x.y')
assert.equal(replaceFirstAll('cat concat', query({ search: 'cat', replace: 'dog', regexp: true, wholeWord: true })), 'dog concat')

// N1-E1: replace-all reaches every text box, whatever page it is on and however far a scan has come.
const fields = [
  { id: 'a', page: 1, text: 'one two', x: 0, y: 0 },
  { id: 'b', page: 40, text: 'two two', x: 0, y: 0 },
  { id: 'c', page: 80, text: 'nothing', x: 0, y: 0 },
]
const q = query({ search: 'two', replace: '2' })
assert.deepEqual(pdfReplaceAllInFields(compilePdfFind(q), fields, q), [{ id: 'a', text: 'one 2' }, { id: 'b', text: '2 2' }])
console.log('pdf-find: unit checks passed')

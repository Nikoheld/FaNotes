'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const { parseSubjectBooks, sanitizeSubjectBook } = require('./subject-book.cjs')

test('subject and book paths never keep a leading slash, even behind whitespace', () => {
  const book = sanitizeSubjectBook({ subjectPath: ' / /Mathe/ ', bookPath: '\t//Bücher/Mathe.pdf', lastPage: 3 })
  assert.deepEqual(book, { subjectPath: 'Mathe', bookPath: 'Bücher/Mathe.pdf', lastPage: 3 })
})

test('traversal, notes as subjects and non-PDF books are refused', () => {
  assert.equal(sanitizeSubjectBook({ subjectPath: '../x', bookPath: 'a.pdf' }), null)
  assert.equal(sanitizeSubjectBook({ subjectPath: 'a.md', bookPath: 'a.pdf' }), null)
  assert.equal(sanitizeSubjectBook({ subjectPath: 'a', bookPath: 'a.txt' }), null)
  assert.equal(sanitizeSubjectBook({ subjectPath: 'a', bookPath: 'a.pdf', lastPage: -4 }).lastPage, 1)
})

test('one book per subject, at most 200 books', () => {
  assert.equal(parseSubjectBooks([
    { subjectPath: 'a', bookPath: '1.pdf' },
    { subjectPath: 'a', bookPath: '2.pdf' },
  ]).length, 1)
  const many = Array.from({ length: 250 }, (_, index) => ({ subjectPath: `s${index}`, bookPath: 'b.pdf' }))
  assert.equal(parseSubjectBooks(many).length, 200)
})

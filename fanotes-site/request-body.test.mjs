import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import test from 'node:test'
import { readJsonBody } from './request-body.mjs'

const fail = (status, message) => { throw Object.assign(new Error(message), { status }) }
const req = (text, headers = {}) => Object.assign(Readable.from(text === null ? [] : [Buffer.from(text)]), { headers })
const status = (promise) => promise.then(() => null, (error) => error.status)

test('parses JSON, and answers an empty body with the empty value or a 400', async () => {
  assert.deepEqual(await readJsonBody(req('{"a":1}'), { maxBytes: 100, fail }), { a: 1 })
  assert.deepEqual(await readJsonBody(req(null), { maxBytes: 100, fail, emptyValue: {} }), {})
  assert.equal(await status(readJsonBody(req(null), { maxBytes: 100, fail })), 400)
  assert.equal(await status(readJsonBody(req('{oops'), { maxBytes: 100, fail })), 400)
})

test('refuses a declared or actual size above the limit', async () => {
  assert.equal(await status(readJsonBody(req('{}', { 'content-length': '5000' }), { maxBytes: 100, fail })), 413)
  assert.equal(await status(readJsonBody(req(`{"a":"${'x'.repeat(200)}"}`), { maxBytes: 100, fail })), 413)
})

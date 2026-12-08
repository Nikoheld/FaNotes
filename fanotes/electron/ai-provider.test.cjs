'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { cancelAiRequest, createRequestHooks } = require('./ai-provider.cjs')

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })

test('streamed text is throttled and the last text is delivered by finish()', async () => {
  const sent = []
  const hooks = createRequestHooks('req-1', (message) => sent.push(message))
  hooks.onText('a')
  hooks.onText('ab')
  hooks.onText('abc')
  hooks.finish()
  assert.equal(sent.at(-1).text, 'abc')
  assert.ok(sent.every((message) => message.requestId === 'req-1' && message.kind === 'text'))
})

test('a finished request sends nothing more, not even from a late stream callback', async () => {
  const sent = []
  const hooks = createRequestHooks('req-2', (message) => sent.push(message))
  hooks.onText('done')
  hooks.finish()
  const count = sent.length
  hooks.onText('late chunk')
  hooks.onStatus('retrying')
  await wait(150)
  assert.equal(sent.length, count, 'the renderer has already moved on from this request')
})

test('cancelling aborts the signal of a running request only', () => {
  const hooks = createRequestHooks('req-3', () => {})
  const other = createRequestHooks('req-4', () => {})
  assert.equal(cancelAiRequest('req-3'), true)
  assert.equal(hooks.signal.aborted, true)
  assert.equal(other.signal.aborted, false)
  assert.equal(cancelAiRequest('../bad id'), false)
  hooks.finish()
  other.finish()
  assert.equal(cancelAiRequest('req-3'), false, 'a finished request is no longer registered')
})

test('a new request with the same id aborts the older one', () => {
  const first = createRequestHooks('req-5', () => {})
  const second = createRequestHooks('req-5', () => {})
  assert.equal(first.signal.aborted, true)
  assert.equal(second.signal.aborted, false)
  first.finish()
  assert.equal(cancelAiRequest('req-5'), true, 'the finish of the old request must not unregister the new one')
  second.finish()
})

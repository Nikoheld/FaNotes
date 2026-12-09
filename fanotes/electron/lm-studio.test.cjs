'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const lm = require('./lm-studio.cjs')

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const recorder = (handler) => {
  const calls = []
  const fetchImpl = async (url, init) => { calls.push({ url: String(url), init }); return handler(String(url), init) }
  return { calls, fetchImpl }
}

test('only localhost and private LAN addresses without credentials or extra path are accepted', () => {
  assert.equal(lm.normalizeLmStudioBaseUrl('http://127.0.0.1:1234/'), 'http://127.0.0.1:1234')
  assert.equal(lm.normalizeLmStudioBaseUrl('http://localhost:1234/v1'), 'http://localhost:1234')
  assert.equal(lm.normalizeLmStudioBaseUrl('http://192.168.1.20:1234/api/v1/'), 'http://192.168.1.20:1234')
  for (const bad of ['https://example.com', 'http://user:pw@127.0.0.1:1234', 'http://127.0.0.1:1234/other', 'http://127.0.0.1:1234/?x=1', 'ftp://127.0.0.1', 'nonsense', 5]) {
    assert.throws(() => lm.normalizeLmStudioBaseUrl(bad), Error, String(bad))
  }
  assert.equal(lm.cleanLmStudioToken(' abc '), 'abc')
  assert.throws(() => lm.cleanLmStudioToken('a\nb'))
})

test('the model list falls back from the native endpoint to the OpenAI one and sorts loaded models first', async () => {
  const { calls, fetchImpl } = recorder((url) => (url.endsWith('/api/v1/models')
    ? json({ error: 'nope' }, 404)
    : json({ data: [{ id: 'b-model' }, { id: 'a-model' }, { bad: true }] })))
  const models = await lm.listLmStudioModels('http://127.0.0.1:1234', 'tok', { fetchImpl })
  assert.deepEqual(models.map((model) => model.key), ['a-model', 'b-model'])
  assert.equal(calls.length, 2)
  assert.equal(calls[1].init.headers.Authorization, 'Bearer tok')
  assert.equal(calls[1].init.redirect, 'error', 'a redirect to another host is refused')
  const native = recorder(() => json({ models: [
    { type: 'llm', key: 'idle', display_name: 'Idle' },
    { type: 'llm', key: 'busy', display_name: 'Busy', loaded_instances: [{}] },
    { type: 'embedding', key: 'skip' },
  ] }))
  assert.deepEqual((await lm.listLmStudioModels('http://127.0.0.1:1234', '', { fetchImpl: native.fetchImpl })).map((model) => model.key), ['busy', 'idle'])
})

test('a response that is larger than the cap is cut off while it streams, not buffered whole', async () => {
  let pulled = 0
  const body = new ReadableStream({ pull(controller) { pulled += 1; controller.enqueue(new Uint8Array(1024 * 1024)) } })
  const fetchImpl = async () => new Response(body, { status: 200 })
  await assert.rejects(lm.lmStudioJson('http://127.0.0.1:1234', '/api/v1/models', { fetchImpl }), /unerwartet groß/u)
  assert.ok(pulled <= 12, `stopped reading after ${pulled} MiB`)
  const advertised = async () => new Response('{}', { status: 200, headers: { 'content-length': String(64 * 1024 * 1024) } })
  await assert.rejects(lm.lmStudioJson('http://127.0.0.1:1234', '/x', { fetchImpl: advertised }), /unerwartet groß/u)
})

test('errors keep their HTTP status and an unreachable server reads as such', async () => {
  const failing = recorder(() => json({ error: { message: 'model not loaded' } }, 500))
  await assert.rejects(lm.lmStudioJson('http://127.0.0.1:1234', '/x', { fetchImpl: failing.fetchImpl }), (error) => error.status === 500 && /model not loaded/u.test(error.message))
  const down = async () => { throw new TypeError('fetch failed') }
  await assert.rejects(lm.lmStudioJson('http://127.0.0.1:1234', '/x', { fetchImpl: down }), /nicht erreichbar/u)
  const notJson = recorder(() => new Response('<html>', { status: 200 }))
  await assert.rejects(lm.lmStudioJson('http://127.0.0.1:1234', '/x', { fetchImpl: notJson.fetchImpl }), /keine gültige JSON/u)
})

const payload = (extra = {}) => ({ baseUrl: 'http://127.0.0.1:1234', model: 'm', markdown: '# Hallo', actions: ['spelling'], title: 'T', relativePath: 'T.md', ...extra })

test('the transform payload is validated', () => {
  assert.throws(() => lm.validateLmStudioTransformPayload(null))
  assert.throws(() => lm.validateLmStudioTransformPayload(payload({ model: '' })))
  assert.throws(() => lm.validateLmStudioTransformPayload(payload({ actions: [] })))
  assert.throws(() => lm.validateLmStudioTransformPayload(payload({ actions: ['spelling', 'bogus'] })))
  assert.throws(() => lm.validateLmStudioTransformPayload(payload({ actions: ['markImportant', 'spelling'] })))
  assert.throws(() => lm.validateLmStudioTransformPayload(payload({ actions: ['instruction'], instruction: '  ' })))
  assert.throws(() => lm.validateLmStudioTransformPayload(payload({ markdown: 'x'.repeat(1_600_000) })))
  assert.throws(() => lm.validateLmStudioTransformPayload(payload({ actions: ['spelling', 'spelling'] })), /ungültig/u)
  const ok = lm.validateLmStudioTransformPayload(payload({ vaultNotes: [{ title: ' A ', relativePath: 'a.md' }, { title: '', relativePath: 'b.md' }, 5] }))
  assert.deepEqual(ok.actions, ['spelling'])
  assert.deepEqual(ok.vaultNotes, [{ title: 'A', relativePath: 'a.md' }])
})

test('transform uses the chat endpoint, falls back on 404 and unwraps think blocks and code fences', async () => {
  const provider = () => ({ isPdfImportantAction: () => false, PDF_IMPORTANT_SYSTEM: 'x' })
  const first = recorder(() => json({ output: [{ type: 'message', content: '<think>hm</think>\n```markdown\n# Fertig\n```' }], stats: { input_tokens: 3, total_output_tokens: 4, tokens_per_second: 5 } }))
  const done = await lm.transformWithLmStudio(payload(), { fetchImpl: first.fetchImpl, loadAiProvider: provider })
  assert.equal(done.markdown, '# Fertig')
  assert.deepEqual(done.stats, { inputTokens: 3, outputTokens: 4, tokensPerSecond: 5 })
  assert.match(first.calls[0].url, /\/api\/v1\/chat$/u)
  const fallback = recorder((url) => (url.endsWith('/api/v1/chat') ? json({}, 404) : json({ choices: [{ message: { content: 'Text' } }], usage: { prompt_tokens: 1, completion_tokens: 2 } })))
  const second = await lm.transformWithLmStudio(payload(), { fetchImpl: fallback.fetchImpl, loadAiProvider: provider })
  assert.equal(second.markdown, 'Text')
  assert.match(fallback.calls[1].url, /\/v1\/chat\/completions$/u)
  const empty = recorder(() => json({ output: [] }))
  await assert.rejects(lm.transformWithLmStudio(payload(), { fetchImpl: empty.fetchImpl, loadAiProvider: provider }), /keine Textantwort/u)
})

test('a reply cut off at the output cap is rejected instead of being offered as the whole note', async () => {
  const provider = () => ({ isPdfImportantAction: () => false, PDF_IMPORTANT_SYSTEM: 'x' })
  const nativeCut = recorder(() => json({ output: [{ type: 'message', content: '# Halb' }], stats: { stop_reason: 'maxPredictedTokensReached' } }))
  await assert.rejects(lm.transformWithLmStudio(payload(), { fetchImpl: nativeCut.fetchImpl, loadAiProvider: provider }), /abgeschnitten/u)
  const compatCut = recorder((url) => (url.endsWith('/api/v1/chat') ? json({}, 404) : json({ choices: [{ message: { content: '# Halb' }, finish_reason: 'length' }] })))
  await assert.rejects(lm.transformWithLmStudio(payload(), { fetchImpl: compatCut.fetchImpl, loadAiProvider: provider }), /abgeschnitten/u)
  const compatDone = recorder((url) => (url.endsWith('/api/v1/chat') ? json({}, 404) : json({ choices: [{ message: { content: '# Ganz' }, finish_reason: 'stop' }] })))
  assert.equal((await lm.transformWithLmStudio(payload(), { fetchImpl: compatDone.fetchImpl, loadAiProvider: provider })).markdown, '# Ganz')
})

test('marking important text sends the note as is, with the PDF system prompt and no temperature drift', async () => {
  const provider = () => ({ isPdfImportantAction: (actions) => actions.includes('markImportant'), PDF_IMPORTANT_SYSTEM: 'PDF-SYSTEM' })
  const { calls, fetchImpl } = recorder(() => json({ output: [{ type: 'message', content: 'ok' }] }))
  await lm.transformWithLmStudio(payload({ actions: ['markImportant'] }), { fetchImpl, loadAiProvider: provider })
  const body = JSON.parse(calls[0].init.body)
  assert.equal(body.input, '# Hallo')
  assert.equal(body.system_prompt, 'PDF-SYSTEM')
  assert.equal(body.temperature, 0.05)
  assert.equal(body.max_output_tokens, 4000)
})

// Provider interface checks against fake servers: model listing, streaming
// (SSE and NDJSON), reasoning removal, cancel, retry with backoff, precise
// errors, timeouts, context fitting and the English error catalog.
// Synthetic data only; the fake LM Studio listens on 127.0.0.1.

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { AiError, allAiErrorTexts } from '../electron/aiErrors.mjs'
import { createNdjsonParser, createSseParser, fitTextToTokens, stripReasoning, tidyLmStudioAddress, visibleStreamText } from '../electron/aiCommon.mjs'
import { CAPABILITIES, chat, clearModelCache, listModels, openAiVision, pickModel, testConnection } from '../electron/aiProviders.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const sse = (events) => events.map((event) => `data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`).join('')
const delta = (content, extra = {}) => ({ choices: [{ delta: { content, ...extra } }] })

// ---- pure helpers ----------------------------------------------------------
assert.equal(stripReasoning('<think>plan</think>\n\nAntwort'), 'Antwort')
assert.equal(stripReasoning('Vorn <think>a</think> mitte <thinking>b</thinking> hinten'), 'Vorn  mitte  hinten')
assert.equal(stripReasoning('Denken ohne Ende <think>...'), 'Denken ohne Ende')
assert.equal(stripReasoning('verbrauchter Anfang</think>Antwort'), 'Antwort')
assert.equal(visibleStreamText('<think>noch am Denken'), '')
assert.equal(visibleStreamText('Hallo <thi'), 'Hallo')
assert.equal(visibleStreamText('a < b'), 'a < b')
assert.equal(tidyLmStudioAddress('192.168.1.5:1234'), 'http://192.168.1.5:1234')
assert.equal(tidyLmStudioAddress('http://localhost:1234/v1/'), 'http://localhost:1234')
assert.equal(tidyLmStudioAddress('http://pc:1234/api/v1'), 'http://pc:1234')

const events = []
const parser = createSseParser((data) => events.push(data))
parser.push('data: {"a"'); parser.push(':1}\n\ndata: [DO'); parser.push('NE]\r\n\r\n'); parser.end()
assert.deepEqual(events, ['{"a":1}', '[DONE]'])
const lines = []
const nd = createNdjsonParser((value) => lines.push(value))
nd.push('{"a":1}\n{"b"'); nd.push(':2}\n'); nd.end()
assert.deepEqual(lines, [{ a: 1 }, { b: 2 }])

const fitted = fitTextToTokens('x'.repeat(30_000), 1000)
assert.equal(fitted.truncated, true)
assert.ok(fitted.text.length < 4000 && fitted.text.includes('gekürzt'))
assert.equal(fitTextToTokens('kurz', 1000).truncated, false)
assert.equal(fitTextToTokens('x'.repeat(30_000), null).truncated, false)

assert.deepEqual(pickModel([{ key: 'a', loaded: false }, { key: 'b', loaded: true }], 'gone'), { key: 'b', fallback: true })
assert.deepEqual(pickModel([{ key: 'a', loaded: false }], 'a'), { key: 'a', fallback: false })
assert.deepEqual(pickModel([], 'a'), { key: '', fallback: false })
for (const id of Object.keys(CAPABILITIES)) assert.equal(typeof CAPABILITIES[id].streaming, 'boolean')

// ---- fake LM Studio --------------------------------------------------------
const seen = []
let mode = 'ok'
let rateLimitHits = 0
const server = http.createServer(async (request, response) => {
  const chunks = []
  for await (const chunk of request) chunks.push(chunk)
  const raw = Buffer.concat(chunks).toString('utf8')
  const body = raw ? JSON.parse(raw) : null
  seen.push({ url: request.url, auth: request.headers.authorization, body })
  const json = (value, status = 200, headers = {}) => { const data = JSON.stringify(value); response.writeHead(status, { 'Content-Type': 'application/json', ...headers }); response.end(data) }
  if (request.url === '/api/v0/models') {
    if (mode === 'only-openai') return json({ error: 'Unexpected endpoint' }, 404)
    if (request.headers.authorization !== 'Bearer lm-secret-token' && mode === 'auth') return json({ error: { message: 'Invalid token' } }, 401)
    return json({ data: [
      { id: 'qwen-vl', type: 'vlm', state: 'loaded', max_context_length: 32768, loaded_context_length: 8192, publisher: 'qwen' },
      { id: 'llama-8b', type: 'llm', state: 'not-loaded', max_context_length: 131072 },
      { id: 'nomic-embed', type: 'embeddings', state: 'not-loaded' },
    ] })
  }
  if (request.url === '/api/v1/models') return json({ error: 'nope' }, 404)
  if (request.url === '/v1/models') return json({ data: [{ id: 'plain-model' }, { id: 'text-embedding-x' }] })
  if (request.url === '/v1/chat/completions') {
    if (mode === 'rate-limit' && rateLimitHits++ < 2) return json({ error: { message: 'Rate limit reached' } }, 429, { 'Retry-After': '0' })
    if (mode === 'quota') return json({ error: { message: 'You exceeded your current quota', code: 'insufficient_quota' } }, 429)
    if (mode === 'no-model') return json({ error: 'No models loaded. Please load a model.' }, 404)
    if (mode === 'context') return json({ error: { message: 'Trying to keep the first 5000 tokens when context overflows. However, the model is loaded with context length of only 4096 tokens' } }, 400)
    if (mode === 'vision') return json({ error: { message: 'Model does not support image input' } }, 400)
    if (mode === 'server') return json({ error: { message: 'boom' } }, 500)
    if (mode === 'hang') { response.writeHead(200, { 'Content-Type': 'text/event-stream' }); return }
    if (mode === 'slow') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      response.write(sse([delta('Anfang ')]))
      response.on('close', () => { seen.push({ url: 'closed-by-client' }) })
      return
    }
    if (mode === 'truncated') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      return response.end(sse([delta('# Teil'), { choices: [{ delta: {}, finish_reason: 'length' }] }, '[DONE]']))
    }
    if (mode === 'reasoning-only') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      return response.end(sse([{ choices: [{ delta: { reasoning_content: 'ich denke' } }] }, { choices: [{ delta: {}, finish_reason: 'length' }] }, '[DONE]']))
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    return response.end(sse([
      { choices: [{ delta: { reasoning_content: 'verborgen' } }] },
      delta('<thi'), delta('nk>geheim</th'), delta('ink>Hallo '), delta('Welt'),
      { choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 12, completion_tokens: 3 } },
      '[DONE]',
    ]))
  }
  return json({ error: { message: 'not found' } }, 404)
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const baseUrl = `http://127.0.0.1:${server.address().port}`
const lm = { provider: 'lmstudio', baseUrl, apiKey: '', model: 'qwen-vl' }
const messages = [{ role: 'system', content: 'Sei kurz.' }, { role: 'user', content: 'Hallo?' }]
const fast = { backoffMs: 1 }
const rejectsWith = async (promise, code) => {
  await assert.rejects(promise, (error) => { assert.ok(error instanceof AiError, String(error)); assert.equal(error.code, code, `${error.code}: ${error.detail}`); return true })
}

try {
  // Model listing: native list first, embeddings dropped, vision and context known.
  const models = await listModels(lm)
  assert.deepEqual(models.map((model) => model.key), ['qwen-vl', 'llama-8b'])
  assert.equal(models[0].vision, true)
  assert.equal(models[0].loaded, true)
  assert.equal(models[0].loadedContextLength, 8192)
  assert.equal(models[1].loaded, false)
  assert.equal(models[1].maxContextLength, 131072)

  const status = await testConnection(lm)
  assert.deepEqual([status.ok, status.state, status.modelCount, status.loadedCount], [true, 'ready', 2, 1])

  // Fallback to the OpenAI list when the native list is missing.
  mode = 'only-openai'
  assert.deepEqual((await listModels({ ...lm })).map((model) => model.key), ['plain-model'])
  mode = 'ok'

  // Token header and errors.
  mode = 'auth'
  const denied = await testConnection(lm)
  assert.deepEqual([denied.ok, denied.state, denied.code], [false, 'error', 'unauthorized'])
  assert.match(denied.message, /API-Token/u)
  assert.equal((await testConnection({ ...lm, apiKey: 'lm-secret-token' })).ok, true)
  assert.equal(seen.at(-1).auth, 'Bearer lm-secret-token')
  mode = 'ok'

  const down = await testConnection({ ...lm, baseUrl: 'http://127.0.0.1:9' })
  assert.deepEqual([down.ok, down.code], [false, 'unreachable'])
  assert.match(down.message, /LM Studio läuft nicht/u)

  // Streaming: visible text only, reasoning removed, usage read, progress callbacks.
  clearModelCache()
  const shown = []
  const states = []
  const result = await chat(lm, { messages, maxTokens: 100, temperature: 0.1 }, { onText: (text) => shown.push(text), onStatus: (state) => states.push(state) })
  assert.equal(result.text, 'Hallo Welt')
  assert.deepEqual(result.stats, { inputTokens: 12, outputTokens: 3 })
  assert.equal(result.truncated, false)
  assert.ok(shown.length >= 2 && shown.every((text) => !/think|geheim|verborgen/u.test(text)), `Zwischenstände: ${JSON.stringify(shown)}`)
  assert.equal(shown.at(-1), 'Hallo Welt')
  assert.ok(states.includes('generating'))
  const request = seen.filter((entry) => entry.url === '/v1/chat/completions').at(-1).body
  assert.equal(request.stream, true)
  assert.equal(request.max_tokens, 100)
  assert.equal(request.messages[0].role, 'system')

  // Images: sent to a vision model, refused up front for a model known to be text only.
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  await chat(lm, { messages: [{ role: 'user', content: 'Was steht hier?', images: [PNG] }] })
  assert.deepEqual(seen.filter((entry) => entry.url === '/v1/chat/completions').at(-1).body.messages[0].content[1], { type: 'image_url', image_url: { url: PNG } })
  const picture = { messages: [{ role: 'user', content: 'x', images: [PNG] }] }
  const chatCalls = () => seen.filter((entry) => entry.url === '/v1/chat/completions').length
  for (const cold of [false, true]) {
    // Also without a model list in memory: the list is asked for first, the picture never reaches a text-only model.
    if (cold) clearModelCache()
    else await listModels(lm)
    const sent = chatCalls()
    await rejectsWith(chat({ ...lm, model: 'llama-8b' }, picture), 'notVision')
    assert.equal(chatCalls(), sent, 'nothing is sent to a model that cannot read pictures')
  }
  await rejectsWith(chat(lm, { messages: [{ role: 'user', content: 'x', images: ['data:text/plain;base64,AA=='] }] }), 'badImage')

  // Retry with backoff on 429, then success; the retry is announced.
  mode = 'rate-limit'
  rateLimitHits = 0
  const retries = []
  assert.equal((await chat(lm, { messages }, { onStatus: (state) => retries.push(state) }, fast)).text, 'Hallo Welt')
  assert.equal(rateLimitHits, 3)
  assert.equal(retries.filter((state) => state === 'retrying').length, 2)

  // Errors that must not be retried, and their codes.
  const before = () => seen.filter((entry) => entry.url === '/v1/chat/completions').length
  for (const [failure, code] of [['quota', 'noCredit'], ['no-model', 'noModel'], ['context', 'contextTooLong']]) {
    mode = failure
    const count = before()
    await rejectsWith(chat(lm, { messages }, {}, fast), code)
    assert.equal(before() - count, 1, `${failure} wird nicht wiederholt`)
  }
  mode = 'vision'
  await rejectsWith(chat({ ...lm, model: 'unlisted' }, { messages: [{ role: 'user', content: 'x', images: [PNG] }] }, {}, fast), 'notVision')
  mode = 'server'
  const serverCount = before()
  await rejectsWith(chat(lm, { messages }, {}, fast), 'serverError')
  assert.equal(before() - serverCount, 3, '5xx wird dreimal versucht')

  // Cut off at the token limit and reasoning that ate the whole answer.
  mode = 'truncated'
  const cut = await chat(lm, { messages })
  assert.equal(cut.truncated, true)
  mode = 'reasoning-only'
  await rejectsWith(chat(lm, { messages }), 'reasoningOnly')

  // Timeouts: no first token (model still loading) and a stall after text started.
  mode = 'hang'
  await rejectsWith(chat(lm, { messages }, {}, { firstTokenTimeoutMs: 150 }), 'timeout')
  mode = 'slow'
  const slowSeen = []
  await rejectsWith(chat(lm, { messages }, { onText: (text) => slowSeen.push(text) }, { idleTimeoutMs: 150 }), 'timeout')
  assert.equal(slowSeen.at(-1), 'Anfang')

  // The loading notice appears while waiting for the first byte.
  mode = 'hang'
  const loading = []
  const waiting = chat(lm, { messages }, { onStatus: (state) => loading.push(state) }, { loadingNoticeMs: 30, firstTokenTimeoutMs: 300 })
  await rejectsWith(waiting, 'timeout')
  assert.deepEqual(loading, ['loading'])

  // Cancel stops the request and closes the connection.
  mode = 'slow'
  seen.length = 0
  const controller = new AbortController()
  const cancelled = chat(lm, { messages }, { signal: controller.signal, onText: () => controller.abort() })
  await rejectsWith(cancelled, 'cancelled')
  await new Promise((resolve) => setTimeout(resolve, 100))
  assert.ok(seen.some((entry) => entry.url === 'closed-by-client'), 'Die Verbindung wird beim Abbrechen geschlossen.')
  mode = 'ok'
} finally {
  server.closeAllConnections?.()
  server.close()
}

// ---- cloud and Ollama wire formats through a fake fetch ----------------------
const realFetch = globalThis.fetch
const calls = []
const streamOf = (text, type = 'text/event-stream') => new Response(text, { status: 200, headers: { 'Content-Type': type } })
const jsonOf = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json', ...headers } })
globalThis.fetch = async (url, options = {}) => {
  const address = String(url)
  calls.push({ address, headers: options.headers, body: options.body ? JSON.parse(options.body) : null })
  if (address === 'https://api.openai.com/v1/responses') {
    return streamOf(sse([
      { type: 'response.reasoning_summary_text.delta', delta: 'versteckt' },
      { type: 'response.output_text.delta', delta: 'Open' }, { type: 'response.output_text.delta', delta: 'AI' },
      { type: 'response.completed', response: { usage: { input_tokens: 5, output_tokens: 2 } } },
    ]))
  }
  if (address === 'https://api.openai.com/v1/models') return jsonOf({ data: [{ id: 'gpt-4o-mini', created: 1 }, { id: 'gpt-5', created: 2 }, { id: 'text-embedding-3-small' }, { id: 'whisper-1' }, { id: 'gpt-4o-audio-preview' }, { id: 'o3', created: 3 }] })
  if (address === 'https://api.anthropic.com/v1/messages') {
    return streamOf(sse([
      { type: 'message_start', message: { usage: { input_tokens: 7 } } },
      { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hm' } },
      { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Clau' } }, { type: 'content_block_delta', delta: { type: 'text_delta', text: 'de' } },
      { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 4 } },
    ]))
  }
  if (address.startsWith('https://api.anthropic.com/v1/models')) return jsonOf({ data: [{ id: 'claude-3-haiku', display_name: 'Old', created_at: '2024-01-01T00:00:00Z' }, { id: 'claude-new', display_name: 'New', created_at: '2026-01-01T00:00:00Z', max_input_tokens: 200000, capabilities: { image_input: { supported: true } } }] })
  if (address.includes(':streamGenerateContent')) {
    return streamOf(sse([
      { candidates: [{ content: { parts: [{ text: 'denkt', thought: true }, { text: 'Gem' }] } }] },
      { candidates: [{ content: { parts: [{ text: 'ini' }] }, finishReason: 'MAX_TOKENS' }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2 } },
    ]))
  }
  if (address.startsWith('https://generativelanguage.googleapis.com/v1beta/models?')) return jsonOf({ models: [
    { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 1048576 },
    { name: 'models/gemini-3-flash', supportedGenerationMethods: ['generateContent'], inputTokenLimit: 1048576 },
    { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
    { name: 'models/gemini-3-flash-preview-05-20', supportedGenerationMethods: ['generateContent'] },
  ] })
  if (address.endsWith('/api/chat')) return streamOf('{"message":{"content":"Oll"}}\n{"message":{"thinking":"x","content":"ama"}}\n{"done":true,"done_reason":"stop","prompt_eval_count":4,"eval_count":2}\n', 'application/x-ndjson')
  if (address.endsWith('/api/tags')) return jsonOf({ models: [{ name: 'llava:7b', details: { family: 'llava' } }, { name: 'nomic-embed-text' }, { name: 'llama3' }] })
  if (address.endsWith('/api/ps')) return jsonOf({ models: [{ name: 'llama3', model: 'llama3' }] })
  if (address.endsWith('/api/show')) {
    const model = JSON.parse(options.body).model
    if (model === 'nomic-embed-text') return jsonOf({ capabilities: ['embedding'] })
    return jsonOf({ capabilities: model === 'llava:7b' ? ['completion', 'vision'] : ['completion'], model_info: { 'llama.context_length': 8192 } })
  }
  if (address.startsWith('https://api.x.ai/')) return jsonOf({ error: { message: 'Incorrect API key provided' } }, 401)
  return jsonOf({ error: { message: 'unknown' } }, 404)
}
try {
  clearModelCache()
  const openai = { provider: 'openai', baseUrl: '', apiKey: 'sk-test-secret', model: 'gpt-5' }
  assert.deepEqual((await listModels(openai)).map((model) => model.key), ['gpt-5', 'gpt-4o-mini', 'o3'], 'Embeddings, Audio und Whisper fehlen; neueste Generation zuerst.')
  const openaiText = []
  const openaiResult = await chat(openai, { messages, maxTokens: 50 }, { onText: (text) => openaiText.push(text) })
  assert.equal(openaiResult.text, 'OpenAI')
  assert.deepEqual(openaiResult.stats, { inputTokens: 5, outputTokens: 2 })
  assert.deepEqual(openaiText, ['Open', 'OpenAI'])
  const openaiCall = calls.find((call) => call.address === 'https://api.openai.com/v1/responses')
  assert.equal(openaiCall.body.stream, true)
  assert.equal(openaiCall.body.store, false)
  assert.equal(openaiCall.headers.Authorization, 'Bearer sk-test-secret')

  // Text-only and picture models as documented per model page; an unknown name is left to OpenAI.
  assert.deepEqual(['gpt-3.5-turbo', 'gpt-4', 'gpt-4-0613', 'gpt-4-turbo-preview', 'gpt-oss-120b', 'o1-mini', 'o1-preview', 'o3-mini'].map(openAiVision), Array(8).fill(false))
  assert.deepEqual(['gpt-4-turbo', 'gpt-4o-mini', 'gpt-4.1', 'gpt-5', 'gpt-5.4-nano', 'gpt-6-astra', 'o1', 'o1-pro', 'o3', 'o4-mini'].map(openAiVision), Array(10).fill(true))
  assert.equal(openAiVision('gpt-9-next'), undefined)

  const anthropic = { provider: 'anthropic', baseUrl: '', apiKey: 'ak-secret-key', model: 'claude-new' }
  const anthropicModels = await listModels(anthropic)
  assert.deepEqual(anthropicModels.map((model) => [model.key, model.vision]), [['claude-new', true], ['claude-3-haiku', true]])
  assert.equal(anthropicModels[0].maxContextLength, 200000)
  const anthropicResult = await chat(anthropic, { messages: [...messages.slice(0, 1), { role: 'user', content: 'Bild?', images: [PNG_FOR_CLOUD()] }] })
  assert.equal(anthropicResult.text, 'Claude')
  assert.deepEqual(anthropicResult.stats, { inputTokens: 7, outputTokens: 4 })
  const anthropicBody = calls.find((call) => call.address === 'https://api.anthropic.com/v1/messages').body
  assert.equal(anthropicBody.system, 'Sei kurz.')
  assert.equal(anthropicBody.messages[0].content[0].type, 'image')
  assert.equal('temperature' in anthropicBody, false, 'no sampling parameter: current Claude models answer it with a 400')

  const gemini = { provider: 'gemini', baseUrl: '', apiKey: 'gk-secret-key', model: 'gemini-3-flash' }
  assert.deepEqual((await listModels(gemini)).map((model) => model.key), ['gemini-3-flash', 'gemini-2.5-pro', 'gemini-3-flash-preview-05-20'], 'Stabile Modelle vor Vorschauen, neueste Version zuerst.')
  const geminiResult = await chat(gemini, { messages })
  assert.equal(geminiResult.text, 'Gemini')
  assert.equal(geminiResult.truncated, true)
  const geminiCall = calls.find((call) => call.address.includes(':streamGenerateContent'))
  assert.ok(!geminiCall.address.includes('gk-secret-key'), 'Schlüssel nie in der URL.')
  assert.equal(geminiCall.headers['x-goog-api-key'], 'gk-secret-key')

  const ollama = { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434', apiKey: '', model: 'llava:7b' }
  const ollamaModels = await listModels(ollama)
  assert.deepEqual(ollamaModels.map((model) => [model.key, model.loaded, model.vision]), [['llama3', true, false], ['llava:7b', false, true]])
  assert.equal(ollamaModels[0].maxContextLength, 8192)
  const ollamaResult = await chat(ollama, { messages })
  // Ollama drops a picture for a text model without an error, so it must be stopped before it is sent.
  clearModelCache()
  const ollamaChats = () => calls.filter((call) => call.address.endsWith('/api/chat')).length
  const ollamaBefore = ollamaChats()
  await rejectsWith(chat({ ...ollama, model: 'llama3' }, { messages: [{ role: 'user', content: 'x', images: [PNG_FOR_CLOUD()] }] }), 'notVision')
  assert.equal(ollamaChats(), ollamaBefore)
  assert.equal(ollamaResult.text, 'Ollama')
  assert.deepEqual(ollamaResult.stats, { inputTokens: 4, outputTokens: 2 })

  const grok = { provider: 'grok', baseUrl: '', apiKey: 'xai-bad-key', model: 'grok-4' }
  const grokTest = await testConnection({ ...grok })
  assert.deepEqual([grokTest.ok, grokTest.code], [false, 'unauthorized'])
  await rejectsWith(chat(grok, { messages }), 'unauthorized')

  // A non-streamed 2xx answer whose JSON body is an error is classified (it used to crash with a raw TypeError on `this`).
  const odd = { provider: 'anthropic', baseUrl: '', apiKey: 'ak-odd', model: 'claude-new' }
  const oddFetch = async () => new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }), { status: 200, headers: { 'content-type': 'application/json' } })
  await rejectsWith(chat(odd, { messages }, {}, { fetchImpl: oddFetch }), 'serverError')

  for (const call of calls) assert.ok(!call.address.includes('secret') && !call.address.includes('bad-key'), 'Schlüssel nie in einer URL.')
} finally { globalThis.fetch = realFetch }

function PNG_FOR_CLOUD() { return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==' }

// ---- English catalog has every error sentence ------------------------------------
const catalog = JSON.parse(await fs.readFile(path.join(here, '..', 'resources', 'i18n', 'en.json'), 'utf8'))
for (const [de, en] of allAiErrorTexts()) assert.equal(catalog[de], en, `en.json fehlt: ${de}`)

console.log('AI-Streaming-Prüfung erfolgreich: Modellliste, SSE/NDJSON-Streaming, Denk-Blöcke, Abbruch, Retry, Fehlercodes, Timeouts, Bilder und Schlüsselschutz geprüft.')

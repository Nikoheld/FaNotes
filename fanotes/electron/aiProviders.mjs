// One interface for all AI providers (desktop main process).
//
//   listModels(connection, opts)          -> AiModel[]   (vision, context, loaded)
//   testConnection(connection, opts)      -> AiTestResult (precise state)
//   chat(connection, request, hooks)      -> { text, stats, finishReason, truncated }
//   contextTokensFor(connection, opts)    -> number | null
//   CAPABILITIES[provider]                -> { streaming, vision, local, reportsLoadState }
//
// `request` is { messages: [{ role, content, images?: dataUrl[] }], maxTokens, temperature }.
// `hooks` is { signal, onText(visibleSoFar), onStatus('loading'|'retrying'|'generating') }.
// Callers never branch on the provider: each adapter below turns the same
// request into its own wire format (OpenAI chat completions, OpenAI Responses,
// Anthropic Messages, Gemini streamGenerateContent, Ollama NDJSON, OpenCode
// sessions, Grok Build proxy) and reads its stream into one shape.
//
// Reasoning ("thinking") output is dropped everywhere: provider-specific
// reasoning fields are ignored and `<think>` style blocks are stripped.
// Keys are only put into request headers and never into URLs, logs or errors.

import { createRequire } from 'node:module'
import { AiError, LOCAL_AI_PROVIDERS, classifyHttpFailure, scrubSecret } from './aiErrors.mjs'
import { MAX_RESPONSE_BYTES, createNdjsonParser, createSseParser, estimateTokens, isObject, stripReasoning, visibleStreamText } from './aiCommon.mjs'
import { CLOUD_FIRST_TOKEN_TIMEOUT_MS, FIRST_TOKEN_TIMEOUT_MS, IDLE_TIMEOUT_MS, MODELS_TIMEOUT_MS, failureFrom, fetchWithRetry, getJson, linkedController, readBounded, serverMessage, transportError } from './aiHttp.mjs'
import { listLmStudioModels } from './lmStudio.mjs'

const require = createRequire(import.meta.url)

/** Show "model is loading" after this long without a first byte (local servers only). */
export const LOADING_NOTICE_MS = 4_000

export const CAPABILITIES = Object.freeze({
  lmstudio: { streaming: true, vision: true, local: true, reportsLoadState: true },
  ollama: { streaming: true, vision: true, local: true, reportsLoadState: true },
  openai: { streaming: true, vision: true, local: false, reportsLoadState: false },
  gemini: { streaming: true, vision: true, local: false, reportsLoadState: false },
  anthropic: { streaming: true, vision: true, local: false, reportsLoadState: false },
  grok: { streaming: true, vision: true, local: false, reportsLoadState: false },
  opencode: { streaming: false, vision: true, local: true, reportsLoadState: false },
})

const isLocal = (provider) => LOCAL_AI_PROVIDERS.includes(provider)
const bearer = (connection) => (connection.apiKey ? { Authorization: `Bearer ${connection.apiKey}` } : {})
const opencodeAuth = (connection) => (connection.apiKey ? { Authorization: `Basic ${Buffer.from(`${connection.username || 'opencode'}:${connection.apiKey}`, 'utf8').toString('base64')}` } : {})

export function parseImage(dataUrl) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/u.exec(typeof dataUrl === 'string' ? dataUrl : '')
  if (!match) throw new AiError('badImage')
  return { mediaType: match[1], data: match[2], dataUrl }
}

const imagesOf = (message) => (Array.isArray(message.images) ? message.images.map(parseImage) : [])
const systemText = (messages) => messages.filter((message) => message.role === 'system').map((message) => message.content).join('\n\n')
const turns = (messages) => messages.filter((message) => message.role !== 'system')

// ---------------------------------------------------------------------------
// Model catalog
// ---------------------------------------------------------------------------

export function aiModel(provider, key, displayName, meta = {}) {
  return {
    provider,
    key: String(key).slice(0, 500),
    displayName: String(displayName || key).slice(0, 500),
    publisher: String(meta.publisher || '').slice(0, 200),
    quantization: meta.quantization ? String(meta.quantization).slice(0, 100) : null,
    params: meta.params ? String(meta.params).slice(0, 100) : null,
    loaded: meta.loaded !== false,
    maxContextLength: Number.isFinite(meta.maxContextLength) && meta.maxContextLength > 0 ? meta.maxContextLength : null,
    loadedContextLength: Number.isFinite(meta.loadedContextLength) && meta.loadedContextLength > 0 ? meta.loadedContextLength : null,
    type: meta.vision ? 'vlm' : 'llm',
    vision: meta.vision === undefined ? undefined : meta.vision === true,
    description: meta.description ? String(meta.description).slice(0, 1200) : null,
  }
}

const modelCache = new Map()
const CACHE_MS = 5 * 60_000
const cacheKey = (connection) => `${connection.provider}|${connection.baseUrl}`
function remember(connection, models) { modelCache.set(cacheKey(connection), { at: Date.now(), models }) }
/** The listed entry of the connection's chosen model, from the last model list (any age under five minutes). */
export function knownModel(connection) {
  const entry = modelCache.get(cacheKey(connection))
  if (!entry || Date.now() - entry.at > CACHE_MS) return null
  return entry.models.find((model) => model.key === connection.model) ?? null
}
export const clearModelCache = () => modelCache.clear()

/**
 * Whether the chosen model reads pictures: true, false, or undefined when the provider does not say.
 * Asks for the model list when it is not known yet, because some servers (Ollama) drop a picture without an error and
 * the model would then answer about something it never saw. Only the list is requested, nothing of the note is sent.
 */
export async function modelReadsImages(connection, options = {}) {
  if (connection.provider === 'openai') return openAiVision(connection.model)
  let known = knownModel(connection)
  if (!known && !(connection.provider === 'grok' && connection.grokUsage === 'build')) {
    try { await listModels(connection, options) } catch { return undefined }
    known = knownModel(connection)
  }
  return known?.vision
}

/**
 * OpenAI's model list does not say what a model reads, so this follows the "Input modalities" line of each model page
 * (developers.openai.com/api/docs/models/<id>, read 2026-12-18). Text only: gpt-3.5-turbo, gpt-4 and its dated versions,
 * gpt-4-turbo-preview, gpt-oss, o1-mini, o1-preview and o3-mini. Text and image: gpt-4-turbo, gpt-4o, gpt-4.1, o1, o1-pro
 * and later. A name this list does not know stays undefined: the picture is sent and OpenAI answers for it.
 */
const OPENAI_TEXT_ONLY = /^(?:gpt-3|gpt-4(?:$|-\d{4}|-32k|-turbo-preview)|gpt-oss|o1-mini|o1-preview|o3-mini)/u
const OPENAI_READS_IMAGES = /^(?:gpt-4o|gpt-4\.1|gpt-4-turbo|gpt-4\.5|gpt-5|gpt-6|o1|o3|o4|chatgpt-4o)/u
export const openAiVision = (id) => (OPENAI_TEXT_ONLY.test(id) ? false : OPENAI_READS_IMAGES.test(id) ? true : undefined)

const VISION_PATTERNS = {
  anthropic: /^claude-(?:3|[a-z]+-[3-9]|opus|sonnet|haiku)/u,
}

const OPENAI_SKIP = /(audio|realtime|transcribe|tts|image|embedding|moderation|search|whisper|dall-e|davinci|babbage|instruct|computer-use|codex|-chat-latest-\d)/u
const OPENAI_CHAT = /^(?:gpt-|o\d|chatgpt-)/u

const versionScore = (id) => {
  const numbers = String(id).match(/\d+(?:\.\d+)?/gu)
  return numbers ? Number(numbers[0]) : 0
}

async function listOpenAi(connection, options) {
  const data = await getJson('https://api.openai.com/v1/models', { provider: 'openai', headers: bearer(connection), secret: connection.apiKey, ...options })
  if (!Array.isArray(data?.data)) throw new AiError('badResponse', 'openai')
  return data.data
    .flatMap((entry) => isObject(entry) && typeof entry.id === 'string' && OPENAI_CHAT.test(entry.id) && !OPENAI_SKIP.test(entry.id) ? [{ id: entry.id, created: Number(entry.created) || 0 }] : [])
    // Newest generation first; within one, the larger model name first (so "gpt-5" before "gpt-5-mini").
    .sort((a, b) => versionScore(b.id) - versionScore(a.id) || b.created - a.created || a.id.length - b.id.length)
    .map((entry) => aiModel('openai', entry.id, entry.id, { publisher: 'OpenAI', vision: openAiVision(entry.id) }))
}

async function listGemini(connection, options) {
  const data = await getJson('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', { provider: 'gemini', headers: { 'x-goog-api-key': connection.apiKey }, secret: connection.apiKey, ...options })
  if (!Array.isArray(data?.models)) throw new AiError('badResponse', 'gemini')
  return data.models
    .flatMap((entry) => isObject(entry) && typeof entry.name === 'string' && Array.isArray(entry.supportedGenerationMethods) && entry.supportedGenerationMethods.includes('generateContent') && !/(embedding|aqa|imagen|tts|veo|image-generation|live|native-audio)/iu.test(entry.name) ? [entry] : [])
    .map((entry) => ({ entry, id: entry.name.replace(/^models\//u, '') }))
    // Stable ids ("gemini-2.5-flash") before dated previews, newest version first, flash before pro (cheaper default).
    .sort((a, b) => Number(/preview|exp|\d{2}-\d{2}/u.test(a.id)) - Number(/preview|exp|\d{2}-\d{2}/u.test(b.id)) || versionScore(b.id) - versionScore(a.id) || Number(/flash/u.test(b.id)) - Number(/flash/u.test(a.id)) || a.id.localeCompare(b.id))
    .map(({ entry, id }) => aiModel('gemini', id, entry.displayName || id, { publisher: 'Google', maxContextLength: entry.inputTokenLimit, description: entry.description, vision: /gemini/u.test(id) ? true : undefined }))
}

async function listAnthropic(connection, options) {
  const data = await getJson('https://api.anthropic.com/v1/models?limit=1000', { provider: 'anthropic', headers: { 'x-api-key': connection.apiKey, 'anthropic-version': '2023-06-01' }, secret: connection.apiKey, ...options })
  if (!Array.isArray(data?.data)) throw new AiError('badResponse', 'anthropic')
  return data.data
    .flatMap((entry) => isObject(entry) && typeof entry.id === 'string' ? [entry] : [])
    // Newest first; among the same date prefer Sonnet (the balanced default) over Opus over Haiku.
    .sort((a, b) => (Date.parse(b.created_at) || 0) - (Date.parse(a.created_at) || 0))
    .map((entry) => {
      const declared = entry.capabilities?.image_input?.supported
      return aiModel('anthropic', entry.id, entry.display_name, { publisher: 'Anthropic', maxContextLength: entry.max_input_tokens, vision: typeof declared === 'boolean' ? declared : VISION_PATTERNS.anthropic.test(entry.id) })
    })
}

async function listGrok(connection, options) {
  const data = await getJson('https://api.x.ai/v1/language-models', { provider: 'grok', headers: bearer(connection), secret: connection.apiKey, ...options })
  if (!Array.isArray(data?.models)) throw new AiError('badResponse', 'grok')
  const preferred = 'grok-4.7'
  return data.models
    .flatMap((entry) => isObject(entry) && typeof entry.id === 'string' && Array.isArray(entry.output_modalities) && entry.output_modalities.includes('text') ? [entry] : [])
    .sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred) || versionScore(b.id) - versionScore(a.id) || a.id.localeCompare(b.id))
    .map((entry) => aiModel('grok', entry.id, entry.id, { publisher: entry.owned_by, vision: Array.isArray(entry.input_modalities) ? entry.input_modalities.includes('image') : undefined }))
}

async function ollamaCapabilities(connection, names, options) {
  const found = new Map()
  const queue = names.slice(0, 60)
  const worker = async () => {
    for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
      const guard = linkedController(options.signal, 6_000)
      try {
        const response = await (options.fetchImpl ?? fetch)(`${connection.baseUrl}/api/show`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...bearer(connection) },
          body: JSON.stringify({ model: name }),
          redirect: 'error',
          signal: guard.controller.signal,
        })
        if (response.ok) found.set(name, JSON.parse(await readBounded(response, 'ollama')))
      } catch { /* capabilities are optional */ } finally { guard.done() }
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker))
  return found
}

async function listOllama(connection, options) {
  const data = await getJson(`${connection.baseUrl}/api/tags`, { provider: 'ollama', headers: bearer(connection), secret: connection.apiKey, local: true, maxAttempts: 1, ...options })
  if (!Array.isArray(data?.models)) throw new AiError('badResponse', 'ollama')
  const entries = data.models.flatMap((entry) => isObject(entry) && typeof (entry.model || entry.name) === 'string' ? [entry] : [])
  const running = await getJson(`${connection.baseUrl}/api/ps`, { provider: 'ollama', headers: bearer(connection), secret: connection.apiKey, local: true, maxAttempts: 1, timeoutMs: 4_000, ...options, signal: options.signal }).catch(() => null)
  const loadedNames = new Set(Array.isArray(running?.models) ? running.models.map((entry) => entry?.model || entry?.name) : [])
  const details = await ollamaCapabilities(connection, entries.map((entry) => entry.model || entry.name), options)
  return entries.flatMap((entry) => {
    const key = entry.model || entry.name
    const show = details.get(key)
    const capabilities = Array.isArray(show?.capabilities) ? show.capabilities : null
    if (capabilities && !capabilities.includes('completion')) return []
    const info = isObject(show?.model_info) ? show.model_info : {}
    const contextKey = Object.keys(info).find((name) => name.endsWith('.context_length'))
    return [aiModel('ollama', key, entry.name || key, {
      publisher: entry.details?.family,
      params: entry.details?.parameter_size,
      quantization: entry.details?.quantization_level,
      loaded: loadedNames.has(key),
      maxContextLength: contextKey ? info[contextKey] : undefined,
      vision: capabilities ? capabilities.includes('vision') : undefined,
    })]
  }).sort((a, b) => Number(b.loaded) - Number(a.loaded) || a.displayName.localeCompare(b.displayName))
}

async function listOpenCode(connection, options) {
  await getJson(`${connection.baseUrl}/global/health`, { provider: 'opencode', headers: opencodeAuth(connection), secret: connection.apiKey, local: true, maxAttempts: 1, ...options })
  const response = await getJson(`${connection.baseUrl}/provider`, { provider: 'opencode', headers: opencodeAuth(connection), secret: connection.apiKey, local: true, maxAttempts: 1, ...options })
  const providers = Array.isArray(response?.all) ? response.all : []
  return providers.flatMap((provider) => {
    if (!isObject(provider) || typeof provider.id !== 'string') return []
    const providerName = typeof provider.name === 'string' ? provider.name : provider.id
    const entries = isObject(provider.models) ? Object.entries(provider.models) : Array.isArray(provider.models) ? provider.models.map((entry) => [entry?.id, entry]) : []
    return entries.flatMap(([id, entry]) => typeof id === 'string' && id ? [aiModel('opencode', `${provider.id}/${id}`, `${providerName} · ${isObject(entry) && typeof entry.name === 'string' ? entry.name : id}`, {
      publisher: providerName,
      maxContextLength: isObject(entry) && isObject(entry.limit) ? entry.limit.context : null,
      description: isObject(entry) ? entry.description : null,
      vision: isObject(entry) && isObject(entry.modalities) && Array.isArray(entry.modalities.input) ? entry.modalities.input.includes('image') : undefined,
    })] : [])
  })
}

export async function listModels(connection, options = {}) {
  const provider = connection.provider
  let models
  if (provider === 'lmstudio') models = await listLmStudioModels(connection, options)
  else if (provider === 'ollama') models = await listOllama(connection, options)
  else if (provider === 'openai') models = await listOpenAi(connection, options)
  else if (provider === 'gemini') models = await listGemini(connection, options)
  else if (provider === 'anthropic') models = await listAnthropic(connection, options)
  else if (provider === 'grok' && connection.grokUsage === 'build') models = (await require('./grok-build.cjs').listGrokBuildModels(connection.apiKey)).map((entry) => ({ ...entry, type: 'llm' })).sort((a, b) => Number(b.key === 'grok-build') - Number(a.key === 'grok-build') || a.displayName.localeCompare(b.displayName, 'de'))
  else if (provider === 'grok') models = await listGrok(connection, options)
  else models = await listOpenCode(connection, options)
  models = models.slice(0, 1000)
  remember(connection, models)
  return models
}

/**
 * The model to use: the saved choice while the provider still lists it,
 * otherwise the first loaded one, otherwise the first listed one (the lists
 * above are already ordered with the recommended model first).
 */
export function pickModel(models, saved) {
  if (saved && models.some((model) => model.key === saved)) return { key: saved, fallback: false }
  const next = models.find((model) => model.loaded) ?? models[0]
  return { key: next?.key ?? '', fallback: Boolean(saved) && Boolean(next) }
}

/** Connection test: one precise state, never throws for provider problems. */
export async function testConnection(connection, options = {}) {
  let models
  try {
    models = await listModels(connection, options)
    if (!models.length) throw new AiError('noModels', connection.provider)
  } catch (error) {
    const failure = error instanceof AiError ? error : new AiError(error?.name === 'AbortError' ? 'cancelled' : 'http', connection.provider)
    const detail = failure.detail ? ` (${failure.detail})` : ''
    return { ok: false, state: 'error', code: failure.code, message: `${failure.message}${failure.code === 'http' || failure.code === 'badResponse' ? detail : ''}`, modelCount: 0, loadedCount: 0, models: [] }
  }
  const loadedCount = CAPABILITIES[connection.provider].reportsLoadState ? models.filter((model) => model.loaded).length : models.length
  const idle = CAPABILITIES[connection.provider].reportsLoadState && loadedCount === 0
  return { ok: true, state: idle ? 'idle' : 'ready', message: '', modelCount: models.length, loadedCount, models }
}

/**
 * Context window (tokens) of the chosen model, or null when unknown. For a
 * local model that is not loaded yet the real window depends on how the
 * server loads it, so nothing is assumed.
 */
export async function contextTokensFor(connection, options = {}) {
  let info = knownModel(connection)
  if (!info) {
    try { await listModels(connection, { timeoutMs: 6_000, ...options }); info = knownModel(connection) } catch { return null }
  }
  if (!info) return null
  if (isLocal(connection.provider)) return info.loadedContextLength ?? (info.loaded ? info.maxContextLength : null)
  return info.maxContextLength
}

// ---------------------------------------------------------------------------
// Chat adapters
// ---------------------------------------------------------------------------

const normalizeFinish = (value) => {
  const text = String(value ?? '').toLowerCase()
  return text === 'length' || text === 'max_tokens' || text === 'max_output_tokens' ? 'length' : text
}

const chatCompletionMessages = (messages) => messages.map((message) => {
  const images = imagesOf(message)
  if (!images.length) return { role: message.role, content: message.content }
  return { role: message.role, content: [{ type: 'text', text: message.content }, ...images.map((image) => ({ type: 'image_url', image_url: { url: image.dataUrl } }))] }
})

const responsesInput = (messages) => turns(messages).map((message) => {
  const images = imagesOf(message)
  if (message.role === 'assistant') return { role: 'assistant', content: message.content }
  return { role: 'user', content: images.length ? [{ type: 'input_text', text: message.content }, ...images.map((image) => ({ type: 'input_image', image_url: image.dataUrl }))] : message.content }
})

/**
 * Each adapter: `prepare` builds the HTTP request; `format` says how the body
 * arrives; `read` folds one event (SSE data, NDJSON line, or the whole JSON)
 * into `state` = { raw, reasoning, finish, usage }.
 */
const ADAPTERS = {
  lmstudio: {
    format: 'sse',
    prepare: (connection, request) => ({
      url: `${connection.baseUrl}/v1/chat/completions`,
      headers: bearer(connection),
      body: { model: connection.model, messages: chatCompletionMessages(request.messages), stream: true, stream_options: { include_usage: true }, temperature: request.temperature, max_tokens: request.maxTokens },
    }),
    read: readChatCompletion,
  },
  ollama: {
    format: 'ndjson',
    prepare: (connection, request, extra) => {
      const numCtx = extra.contextTokens ? Math.min(extra.contextTokens, Math.max(4096, estimateTokens(request.messages.map((message) => message.content).join('')) + (request.maxTokens ?? 1024) + 512)) : undefined
      return {
        url: `${connection.baseUrl}/api/chat`,
        headers: bearer(connection),
        body: {
          model: connection.model,
          messages: request.messages.map((message) => {
            const images = imagesOf(message)
            return { role: message.role, content: message.content, ...(images.length ? { images: images.map((image) => image.data) } : {}) }
          }),
          stream: true,
          options: { temperature: request.temperature, ...(request.maxTokens ? { num_predict: request.maxTokens } : {}), ...(numCtx ? { num_ctx: numCtx } : {}) },
        },
      }
    },
    read(event, state) {
      if (event?.error) throw new AiError(classifyHttpFailure(0, String(event.error)), 'ollama', 0, String(event.error))
      if (typeof event?.message?.content === 'string') state.raw += event.message.content
      if (typeof event?.message?.thinking === 'string') state.reasoning += event.message.thinking
      if (event?.done) {
        state.finish = normalizeFinish(event.done_reason)
        state.usage = { inputTokens: event.prompt_eval_count, outputTokens: event.eval_count }
      }
    },
  },
  openai: {
    format: 'sse',
    prepare: (connection, request) => ({
      url: 'https://api.openai.com/v1/responses',
      headers: bearer(connection),
      body: { model: connection.model, instructions: systemText(request.messages) || undefined, input: responsesInput(request.messages), max_output_tokens: Math.max(16, request.maxTokens ?? 1024), stream: true, store: false },
    }),
    read: readResponses('openai'),
    readFinal: (data, state) => readResponses('openai')({ type: 'response.completed', response: data }, state),
  },
  grok: {
    format: 'sse',
    prepare: (connection, request) => ({
      url: 'https://api.x.ai/v1/responses',
      headers: bearer(connection),
      body: { model: connection.model, input: [...(systemText(request.messages) ? [{ role: 'system', content: systemText(request.messages) }] : []), ...responsesInput(request.messages)], max_output_tokens: request.maxTokens ?? 1024, stream: true, store: false },
    }),
    read: readResponses('grok'),
    readFinal: (data, state) => readResponses('grok')({ type: 'response.completed', response: data }, state),
  },
  anthropic: {
    format: 'sse',
    prepare: (connection, request) => ({
      url: 'https://api.anthropic.com/v1/messages',
      headers: { 'x-api-key': connection.apiKey, 'anthropic-version': '2023-06-01' },
      body: {
        model: connection.model,
        max_tokens: request.maxTokens ?? 1024,
        system: systemText(request.messages) || undefined,
        messages: turns(request.messages).map((message) => {
          const images = imagesOf(message)
          return { role: message.role, content: images.length ? [...images.map((image) => ({ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } })), { type: 'text', text: message.content }] : message.content }
        }),
        stream: true,
        // No `temperature`: current Claude models (Opus 4.7 and later, Sonnet 5.5, Haiku 5.5, Fable) reject any
        // non-default sampling value with a 400, and older ones work well without it.
      },
    }),
    read(event, state) {
      if (event?.type === 'error') throw new AiError(classifyHttpFailure(event.error?.type === 'overloaded_error' ? 529 : event.error?.type === 'rate_limit_error' ? 429 : 0, serverMessage(event)), 'anthropic', 0, serverMessage(event))
      if (event?.type === 'message_start') state.usage.inputTokens = event.message?.usage?.input_tokens
      else if (event?.type === 'content_block_delta') {
        if (event.delta?.type === 'text_delta' && typeof event.delta.text === 'string') state.raw += event.delta.text
        else if (event.delta?.type === 'thinking_delta' && typeof event.delta.thinking === 'string') state.reasoning += event.delta.thinking
      } else if (event?.type === 'message_delta') {
        if (event.delta?.stop_reason) state.finish = normalizeFinish(event.delta.stop_reason)
        if (Number.isFinite(event.usage?.output_tokens)) state.usage.outputTokens = event.usage.output_tokens
      }
    },
    readFinal(data, state) {
      if (data?.type === 'error') this.read(data, state)
      for (const part of Array.isArray(data?.content) ? data.content : []) if (part?.type === 'text' && typeof part.text === 'string') state.raw += part.text
      state.finish = normalizeFinish(data?.stop_reason)
      state.usage = { inputTokens: data?.usage?.input_tokens, outputTokens: data?.usage?.output_tokens }
    },
  },
  gemini: {
    format: 'sse',
    prepare: (connection, request) => ({
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(connection.model)}:streamGenerateContent?alt=sse`,
      headers: { 'x-goog-api-key': connection.apiKey },
      body: {
        ...(systemText(request.messages) ? { systemInstruction: { parts: [{ text: systemText(request.messages) }] } } : {}),
        contents: turns(request.messages).map((message) => ({
          role: message.role === 'assistant' ? 'model' : 'user',
          parts: [...imagesOf(message).map((image) => ({ inline_data: { mime_type: image.mediaType, data: image.data } })), { text: message.content }],
        })),
        generationConfig: { temperature: request.temperature, maxOutputTokens: request.maxTokens ?? 1024 },
      },
    }),
    read(event, state) {
      if (event?.error) throw new AiError(classifyHttpFailure(Number(event.error.code) || 0, serverMessage(event)), 'gemini', 0, serverMessage(event))
      const candidate = Array.isArray(event?.candidates) ? event.candidates[0] : null
      for (const part of Array.isArray(candidate?.content?.parts) ? candidate.content.parts : []) {
        if (typeof part?.text !== 'string') continue
        if (part.thought === true) state.reasoning += part.text
        else state.raw += part.text
      }
      if (candidate?.finishReason) state.finish = normalizeFinish(candidate.finishReason)
      if (isObject(event?.usageMetadata)) state.usage = { inputTokens: event.usageMetadata.promptTokenCount, outputTokens: event.usageMetadata.candidatesTokenCount }
    },
  },
}

function readChatCompletion(event, state) {
  if (isObject(event?.error)) throw new AiError(classifyHttpFailure(0, serverMessage(event)), 'lmstudio', 0, serverMessage(event))
  const choice = Array.isArray(event?.choices) ? event.choices[0] : null
  if (isObject(choice)) {
    const delta = choice.delta ?? choice.message
    if (typeof delta?.content === 'string') state.raw += delta.content
    const thought = delta?.reasoning_content ?? delta?.reasoning
    if (typeof thought === 'string') state.reasoning += thought
    if (typeof choice.finish_reason === 'string') state.finish = normalizeFinish(choice.finish_reason)
  }
  if (isObject(event?.usage)) state.usage = { inputTokens: event.usage.prompt_tokens, outputTokens: event.usage.completion_tokens }
}

function readResponses(provider) {
  return (event, state) => {
    const type = event?.type
    if (type === 'response.output_text.delta' && typeof event.delta === 'string') state.raw += event.delta
    else if ((type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') && typeof event.delta === 'string') state.reasoning += event.delta
    else if (type === 'response.completed' || type === 'response.incomplete') {
      const response = event.response ?? {}
      state.finish = response.incomplete_details?.reason ? normalizeFinish(response.incomplete_details.reason) : 'stop'
      if (isObject(response.usage)) state.usage = { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens }
      // Servers that answer without deltas still put the text into the final object.
      if (!state.raw) state.raw = typeof response.output_text === 'string' ? response.output_text : (Array.isArray(response.output) ? response.output.flatMap((item) => Array.isArray(item?.content) ? item.content : []).filter((part) => part?.type === 'output_text' && typeof part.text === 'string').map((part) => part.text).join('\n\n') : '')
    } else if (type === 'response.failed' || type === 'error') {
      const message = serverMessage(event.response?.error ?? event)
      throw new AiError(classifyHttpFailure(0, message), provider, 0, message)
    }
  }
}

async function chatOpenCode(connection, request, hooks, { fetchImpl = fetch } = {}) {
  const [providerID, ...modelParts] = connection.model.split('/')
  const modelID = modelParts.join('/')
  if (!providerID || !modelID) throw new AiError('modelMissing', 'opencode')
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json', ...opencodeAuth(connection) }
  const call = async (url, init, timeoutMs = 10 * 60_000) => {
    const guard = linkedController(hooks.signal, timeoutMs)
    try {
      const response = await fetchWithRetry(url, init, { provider: 'opencode', secret: connection.apiKey, fetchImpl, guard, local: true, maxAttempts: 1 })
      const text = await readBounded(response, 'opencode')
      return text ? JSON.parse(text) : null
    } catch (error) { throw transportError(error, 'opencode', guard) } finally { guard.done() }
  }
  const session = await call(`${connection.baseUrl}/session`, { method: 'POST', headers, body: JSON.stringify({ title: 'FaNotes · AI' }) }, 20_000)
  if (typeof session?.id !== 'string') throw new AiError('badResponse', 'opencode')
  try {
    const user = request.messages.filter((message) => message.role !== 'system').at(-1)
    const parts = [{ type: 'text', text: user?.content ?? '' }, ...imagesOf(user ?? {}).map((image) => ({ type: 'file', mime: image.mediaType, filename: 'bild.png', url: image.dataUrl }))]
    hooks.onStatus?.('loading')
    const response = await call(`${connection.baseUrl}/session/${encodeURIComponent(session.id)}/message`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ model: { providerID, modelID }, system: systemText(request.messages), tools: { bash: false, edit: false, write: false, patch: false, read: false, glob: false, grep: false, webfetch: false, websearch: false, task: false }, parts }),
    })
    const text = Array.isArray(response?.parts) ? response.parts.filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n\n') : ''
    return { raw: text, reasoning: '', finish: 'stop', usage: {} }
  } finally {
    await call(`${connection.baseUrl}/session/${encodeURIComponent(session.id)}`, { method: 'DELETE', headers }, 20_000).catch(() => undefined)
  }
}

async function chatGrokBuild(connection, request) {
  const user = request.messages.filter((message) => message.role !== 'system').at(-1)
  const images = imagesOf(user ?? {})
  const prompt = images.length ? [{ type: 'text', text: user.content }, ...images.map((image) => ({ type: 'image_url', image_url: { url: image.dataUrl } }))] : user?.content ?? ''
  const result = await require('./grok-build.cjs').completeGrokBuild({ accessToken: connection.apiKey, model: connection.model, systemPrompt: systemText(request.messages), prompt })
  return { raw: result.markdown ?? '', reasoning: '', finish: 'stop', usage: result.stats ?? {} }
}

/**
 * One chat call for any provider. Resolves `{ text, stats, finishReason, truncated }`.
 * Throws AiError (`code` says why) for everything the provider can do wrong.
 */
export async function chat(connection, request, hooks = {}, options = {}) {
  const provider = connection.provider
  const { signal, onText, onStatus } = hooks
  const { fetchImpl = fetch, firstTokenTimeoutMs, idleTimeoutMs = IDLE_TIMEOUT_MS, loadingNoticeMs = LOADING_NOTICE_MS, backoffMs } = options
  if (!Array.isArray(request.messages) || !request.messages.length) throw new AiError('badResponse', provider)
  const hadImage = request.messages.some((message) => Array.isArray(message.images) && message.images.length > 0)
  if (hadImage) {
    const readsImages = await modelReadsImages(connection, { signal, fetchImpl })
    if (signal?.aborted) throw new AiError('cancelled', provider)
    if (readsImages === false) throw new AiError('notVision', provider)
  }
  const state = { raw: '', reasoning: '', finish: '', usage: {} }
  let lastVisible = ''
  const emit = () => {
    const visible = visibleStreamText(state.raw)
    if (visible !== lastVisible && visible !== '') { lastVisible = visible; onText?.(visible) }
  }
  if (provider === 'opencode' || (provider === 'grok' && connection.grokUsage === 'build')) {
    const done = provider === 'opencode' ? await chatOpenCode(connection, request, hooks, options) : await chatGrokBuild(connection, request)
    Object.assign(state, done)
    emit()
  } else {
    const adapter = ADAPTERS[provider]
    if (!adapter) throw new AiError('http', provider)
    const local = isLocal(provider)
    const contextTokens = provider === 'ollama' ? await contextTokensFor(connection, { signal, fetchImpl }).catch(() => null) : null
    const prepared = adapter.prepare(connection, request, { contextTokens })
    const guard = linkedController(signal, firstTokenTimeoutMs ?? (local ? FIRST_TOKEN_TIMEOUT_MS : CLOUD_FIRST_TOKEN_TIMEOUT_MS))
    let loadingTimer = null
    try {
      if (local && onStatus) loadingTimer = setTimeout(() => onStatus('loading'), loadingNoticeMs)
      const response = await fetchWithRetry(prepared.url, {
        method: 'POST',
        headers: { Accept: adapter.format === 'sse' ? 'text/event-stream' : 'application/json', 'Content-Type': 'application/json', ...prepared.headers },
        body: JSON.stringify(prepared.body),
      }, { provider, secret: connection.apiKey, hadImage, fetchImpl, guard, local, backoffMs, onRetry: () => onStatus?.('retrying') })
      if (loadingTimer) { clearTimeout(loadingTimer); loadingTimer = null }
      const contentType = String(response.headers.get('content-type') ?? '')
      const streamed = adapter.format === 'ndjson' || /event-stream/iu.test(contentType)
      if (!streamed) {
        // The server ignored `stream`: one JSON document with the whole answer.
        const text = await readBounded(response, provider)
        let data
        try { data = JSON.parse(text) } catch { throw new AiError('badResponse', provider, response.status) }
        // Call through the adapter: readFinal uses `this`, which a parenthesised `??` expression would drop.
        if (adapter.readFinal) adapter.readFinal(data, state)
        else adapter.read(data, state)
        emit()
      } else {
        const handle = (event) => {
          adapter.read(event, state)
          emit()
        }
        const parser = adapter.format === 'ndjson'
          ? createNdjsonParser(handle)
          : createSseParser((payload) => {
            if (payload.trim() === '[DONE]') return
            let event
            try { event = JSON.parse(payload) } catch { return }
            handle(event)
          })
        const decoder = new TextDecoder()
        let first = true
        try {
          for await (const chunk of response.body) {
            if (first) { first = false; onStatus?.('generating') }
            guard.arm(idleTimeoutMs)
            parser.push(decoder.decode(chunk, { stream: true }))
            if (state.raw.length > MAX_RESPONSE_BYTES) throw new AiError('tooBig', provider)
          }
          parser.push(decoder.decode())
          parser.end()
        } catch (error) {
          if (error instanceof AiError) throw error
          const mapped = transportError(error, provider, guard)
          // The connection dropped after data had started: say so instead of "not reachable".
          throw !first && mapped.code === 'unreachable' ? new AiError('stalled', provider) : mapped
        }
      }
    } finally {
      clearTimeout(loadingTimer)
      guard.done()
    }
  }
  const text = stripReasoning(state.raw)
  if (!text) throw new AiError(state.reasoning.trim() && state.finish === 'length' ? 'reasoningOnly' : 'empty', provider)
  const stats = {
    inputTokens: Number.isFinite(state.usage?.inputTokens) ? state.usage.inputTokens : undefined,
    outputTokens: Number.isFinite(state.usage?.outputTokens) ? state.usage.outputTokens : undefined,
  }
  return { text, stats, finishReason: state.finish, truncated: state.finish === 'length' }
}

export { AiError, scrubSecret, failureFrom }
export const MODEL_LIST_TIMEOUT_MS = MODELS_TIMEOUT_MS

import { localizeResponse } from './i18n.mjs'
import { rateClientKey } from './rate-limit.mjs'

const PROVIDERS = new Set(['openai', 'gemini', 'anthropic', 'grok'])
const MAX_BODY_BYTES = 2 * 1024 * 1024
const MAX_PROVIDER_BYTES = 8 * 1024 * 1024
const WINDOW_MS = 5 * 60_000
const MAX_REQUESTS_PER_WINDOW = 24
const MAX_ACTIVE_REQUESTS = 16
// One client must not hold every slot: a few slow streams from one address leave the rest free for others.
const MAX_ACTIVE_PER_CLIENT = 3
// The whole request body (at most 2 MB) must arrive within this time. A client that trickles it holds one of the few
// request slots, and the server's own request timeout is 30 minutes (sync uploads).
const bodyTimeoutMs = () => {
  const configured = Number(process.env.FANOTES_AI_BODY_TIMEOUT_MS)
  return Number.isInteger(configured) && configured >= 50 ? configured : 30_000
}
const buckets = new Map()
const activeByClient = new Map()
let activeRequests = 0

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const clientAddress = (request) => rateClientKey(request)

const sendJson = (response, status, value) => {
  const body = JSON.stringify(localizeResponse(value, response.fanotesLanguage || 'de'))
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store, max-age=0',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  })
  response.end(body)
}

const consumeRateLimit = (request) => {
  const now = Date.now()
  const key = clientAddress(request)
  const current = buckets.get(key)
  const bucket = !current || now - current.startedAt >= WINDOW_MS ? { startedAt: now, count: 0 } : current
  bucket.count += 1
  buckets.set(key, bucket)
  if (buckets.size > 2000) for (const [address, value] of buckets) if (now - value.startedAt >= WINDOW_MS) buckets.delete(address)
  return bucket.count <= MAX_REQUESTS_PER_WINDOW && activeRequests < MAX_ACTIVE_REQUESTS && (activeByClient.get(key) ?? 0) < MAX_ACTIVE_PER_CLIENT
}

const readJson = async (request) => {
  let bytes = 0
  const chunks = []
  const timer = setTimeout(() => request.destroy(Object.assign(new Error('Der AI-Auftrag kam zu langsam an.'), { status: 408 })), bodyTimeoutMs())
  try {
    for await (const chunk of request) {
      bytes += chunk.length
      if (bytes > MAX_BODY_BYTES) throw Object.assign(new Error('Der AI-Auftrag ist zu groß.'), { status: 413 })
      chunks.push(chunk)
    }
  } finally {
    clearTimeout(timer)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw Object.assign(new Error('Der AI-Auftrag enthält kein gültiges JSON.'), { status: 400 }) }
}

const cleanString = (value, max, label, required = true) => {
  if (typeof value !== 'string' || value.length > max || /[\0\r]/u.test(value) || (required && !value.trim())) throw Object.assign(new Error(`${label} ist ungültig.`), { status: 400 })
  return value.trim()
}

const connection = (body) => {
  if (!isObject(body) || !PROVIDERS.has(body.provider)) throw Object.assign(new Error('Dieser Cloud-Anbieter wird nicht unterstützt.'), { status: 400 })
  const apiKey = cleanString(body.apiKey, 4096, 'Der API-Schlüssel')
  // A key is sent as an HTTP header value: a line break or any control character is never part of a real key.
  if (/[\u0000-\u001f\u007f]/u.test(apiKey)) throw Object.assign(new Error('Der API-Schlüssel ist ungültig.'), { status: 400 })
  return { provider: body.provider, apiKey }
}

const providerHeaders = ({ provider, apiKey }) => provider === 'anthropic'
  ? { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' }
  : provider === 'gemini'
    ? { 'x-goog-api-key': apiKey }
    : { Authorization: `Bearer ${apiKey}` }

const providerJson = async (url, provider, options = {}) => {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 25_000)
  try {
    const response = await fetch(url, {
      method: options.method ?? 'GET',
      headers: { Accept: 'application/json', ...providerHeaders(provider), ...(options.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      redirect: 'error',
      signal: controller.signal,
    })
    const advertised = Number(response.headers.get('content-length'))
    if (Number.isFinite(advertised) && advertised > MAX_PROVIDER_BYTES) throw new Error('Der Cloud-Anbieter hat eine unerwartet große Antwort geliefert.')
    const text = await response.text()
    if (Buffer.byteLength(text) > MAX_PROVIDER_BYTES) throw new Error('Der Cloud-Anbieter hat eine unerwartet große Antwort geliefert.')
    let data
    try { data = text ? JSON.parse(text) : null } catch { throw new Error('Der Cloud-Anbieter hat keine gültige JSON-Antwort geliefert.') }
    if (!response.ok) {
      // The provider's own error text is not passed on (it can echo parts of the request or the key, and it is
      // not translatable): the client gets a fixed message per status class.
      const label = { openai: 'OpenAI', gemini: 'Gemini', anthropic: 'Anthropic', grok: 'Grok' }[provider.provider] ?? 'Cloud'
      throw Object.assign(new Error(`${label}: ${providerFailureText(response.status)}`), { status: response.status >= 400 && response.status < 500 ? 400 : 502 })
    }
    return data
  } catch (error) {
    if (error?.name === 'AbortError') throw Object.assign(new Error('Der Cloud-Anbieter hat nicht rechtzeitig geantwortet.'), { status: 504 })
    throw error
  } finally { clearTimeout(timeout) }
}

export const providerFailureText = (status) => {
  if (status === 401 || status === 403) return 'Der Anbieter hat den API-Schlüssel abgelehnt.'
  if (status === 404) return 'Modell oder Endpunkt wurde nicht gefunden.'
  if (status === 408 || status === 504) return 'Der Anbieter hat nicht rechtzeitig geantwortet.'
  if (status === 413) return 'Der Auftrag ist für den Anbieter zu groß.'
  if (status === 429) return 'Das Kontingent oder Ratenlimit des Anbieters ist erreicht.'
  if (status >= 500) return 'Der Anbieter ist vorübergehend nicht verfügbar.'
  return `Der Anbieter hat die Anfrage abgelehnt (HTTP ${status}).`
}

const aiModel = (provider, key, displayName, metadata = {}) => ({
  provider, key: String(key).slice(0, 500), displayName: String(displayName || key).slice(0, 500), publisher: String(metadata.publisher || '').slice(0, 200), quantization: null, params: null, loaded: true, maxContextLength: Number.isFinite(metadata.maxContextLength) ? metadata.maxContextLength : null, description: metadata.description ? String(metadata.description).slice(0, 1200) : null,
})

const listModels = async (provider) => {
  if (provider.provider === 'openai') {
    const data = await providerJson('https://api.openai.com/v1/models', provider)
    if (!Array.isArray(data?.data)) throw new Error('OpenAI hat keine Modellliste geliefert.')
    return data.data.flatMap((entry) => isObject(entry) && typeof entry.id === 'string' ? [aiModel('openai', entry.id, entry.id, { publisher: entry.owned_by })] : []).sort((a, b) => a.displayName.localeCompare(b.displayName)).slice(0, 1000)
  }
  if (provider.provider === 'gemini') {
    const data = await providerJson('https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', provider)
    if (!Array.isArray(data?.models)) throw new Error('Gemini hat keine Modellliste geliefert.')
    return data.models.flatMap((entry) => isObject(entry) && typeof entry.name === 'string' && Array.isArray(entry.supportedGenerationMethods) && entry.supportedGenerationMethods.includes('generateContent') ? [aiModel('gemini', entry.name.replace(/^models\//u, ''), entry.displayName, { publisher: 'Google', maxContextLength: entry.inputTokenLimit, description: entry.description })] : [])
  }
  if (provider.provider === 'grok') {
    const data = await providerJson('https://api.x.ai/v1/language-models', provider)
    if (!Array.isArray(data?.models)) throw new Error('Grok hat keine Modellliste geliefert.')
    return data.models.flatMap((entry) => isObject(entry) && typeof entry.id === 'string' && Array.isArray(entry.output_modalities) && entry.output_modalities.includes('text') ? [aiModel('grok', entry.id, entry.id, { publisher: entry.owned_by })] : []).sort((left, right) => Number(right.key === 'grok-4.7') - Number(left.key === 'grok-4.7') || left.displayName.localeCompare(right.displayName)).slice(0, 1000)
  }
  const data = await providerJson('https://api.anthropic.com/v1/models?limit=1000', provider)
  if (!Array.isArray(data?.data)) throw new Error('Anthropic hat keine Modellliste geliefert.')
  return data.data.flatMap((entry) => isObject(entry) && typeof entry.id === 'string' ? [aiModel('anthropic', entry.id, entry.display_name, { publisher: 'Anthropic', maxContextLength: entry.max_input_tokens })] : [])
}

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])
const MAX_IMAGE_BASE64 = 1_400_000

// "Answer with AI" sends selected handwriting as one picture with the prompt.
export const askImage = (value) => {
  if (value === undefined || value === null) return null
  if (!isObject(value) || !IMAGE_TYPES.has(value.mediaType) || typeof value.data !== 'string' || !value.data || value.data.length > MAX_IMAGE_BASE64 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(value.data)) {
    const error = new Error('Das Bild der Auswahl ist ungültig oder zu groß.')
    error.status = 400
    throw error
  }
  return { mediaType: value.mediaType, data: value.data, dataUrl: `data:${value.mediaType};base64,${value.data}` }
}

const transform = async (provider, body) => {
  const model = cleanString(body.model, 500, 'Das Modell')
  const systemPrompt = cleanString(body.systemPrompt, 4000, 'Die Systemanweisung')
  const prompt = cleanString(body.prompt, 1_800_000, 'Der AI-Auftrag')
  const maxTokens = Number.isSafeInteger(body.maxTokens) ? Math.min(16_000, Math.max(512, body.maxTokens)) : 4096
  const temperature = typeof body.temperature === 'number' && Number.isFinite(body.temperature) ? Math.min(1, Math.max(0, body.temperature)) : 0.15
  const image = askImage(body.image)
  let markdown = ''
  let stats = {}
  if (provider.provider === 'openai') {
    const input = image ? [{ role: 'user', content: [{ type: 'input_text', text: prompt }, { type: 'input_image', image_url: image.dataUrl }] }] : prompt
    const data = await providerJson('https://api.openai.com/v1/responses', provider, { method: 'POST', timeoutMs: 10 * 60_000, body: { model, instructions: systemPrompt, input, max_output_tokens: maxTokens, store: false } })
    markdown = typeof data?.output_text === 'string' ? data.output_text : Array.isArray(data?.output) ? data.output.flatMap((item) => Array.isArray(item?.content) ? item.content : []).filter((part) => part?.type === 'output_text' && typeof part.text === 'string').map((part) => part.text).join('\n\n') : ''
    stats = { inputTokens: data?.usage?.input_tokens, outputTokens: data?.usage?.output_tokens }
  } else if (provider.provider === 'gemini') {
    const data = await providerJson(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, provider, { method: 'POST', timeoutMs: 10 * 60_000, body: { systemInstruction: { parts: [{ text: systemPrompt }] }, contents: [{ role: 'user', parts: image ? [{ inline_data: { mime_type: image.mediaType, data: image.data } }, { text: prompt }] : [{ text: prompt }] }], generationConfig: { maxOutputTokens: maxTokens, temperature: 0.15 } } })
    markdown = Array.isArray(data?.candidates?.[0]?.content?.parts) ? data.candidates[0].content.parts.filter((part) => typeof part?.text === 'string').map((part) => part.text).join('\n\n') : ''
    stats = { inputTokens: data?.usageMetadata?.promptTokenCount, outputTokens: data?.usageMetadata?.candidatesTokenCount }
  } else if (provider.provider === 'grok') {
    const data = await providerJson('https://api.x.ai/v1/responses', provider, { method: 'POST', timeoutMs: 10 * 60_000, body: { model, input: [{ role: 'system', content: systemPrompt }, { role: 'user', content: image ? [{ type: 'input_text', text: prompt }, { type: 'input_image', image_url: image.dataUrl }] : prompt }], temperature, store: false } })
    markdown = typeof data?.output_text === 'string' ? data.output_text : Array.isArray(data?.output) ? data.output.flatMap((item) => Array.isArray(item?.content) ? item.content : []).filter((part) => part?.type === 'output_text' && typeof part.text === 'string').map((part) => part.text).join('\n\n') : ''
    stats = { inputTokens: data?.usage?.input_tokens, outputTokens: data?.usage?.output_tokens }
  } else {
    const data = await providerJson('https://api.anthropic.com/v1/messages', provider, { method: 'POST', timeoutMs: 10 * 60_000, body: { model, max_tokens: maxTokens, system: systemPrompt, messages: [{ role: 'user', content: image ? [{ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } }, { type: 'text', text: prompt }] : prompt }] } })
    markdown = Array.isArray(data?.content) ? data.content.filter((part) => part?.type === 'text' && typeof part.text === 'string').map((part) => part.text).join('\n\n') : ''
    stats = { inputTokens: data?.usage?.input_tokens, outputTokens: data?.usage?.output_tokens }
  }
  if (!markdown.trim() || Buffer.byteLength(markdown) > 4 * 1024 * 1024) throw new Error('Der Cloud-Anbieter hat kein verwendbares Markdown-Dokument zurückgegeben.')
  return { provider: provider.provider, model, markdown, stats: Object.fromEntries(Object.entries(stats).filter(([, value]) => Number.isFinite(value) && value >= 0)) }
}

export const handleAiProxyRequest = async (request, response, url) => {
  if (!url.pathname.startsWith('/api/v1/ai/')) return false
  if (!['/api/v1/ai/models', '/api/v1/ai/transform'].includes(url.pathname)) { sendJson(response, 404, { error: 'AI-Endpunkt nicht gefunden.' }); return true }
  if (request.method !== 'POST') { sendJson(response, 405, { error: 'Nur POST ist erlaubt.' }); return true }
  if (!String(request.headers['content-type'] || '').toLocaleLowerCase('en-US').startsWith('application/json')) { sendJson(response, 415, { error: 'AI-Anfragen müssen JSON verwenden.' }); return true }
  const publicOrigin = process.env.FANOTES_PUBLIC_ORIGIN || 'https://fanotes.fasrv.ch'
  const origin = request.headers.origin
  if (origin && origin !== publicOrigin) { sendJson(response, 403, { error: 'Diese Anfrage stammt nicht von FaNotes.' }); return true }
  if (!consumeRateLimit(request)) { sendJson(response, 429, { error: 'Zu viele AI-Anfragen. Warte kurz und versuche es erneut.' }); return true }
  activeRequests += 1
  const clientKey = clientAddress(request)
  activeByClient.set(clientKey, (activeByClient.get(clientKey) ?? 0) + 1)
  try {
    const body = await readJson(request)
    const provider = connection(body)
    sendJson(response, 200, url.pathname.endsWith('/models') ? { models: await listModels(provider) } : await transform(provider, body))
  } catch (error) {
    // Only errors raised on purpose carry a user-facing message. A TypeError (bad header, fetch failure) can echo the request.
    const known = Number.isInteger(error?.status) || (error instanceof Error && !(error instanceof TypeError))
    sendJson(response, Number.isInteger(error?.status) ? error.status : 502, { error: known ? error.message : 'Die AI-Anfrage ist fehlgeschlagen.' })
  } finally {
    activeRequests -= 1
    const left = (activeByClient.get(clientKey) ?? 1) - 1
    if (left > 0) activeByClient.set(clientKey, left)
    else activeByClient.delete(clientKey)
  }
  return true
}

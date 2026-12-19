// LM Studio model discovery. Talks to LM Studio's native model list
// (`/api/v0/models`: loaded or not, llm/vlm/embeddings, context length), then
// its 0.4 REST list (`/api/v1/models`), then the OpenAI-compatible
// `/v1/models`. Chat itself goes through aiProviders.mjs (`/v1/chat/completions`).

import { AiError } from './aiErrors.mjs'
import { getJson } from './aiHttp.mjs'
import { isObject } from './aiCommon.mjs'

const PROVIDER = 'lmstudio'
const authHeader = (connection) => (connection.apiKey ? { Authorization: `Bearer ${connection.apiKey}` } : {})

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

const cleanText = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '')
const positiveNumber = (value) => (Number.isFinite(value) && value > 0 ? value : null)

function listedModel(key, displayName, meta) {
  return {
    provider: 'lmstudio',
    key: String(key).slice(0, 500),
    displayName: cleanText(displayName, 500) || String(key).slice(0, 500),
    publisher: cleanText(meta.publisher, 200),
    quantization: meta.quantization ? cleanText(String(meta.quantization), 100) : null,
    params: meta.params ? cleanText(String(meta.params), 100) : null,
    loaded: meta.loaded === true,
    maxContextLength: positiveNumber(meta.maxContextLength),
    loadedContextLength: positiveNumber(meta.loadedContextLength),
    type: meta.type ?? 'llm',
    // undefined: the endpoint does not say; the server then decides about a picture.
    vision: meta.vision === undefined ? undefined : meta.vision === true,
    description: meta.description ? cleanText(String(meta.description), 1200) : null,
  }
}

/** `GET /api/v0/models`: LM Studio's native list with state, type and context length. */
export function parseNativeV0Models(data) {
  if (!isObject(data) || !Array.isArray(data.data)) return null
  return data.data.flatMap((entry) => {
    if (!isObject(entry) || typeof entry.id !== 'string' || !entry.id.trim()) return []
    const type = entry.type === 'vlm' ? 'vlm' : entry.type === 'embeddings' ? 'embeddings' : 'llm'
    if (type === 'embeddings') return []
    return [listedModel(entry.id, entry.id, {
      publisher: entry.publisher,
      quantization: entry.quantization,
      params: undefined,
      loaded: entry.state === 'loaded',
      maxContextLength: entry.max_context_length,
      loadedContextLength: entry.loaded_context_length,
      type,
      vision: type === 'vlm' || (Array.isArray(entry.capabilities) && entry.capabilities.includes('vision')),
    })]
  })
}

/** `GET /api/v1/models` (LM Studio 0.4 REST API). */
export function parseNativeV1Models(data) {
  if (!isObject(data) || !Array.isArray(data.models)) return null
  return data.models.flatMap((entry) => {
    if (!isObject(entry) || typeof entry.key !== 'string' || !entry.key.trim()) return []
    if (entry.type === 'embedding' || entry.type === 'embeddings') return []
    const loadedInstances = Array.isArray(entry.loaded_instances) ? entry.loaded_instances : []
    const vision = entry.capabilities?.vision === true || entry.type === 'vlm'
    return [listedModel(entry.key, entry.display_name, {
      publisher: entry.publisher,
      quantization: entry.quantization?.name,
      params: entry.params_string,
      loaded: loadedInstances.length > 0,
      maxContextLength: entry.max_context_length,
      loadedContextLength: loadedInstances.find((instance) => isObject(instance) && Number.isFinite(instance.config?.context_length))?.config?.context_length,
      type: vision ? 'vlm' : 'llm',
      vision,
      description: entry.description,
    })]
  })
}

/** `GET /v1/models` (OpenAI shape): only ids; every listed model counts as available. */
export function parseOpenAiModels(data) {
  if (!isObject(data) || !Array.isArray(data.data)) return null
  return data.data.flatMap((entry) => {
    if (!isObject(entry) || typeof entry.id !== 'string' || !entry.id.trim()) return []
    if (/embed/iu.test(entry.id)) return []
    return [listedModel(entry.id, entry.id, { loaded: true, type: 'llm' })]
  })
}

/** Loaded models first, then by name. */
export const sortModels = (models) => [...models].sort((a, b) => Number(b.loaded) - Number(a.loaded) || a.displayName.localeCompare(b.displayName))

/**
 * Lists the usable language models: native `/api/v0/models` first, then
 * `/api/v1/models`, then OpenAI's `/v1/models`. Only a "not found" answer moves
 * on to the next endpoint; "not running" and "unauthorized" end the search.
 */
export async function listLmStudioModels(connection, options = {}) {
  const attempts = [['/api/v0/models', parseNativeV0Models], ['/api/v1/models', parseNativeV1Models], ['/v1/models', parseOpenAiModels]]
  let lastError = null
  for (const [path, parse] of attempts) {
    try {
      const data = await getJson(`${connection.baseUrl}${path}`, { provider: PROVIDER, headers: authHeader(connection), secret: connection.apiKey, local: true, maxAttempts: 1, ...options })
      const models = parse(data)
      if (models === null) { lastError = new AiError('badResponse', PROVIDER); continue }
      return sortModels(models)
    } catch (error) {
      if (!(error instanceof AiError) || !['modelMissing', 'badResponse', 'http'].includes(error.code)) throw error
      lastError = error
    }
  }
  throw lastError ?? new AiError('badResponse', PROVIDER)
}

/** "Server running" check with the loaded models, for the status line. */
export async function lmStudioStatus(connection, options = {}) {
  const models = await listLmStudioModels(connection, options)
  if (!models.length) throw new AiError('noModels', PROVIDER)
  const loaded = models.filter((model) => model.loaded)
  return { ok: true, models, modelCount: models.length, loadedCount: loaded.length, state: loaded.length ? 'ready' : 'idle' }
}

/**
 * The model to use: the saved choice when LM Studio still has it, otherwise the
 * first loaded one, otherwise the first listed one.
 */
export function pickModel(models, saved) {
  const usable = models.filter((model) => model.type !== 'embeddings')
  if (saved && usable.some((model) => model.key === saved)) return { key: saved, fallback: false }
  const next = usable.find((model) => model.loaded) ?? usable[0]
  return { key: next?.key ?? '', fallback: Boolean(saved) && Boolean(next) }
}


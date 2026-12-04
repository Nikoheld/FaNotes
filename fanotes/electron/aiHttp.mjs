// HTTP plumbing for AI providers: timeouts that re-arm while data flows,
// cancel through an AbortSignal, retry with backoff on 429/5xx, bounded bodies
// and precise errors (AiError). Pure Node `fetch`; tests pass `fetchImpl`.

import { AiError, classifyHttpFailure, isRetryableCode, scrubSecret } from './aiErrors.mjs'
import { MAX_RESPONSE_BYTES, isObject } from './aiCommon.mjs'

export const MODELS_TIMEOUT_MS = 15_000
/** JIT loading of a local model can take minutes before the first token arrives. */
export const FIRST_TOKEN_TIMEOUT_MS = 15 * 60_000
export const CLOUD_FIRST_TOKEN_TIMEOUT_MS = 3 * 60_000
/** Once text flows, a stall of this long means the server is stuck. */
export const IDLE_TIMEOUT_MS = 2 * 60_000
export const MAX_ATTEMPTS = 3
const MAX_RETRY_WAIT_MS = 20_000

export function linkedController(signal, timeoutMs) {
  const controller = new AbortController()
  let timedOut = false
  let timer = null
  const arm = (ms = timeoutMs) => {
    clearTimeout(timer)
    timer = setTimeout(() => { timedOut = true; controller.abort() }, ms)
  }
  const onAbort = () => controller.abort()
  if (signal) { if (signal.aborted) controller.abort(); else signal.addEventListener('abort', onAbort, { once: true }) }
  arm()
  return {
    controller,
    arm,
    timedOut: () => timedOut,
    cancelled: () => Boolean(signal?.aborted),
    done: () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort) },
  }
}

/** Error text a server sent, from the shapes OpenAI, Anthropic, Gemini, Ollama and LM Studio use. */
export function serverMessage(data, fallback = '') {
  if (!isObject(data) && typeof data !== 'string') return fallback
  if (typeof data === 'string') return data.slice(0, 400)
  if (typeof data.error?.message === 'string') return data.error.message
  if (typeof data.error === 'string') return data.error
  if (typeof data.message === 'string') return data.message
  return fallback
}

export async function readBounded(response, provider) {
  const advertised = Number(response.headers.get('content-length'))
  if (Number.isFinite(advertised) && advertised > MAX_RESPONSE_BYTES) throw new AiError('tooBig', provider)
  const text = await response.text()
  if (text.length > MAX_RESPONSE_BYTES) throw new AiError('tooBig', provider)
  return text
}

/** Failure of a non-2xx response as AiError. The body is read once. */
export async function failureFrom(response, { provider, secret = '', hadImage = false }) {
  const text = await readBounded(response, provider).catch(() => '')
  let data = null
  try { data = text ? JSON.parse(text) : null } catch { data = null }
  const detail = scrubSecret(serverMessage(Array.isArray(data) ? data[0] : data, text.slice(0, 300) || `HTTP ${response.status}`), secret)
  return new AiError(classifyHttpFailure(response.status, detail, { hadImage }), provider, response.status, detail)
}

const retryAfterMs = (response) => {
  const header = response.headers.get('retry-after')
  if (!header) return 0
  const seconds = Number(header)
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000)
  const date = Date.parse(header)
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 0
}

const sleep = (ms, signal) => new Promise((resolve) => {
  if (signal?.aborted) { resolve(); return }
  const timer = setTimeout(done, ms)
  function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve() }
  signal?.addEventListener('abort', done, { once: true })
})

/** Transport failure (no response) as AiError. */
export function transportError(error, provider, guard) {
  if (error instanceof AiError) return error
  if (guard?.cancelled()) return new AiError('cancelled', provider)
  if (error?.name === 'AbortError' || guard?.timedOut()) return new AiError('timeout', provider)
  return new AiError('unreachable', provider, 0, String(error?.cause?.code ?? ''))
}

/**
 * fetch with retry: 429, 5xx and (cloud only) dropped connections are tried
 * again up to MAX_ATTEMPTS times with exponential backoff, honouring
 * Retry-After. `onRetry` lets the UI show "waiting". Never retries once the
 * caller has cancelled. Returns the first response that is OK (or a final
 * failure thrown as AiError).
 */
export async function fetchWithRetry(url, init, { provider, secret = '', hadImage = false, fetchImpl = fetch, guard, local = false, onRetry, backoffMs = 1000, maxAttempts = MAX_ATTEMPTS } = {}) {
  let lastError = null
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let response
    try {
      response = await fetchImpl(url, { ...init, redirect: 'error', signal: guard.controller.signal })
    } catch (error) {
      const mapped = transportError(error, provider, guard)
      // A refused connection to a local server is final; a flaky cloud link gets another try.
      if (mapped.code !== 'unreachable' || local || attempt === maxAttempts) throw mapped
      lastError = mapped
      onRetry?.(attempt)
      await sleep(backoffMs * 2 ** (attempt - 1), guard.controller.signal)
      if (guard.cancelled()) throw new AiError('cancelled', provider)
      continue
    }
    if (response.ok) return response
    const failure = await failureFrom(response, { provider, secret, hadImage })
    if (!isRetryableCode(failure.code) || attempt === maxAttempts) throw failure
    lastError = failure
    const wait = Math.min(MAX_RETRY_WAIT_MS, Math.max(retryAfterMs(response), backoffMs * 2 ** (attempt - 1)))
    // A quota that is used up will not come back within seconds: do not wait for it.
    onRetry?.(attempt)
    await sleep(wait + Math.floor(Math.random() * 250), guard.controller.signal)
    if (guard.cancelled()) throw new AiError('cancelled', provider)
  }
  throw lastError ?? new AiError('http', provider)
}

/** GET JSON with the retry rules above; used for model lists. */
export async function getJson(url, { provider, headers = {}, secret = '', timeoutMs = MODELS_TIMEOUT_MS, signal, fetchImpl = fetch, local = false, backoffMs, maxAttempts } = {}) {
  const guard = linkedController(signal, timeoutMs)
  try {
    const response = await fetchWithRetry(url, { method: 'GET', headers: { Accept: 'application/json', ...headers } }, { provider, secret, fetchImpl, guard, local, backoffMs, maxAttempts })
    const text = await readBounded(response, provider)
    let data = null
    try { data = text ? JSON.parse(text) : null } catch { data = null }
    if (data === null) throw new AiError('badResponse', provider, response.status)
    return data
  } catch (error) {
    throw transportError(error, provider, guard)
  } finally {
    guard.done()
  }
}

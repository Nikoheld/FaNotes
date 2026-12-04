// Helpers shared by all AI providers: reasoning removal, incremental stream
// parsers, token estimates and address tidying. Pure functions, no I/O.

export const CHARS_PER_TOKEN = 3
export const MAX_RESPONSE_BYTES = 8 * 1024 * 1024

export const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

const REASONING_TAGS = '(?:think|thinking|thought|reasoning)'
const CLOSED_BLOCK = new RegExp(`<(${REASONING_TAGS})>[\\s\\S]*?<\\/\\1>`, 'giu')
const OPEN_BLOCK = new RegExp(`<${REASONING_TAGS}>[\\s\\S]*$`, 'iu')
const ORPHAN_CLOSE = new RegExp(`^[\\s\\S]*?<\\/${REASONING_TAGS}>`, 'iu')
const PARTIAL_TAG = /<\/?[a-z]*$/iu

/**
 * Removes reasoning from a finished answer: closed `<think>...</think>` blocks
 * anywhere, an unterminated trailing block, and the leftover of a template
 * that already consumed the opening tag (`...</think>answer`).
 */
export function stripReasoning(value) {
  let text = typeof value === 'string' ? value : ''
  text = text.replace(CLOSED_BLOCK, '')
  text = text.replace(OPEN_BLOCK, '')
  if (new RegExp(`<\\/${REASONING_TAGS}>`, 'iu').test(text)) text = text.replace(ORPHAN_CLOSE, '')
  return text.trim()
}

const TAG_PREFIXES = ['think', 'thinking', 'thought', 'reasoning'].flatMap((tag) => [`<${tag}`, `</${tag}`])

/** Like stripReasoning, for text that is still arriving: also hides a half-received tag at the end. */
export function visibleStreamText(raw) {
  const text = stripReasoning(raw)
  const partial = PARTIAL_TAG.exec(text)
  if (partial) {
    const candidate = partial[0].toLowerCase()
    if (TAG_PREFIXES.some((tag) => tag.startsWith(candidate))) return text.slice(0, partial.index).trimEnd()
  }
  return text
}

/**
 * What users paste from LM Studio or type by hand: `192.168.1.5:1234`,
 * `http://localhost:1234/v1`, `http://pc:1234/`. Returns the text to hand to
 * the strict URL check (scheme added, `/v1` or `/api/v1` removed).
 */
export function tidyLmStudioAddress(raw) {
  let text = typeof raw === 'string' ? raw.trim() : ''
  if (!text) return text
  if (!/^[a-z][a-z0-9+.-]*:\/\//iu.test(text)) text = `http://${text}`
  return text.replace(/\/+$/u, '').replace(/\/(?:api\/)?v[01]$/iu, '').replace(/\/+$/u, '')
}

export const estimateTokens = (text) => Math.ceil(String(text ?? '').length / CHARS_PER_TOKEN)

/**
 * Token budget of a request: the context window minus the answer and a margin.
 * `contextTokens` null means LM Studio did not say; then nothing is cut.
 */
export function inputBudgetTokens(contextTokens, outputTokens, overheadTokens = 400) {
  if (!Number.isFinite(contextTokens) || contextTokens <= 0) return null
  return Math.max(256, Math.floor(contextTokens - outputTokens - overheadTokens))
}

/** Shortens `text` to roughly `maxTokens`, keeping the beginning and the end. Returns the text and whether it was cut. */
export function fitTextToTokens(text, maxTokens) {
  const value = String(text ?? '')
  if (maxTokens === null || maxTokens === undefined || estimateTokens(value) <= maxTokens) return { text: value, truncated: false }
  const keep = Math.max(200, maxTokens * CHARS_PER_TOKEN)
  const head = Math.ceil(keep * 0.65)
  const tail = Math.max(0, keep - head)
  const marker = '\n[… gekürzt …]\n'
  return { text: `${value.slice(0, head)}${marker}${tail ? value.slice(-tail) : ''}`, truncated: true }
}

/** Output tokens that still fit next to the prompt; never more than wanted, never below 256. */
export function clampOutputTokens(wanted, contextTokens, promptTokens) {
  if (!Number.isFinite(contextTokens) || contextTokens <= 0) return wanted
  return Math.max(256, Math.min(wanted, Math.floor(contextTokens - promptTokens - 64)))
}

/** Incremental `text/event-stream` parser: feed text chunks, get one `data:` payload per event. */
export function createSseParser(onData) {
  let buffer = ''
  const flushEvent = (block) => {
    const data = block.split(/\r?\n/u).filter((line) => line.startsWith('data:')).map((line) => line.slice(5).replace(/^ /u, '')).join('\n')
    if (data) onData(data)
  }
  return {
    push(chunk) {
      buffer += chunk
      let match
      while ((match = /\r?\n\r?\n/u.exec(buffer))) {
        flushEvent(buffer.slice(0, match.index))
        buffer = buffer.slice(match.index + match[0].length)
      }
    },
    end() {
      if (buffer.trim()) flushEvent(buffer)
      buffer = ''
    },
  }
}


/** Incremental newline-delimited JSON parser (Ollama): one parsed object per complete line. */
export function createNdjsonParser(onObject) {
  let buffer = ''
  const flushLine = (line) => {
    const text = line.trim()
    if (!text) return
    let value
    try { value = JSON.parse(text) } catch { return }
    onObject(value)
  }
  return {
    push(chunk) {
      buffer += chunk
      let newline
      while ((newline = buffer.indexOf('\n')) >= 0) {
        flushLine(buffer.slice(0, newline))
        buffer = buffer.slice(newline + 1)
      }
    },
    end() { flushLine(buffer); buffer = '' },
  }
}

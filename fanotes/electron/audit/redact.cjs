'use strict'

// The only way out for anything the audit feature writes or answers. Two strengths:
//   text()/value()  for answers that may hold the user's own content: secrets go, content stays, invisible characters
//                   become visible.
//   log()/error()   for the journal: names, paths, quoted parts and addresses go as well, and of an error only what
//                   the program's own code contributed stays.
// Every rule prefers to remove too much. A new kind of secret needs a pattern here and a planted example in
// redact.test.cjs.

const diagnostics = require('../diagnostics.cjs')

const SECRET = '[secret]'
const MAX_TEXT = 1_000_000
/** Longer than any single secret the app holds. */
const CUT_MARGIN = 16_384
const MAX_DEPTH = 12
const MAX_ITEMS = 20_000
/** Shorter values would blank out ordinary words. */
const MIN_EXACT = 4

// ---------------------------------------------------------------- patterns

const SECRET_WORD = '(?:pass(?:word|wort|wd|phrase|code)?|kennwort|secret|geheimnis|token|api[_ -]?key|access[_ -]?key|private[_ -]?key|owner[_ -]?key|vault[_ -]?key|device[_ -]?key|recovery[_ -]?(?:key|code)|wiederherstellungs(?:code|schlüssel)|schlüssel|authorization|auth|credentials?|cookie|session[_ -]?id|signature|pairing[_ -]?code|client[_ -]?secret|nonce|seed|salt|key)'
const PATTERNS = [
  // PEM blocks, also cut off at the end and with escaped line breaks.
  [/-----BEGIN [A-Z0-9 ]{2,60}-----[\s\S]*?(?:-----END [A-Z0-9 ]{2,60}-----|$)/gu, SECRET],
  [/\b(Bearer|Basic|Digest|Negotiate)[ +]+[A-Za-z0-9._~+/=:-]{6,}/giu, `$1 ${SECRET}`],
  [/\b((?:proxy-)?authorization|(?:set-)?cookie|x-api-key|x-goog-api-key|x-auth-token)(["']?\s*[:=]\s*)[^\r\n]+/giu, `$1$2${SECRET}`],
  [/\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}(?:\.[A-Za-z0-9_-]*){0,3}/gu, SECRET],
  // FaNotes MCP, OpenAI, Anthropic, GitHub, GitLab, Slack, Google, xAI, AWS, npm, Stripe, Hugging Face, Groq, Perplexity.
  [/(?<![A-Za-z0-9])(?:fnmcp_|sk-|xai-|gh[pousr]_|github_pat_|glpat-|xox[abeoprs]-|AIza|ya29\.|npm_|(?:pk|sk|rk)_(?:live|test)_|hf_|gsk_|pplx-|whsec_|AKIA|ASIA)[A-Za-z0-9_\-.]{6,}/gu, SECRET],
  // user:password@ in an address.
  [/\b([a-z][a-z0-9+.-]{1,20}:\/\/)[^\s/@"'<>]{1,200}@/giu, `$1${SECRET}@`],
  // A share link: the part behind # opens the note, the id behind /s/ or in fanotes:// names it.
  [/\b(https?:\/\/[^\s"'<>#]{1,400}|fanotes:\/{0,2}[^\s"'<>#]{0,400})#[^\s"'<>]{4,}/giu, `$1#${SECRET}`],
  [/\b(https?:\/\/[^\s"'<>#?]{1,300}?\/(?:s|share|shared|freigabe)\/|fanotes:\/\/(?:share|open-share|s)\/?(?:\?id=)?)[^\s"'<>#?&]{6,}/giu, `$1${SECRET}`],
  // A secret in the query of an address.
  [new RegExp(`([?&#;](?:[a-z0-9_.-]{0,40}${SECRET_WORD}|k|sig|code|state|invite|t)=)[^&#\\s"'<>]{4,}`, 'giu'), `$1${SECRET}`],
]
/** `password: …`, `"apiKey":"…"`, `token = …`, `Passwort ist …`. The value goes when it is not a plain word. */
const NAMED = new RegExp(`(?<![A-Za-z])([A-Za-z0-9_.-]{0,40}${SECRET_WORD}[A-Za-z0-9_-]{0,12})(\\\\?["']?\\s*(?:[:=]|=>|\\bis\\b|\\bist\\b|\\blautet\\b)\\s*\\\\?["']?)([^\\s"',;}\\]\\\\]{4,})`, 'giu')
/** A long random string within reach of a secret word ("key abc…", "token (…)"). */
const NEAR = new RegExp(`(?<![A-Za-z])(${SECRET_WORD}[^\\n]{0,40}?)(?<![A-Za-z0-9+/_=-])([A-Za-z0-9+/_=-]{16,})`, 'giu')
const WORD_ONLY = /^(?:true|false|null|undefined|none|yes|no|ja|nein|missing|invalid|expired|required|empty|leer|fehlt|falsch|ungültig|\[?secret\]?|\*+|…|function|string|object|number)$/iu

/** Characters mixed the way generated strings are, not the way words and versions are. */
const looksRandom = (value) => {
  if (value.length < 16) return false
  const kinds = [/[a-z]/u, /[A-Z]/u, /\d/u].filter((kind) => kind.test(value)).length
  if (kinds < 2 && !/^[0-9a-f]{24,}$/iu.test(value)) return false
  return new Set(value).size >= Math.min(10, value.length / 2.5)
}

const applyPatterns = (input) => {
  let text = input
  for (const [pattern, replacement] of PATTERNS) text = text.replace(pattern, replacement)
  text = text.replace(NAMED, (whole, name, between, value) => {
    if (WORD_ONLY.test(value) || value.startsWith(SECRET)) return whole
    // "key: value" is common; the bare word needs a value that looks generated.
    if (/(?:^|[_.\- ])(?:key|auth|schlüssel|nonce|seed|salt|signature|token|cookie|geheimnis)$/iu.test(name) && !/\d|[^\p{L}\d]/u.test(value) && value.length < 20) return whole
    return `${name}${between}${SECRET}`
  })
  return text.replace(NEAR, (whole, before, value) => (looksRandom(value) ? `${before}${SECRET}` : whole))
}

// ---------------------------------------------------------------- characters

// Controls (without tab and line feed), bidi overrides and isolates, zero-width and tag characters, the private and
// interlinear marks: they can hide text from the reader or turn it around, and an agent would still read it.
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb]|[\u{e0000}-\u{e0fff}]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/gu
const escapeHidden = (text) => text.replace(HIDDEN, (character) => (character === '\r' ? '' : `\\u{${character.codePointAt(0).toString(16)}}`))

// ---------------------------------------------------------------- exact values

const base64url = (value) => value.replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '')

/**
 * Every spelling a value can take in an output: as it is, in JSON, in an address, Base64 (all three positions it can
 * have inside a longer Base64 text), Base64url and hex. The case does not matter: the finder folds it.
 */
const spellingsOf = (secret) => {
  const bytes = Buffer.from(secret, 'utf8')
  // Keys and tokens look the same in JSON and in an address; only what a person typed has more spellings.
  const spellings = new Set(/^[\w.~-]+$/u.test(secret) ? [secret] : [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret), encodeURIComponent(encodeURIComponent(secret)), encodeURI(secret), secret.normalize('NFC'), secret.normalize('NFD')])
  if (bytes.length >= 6) {
    spellings.add(bytes.toString('hex'))
    for (const shift of [0, 1, 2]) {
      const encoded = Buffer.from('\0'.repeat(shift) + secret, 'utf8').toString('base64')
      // The characters at both ends also carry bits of the neighbours.
      const whole = Math.floor(((shift + bytes.length) * 8) / 6)
      const core = encoded.slice(shift === 0 ? 0 : shift + 1, whole)
      if (core.length >= 6) spellings.add(core).add(base64url(core))
    }
  }
  return [...spellings].filter((spelling) => spelling.length >= MIN_EXACT)
}

/**
 * Lower case without changing the length, letter by letter, so a place in the result is the same place in the text and
 * the same letters always come out the same.
 */
const foldCase = (value) => {
  if (!/[^\x00-\x7f]/u.test(value)) return value.toLowerCase()
  const lower = value.toLowerCase()
  return (lower.length === value.length ? lower : Array.from(value, (letter) => { const small = letter.toLowerCase(); return small.length === letter.length ? small : letter }).join('')).replace(/ς/gu, 'σ')
}

/**
 * Finds the spellings of many secrets in a text. One look at a table per letter of the text, whatever the number of
 * secrets: a pattern of all spellings took a second to build with 200 shares and stopped the app for that long.
 */
const createFinder = () => {
  let values = null
  /** secret -> its folded spellings, so a new share costs one secret, not all. */
  let spelled = new Map()
  /** The first MIN_EXACT letters -> spellings that begin with them. */
  let table = new Map()
  const build = (list) => {
    const next = new Map()
    table = new Map()
    for (const value of list) {
      if (typeof value !== 'string' || value.trim().length < MIN_EXACT || next.has(value)) continue
      const spellings = spelled.get(value) ?? [...new Set(spellingsOf(value).map(foldCase))]
      next.set(value, spellings)
      for (const spelling of spellings) {
        const head = spelling.slice(0, MIN_EXACT)
        const same = table.get(head)
        if (same) same.push(spelling)
        else table.set(head, [spelling])
      }
    }
    spelled = next
    values = [...list]
  }
  return (list, text) => {
    if (!values || list.length !== values.length || list.some((value, index) => value !== values[index])) build(list)
    if (!table.size) return text
    const folded = foldCase(text)
    let out = ''
    let copied = 0
    let from = -1
    let to = 0
    for (let at = 0; at + MIN_EXACT <= folded.length; at += 1) {
      const same = table.get(folded.slice(at, at + MIN_EXACT))
      if (!same) continue
      let end = 0
      for (const spelling of same) if (spelling.length > end && folded.startsWith(spelling, at)) end = spelling.length
      if (!end) continue
      // Secrets that overlap go as one piece.
      if (from >= 0 && at < to) { to = Math.max(to, at + end); continue }
      if (from >= 0) { out += text.slice(copied, from) + SECRET; copied = to }
      from = at
      to = at + end
    }
    return from < 0 ? text : `${out}${text.slice(copied, from)}${SECRET}${text.slice(to)}`
  }
}

// ---------------------------------------------------------------- names (journal only)

const NOTE_FILE = /\.(?:md|markdown|mdown|famd|fanote|pdf|png|jpe?g|gif|webp|svg|heic|bmp|story|html?|json|txt|csv|docx?|pptx?|xlsx?|od[tsp]|rtf|mp3|wav|m4a|mp4|webm|zip|onetoc2|one|onepkg|excalidraw)$/iu
const FILE_WORDS = NOTE_FILE.source.slice(3, -2).replace(/^\?:/u, '')
const MARKS = '„“”"«»'
const DOUBLE = new RegExp(`„([^${MARKS}]*)[“”]|«([^${MARKS}]*)»|»([^${MARKS}]*)«|“([^${MARKS}]*)”|"([^${MARKS}]*)"`, 'gu')
const ANY_DOUBLE = new RegExp(`[${MARKS}]`, 'u')
// An apostrophe inside a word opens and closes nothing.
const SINGLE = /(?<![\p{L}\p{N}])['‚‘’‹›`´]((?:[^'‘’‹›`´\n]|['’](?=\p{L})){0,400})['‘’‹›`´](?![\p{L}\p{N}])/gu
const OPEN_SINGLE = /(?<![\p{L}\p{N}])['‚‘’‹›`´](?=[\p{L}\p{N}])[^\n]*/gu
/** Quoted parts become what `nameOf` says. Marks that do not pair up (a name with quotes in it, a cut text) take the rest of the line with them. */
const unquote = (line, nameOf) => {
  const named = (...found) => nameOf(found.slice(1, 6).find((part) => part !== undefined) ?? '')
  const double = ANY_DOUBLE.test(line.replace(DOUBLE, '')) ? `${line.slice(0, line.search(ANY_DOUBLE))}…` : line.replace(DOUBLE, named)
  return double.replace(SINGLE, (_whole, inner) => nameOf(inner)).replace(OPEN_SINGLE, '…')
}
const ADDRESS = /(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{1,20}:\/\/[^\s)"'<>]+|\bwww\.[^\s)"'<>]+/giu
const EMAIL = /(?<![\p{L}\p{N}._%+-])[\p{L}\p{N}._%+-]+@[\p{L}\p{N}._-]+/gu
const IP = /\[[0-9a-f:.]{2,45}\](?::\d{1,5})?|\b\d{1,3}(?:\.\d{1,3}){3}(?::\d{1,5})?\b|(?<![\w:])(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}(?![\w:])/giu
const ABSOLUTE = /(?:(?<![A-Za-z])[A-Za-z]:[\\/]|\\\\[^\s\\]+\\|~\/|(?<![\p{L}\p{N}])\/(?=[^\s/]))[^\n,;<>|?*"]*/gu
/** From the last sign that ends a phrase up to a file ending: a name may hold spaces. */
const FILE = new RegExp(`[^\\n,;:()<>|]*\\.(?:${FILE_WORDS})\\b`, 'giu')
const RELATIVE = /(?<![^\s\\/<>])[^\s\\/<>]+(?:[\\/][^\s\\/<>]+)+[\\/]?/gu

/** `{p1}` in a sentence template; its value travels on its own as a pseudonym. */
const PLACEHOLDER = /^\{[a-z]\d{1,2}\}$/u
/** Fixed words and codes of the program: never a sentence. */
const PLAIN_WORD = /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,39}$/u

/**
 * `secrets`: returns the secrets held in memory right now; they are replaced in every spelling.
 * `pseudonyms`: see pseudonyms.cjs. Without them names become `…`.
 */
function createRedactor({ secrets = () => [], pseudonyms = null, appRoots = [] } = {}) {
  const withoutSecrets = createFinder()
  const clean = (input) => {
    let held
    // Failing to list the secrets must not let one through: the caller gets nothing instead.
    try { held = Array.from(secrets()) } catch { return SECRET }
    const cut = input.length > MAX_TEXT + CUT_MARGIN
    let text = cut ? input.slice(0, MAX_TEXT + CUT_MARGIN) : input
    text = withoutSecrets(held, text)
    text = applyPatterns(text)
    // The cut can go through a secret, and half of one matches nothing: the end goes too.
    return cut ? text.slice(0, -CUT_MARGIN) : text
  }

  /** Content that goes out: without secrets, with hidden characters made visible. */
  const text = (input, max = MAX_TEXT) => {
    const source = typeof input === 'string' ? input : String(input ?? '')
    // Hidden characters could split a secret in two, so it is looked for with and without them.
    HIDDEN.lastIndex = 0
    let out = clean(source)
    // Letters in two parts (NFD, as macOS writes them) hide a word from the rules. The text itself stays as it is written.
    const whole = out.normalize('NFC')
    if (whole !== out) { const cleaned = clean(whole); if (cleaned !== whole) out = cleaned }
    if (HIDDEN.test(out)) {
      HIDDEN.lastIndex = 0
      const bare = out.replace(HIDDEN, '')
      const cleanedBare = clean(bare)
      out = cleanedBare === bare ? escapeHidden(out) : cleanedBare
    }
    HIDDEN.lastIndex = 0
    return out.length > max ? `${out.slice(0, Math.max(0, max - 1))}…` : out
  }

  const nameOf = (value) => {
    const name = value.trim()
    if (!name) return ''
    if (!pseudonyms) return '…'
    return NOTE_FILE.test(name) && !/^(?:[A-Za-z]:|[\\/~])/u.test(name) ? pseudonyms.note(name) : '…'
  }

  /**
   * Text of the program for the journal: also without names, paths, quoted parts and addresses. A bare name in the
   * middle of a sentence cannot be told from a word, so nothing a person typed may be passed here, only sentences and
   * words of the program (use a pseudonym for the name, or error() for what was thrown).
   */
  const log = (input, max = 300) => {
    let out = text(input, 4000).normalize('NFC')
    if (PLAIN_WORD.test(out) && !NOTE_FILE.test(out)) return out.slice(0, max)
    out = out
      .replace(ADDRESS, '[address]')
      .replace(EMAIL, '[email]')
    out = out.split('\n').map((line) => unquote(line, (inner) => (inner === SECRET ? SECRET : PLACEHOLDER.test(inner) ? `„${inner}“` : nameOf(inner) || '…'))).join('\n')
      .replace(IP, '[ip]')
      .replace(ABSOLUTE, '[path]')
      .replace(FILE, (name) => ` ${nameOf(name.trim())}`)
      .replace(RELATIVE, (whole) => (/^(?:\d+\/\d+|n\/a|km\/h)$/iu.test(whole) ? whole : '[path]'))
      .replace(/\s+/gu, ' ')
      .trim()
    return out.length > max ? `${out.slice(0, max - 1)}…` : out
  }

  /**
   * An error for the journal: class, code, system call, the places in the app's own files and a hash that groups equal
   * ones. The message itself only when it is one of the engine's fixed sentences: any other can hold a name.
   */
  const error = (reason) => {
    const source = reason && typeof reason === 'object' ? reason : {}
    let stack = ''
    let message = ''
    try { stack = typeof source.stack === 'string' ? source.stack : ''; message = typeof source.message === 'string' ? source.message : typeof reason === 'string' ? reason : '' } catch { /* a getter that throws */ }
    // The message is part of the stack text and could imitate a frame.
    if (message && stack.includes(message)) stack = stack.slice(stack.indexOf(message) + message.length)
    // Far more than the few frames that are kept; a huge line would take seconds to look through.
    stack = stack.slice(0, 40_000).split('\n').slice(0, 60).map((line) => line.slice(0, 500)).join('\n')
    const described = diagnostics.describeMainError({ name: source.name, code: source.code, stack }, { appRoots })
    const syscall = typeof source.syscall === 'string' && /^[a-z][a-z0-9_]{1,23}$/u.test(source.syscall) ? source.syscall : ''
    const fixed = diagnostics.safeErrorMessage(message)
    return {
      type: described.class,
      ...(described.code ? { code: described.code } : {}),
      ...(syscall ? { syscall } : {}),
      ...(fixed ? { msg: fixed } : {}),
      ...(described.frames.length ? { at: described.frames.map((frame) => `${frame.file}:${frame.line}${frame.fn ? ` ${frame.fn}` : ''}`) } : {}),
      hash: described.hash,
    }
  }

  /** Any value for an answer: secret keys lose their value, every string goes through text(), bytes become a count. */
  const value = (input) => {
    let left = MAX_ITEMS
    const seen = new Set()
    const walk = (item, depth, key) => {
      left -= 1
      if (left < 0 || depth > MAX_DEPTH) return '…'
      if (item === null || item === undefined || typeof item === 'boolean') return item
      if (typeof item === 'number') return Number.isFinite(item) ? item : null
      if (typeof item === 'bigint') return item.toString()
      if (typeof item === 'string') return key !== undefined && isSecretKey(key) && item !== '' ? SECRET : text(item)
      if (typeof item !== 'object') return undefined
      if (ArrayBuffer.isView(item) || item instanceof ArrayBuffer) return `[${item.byteLength} bytes]`
      if (item instanceof Date) return Number.isNaN(item.getTime()) ? null : item.toISOString()
      if (item instanceof Error) return error(item)
      if (seen.has(item)) return '…'
      seen.add(item)
      try {
        if (Array.isArray(item)) return item.map((entry) => walk(entry, depth + 1, key) ?? null)
        if (item instanceof Set) return walk([...item], depth + 1, key)
        const entries = item instanceof Map ? [...item].map(([name, entry]) => [String(name), entry]) : Object.keys(item).map((name) => [name, item[name]])
        const out = {}
        for (const [name, entry] of entries) {
          // Below a secret key everything is secret, whatever the inner names are.
          const cleaned = walk(entry, depth + 1, key !== undefined && isSecretKey(key) ? key : name)
          if (cleaned !== undefined) Object.defineProperty(out, text(name, 400), { value: cleaned, enumerable: true, configurable: true, writable: true })
        }
        return out
      } finally {
        seen.delete(item)
      }
    }
    return walk(input, 0)
  }

  return { text, log, error, value }
}

const SECRET_KEY = new RegExp(`(?:^|[_.\\-\\s]|[a-z0-9](?=[A-Z]))(?:${SECRET_WORD.slice(3, -1)}|jwt|bearer|pin|otp|mnemonic|k)s?$`, 'u')
const SECRET_KEY_LOOSE = /pass(?:word|wort|wd|phrase|code)|kennwort|secret|geheimnis|token|api[_-]?key|access[_-]?key|private[_-]?key|owner[_-]?key|vault[_-]?key|device[_-]?key|recovery|credential|authorization|cookie|jwt|bearer|mnemonic|nonce/iu
/** Whether `clean` would take something out of it. In pieces that overlap: it cuts what is too long. */
const hasSecret = (clean, words) => {
  const count = (value) => value.split(SECRET).length
  for (let from = 0; from === 0 || from < words.length; from += 900_000) { const part = words.slice(from, from + 950_000); if (count(clean(part)) > count(part)) return true }
  return false
}

/** A property name whose string value is never shown. Numbers and booleans under it are (`maxTokens`, `hasPassword`). */
const isSecretKey = (name) => {
  const key = String(name).normalize('NFC')
  return SECRET_KEY_LOOSE.test(key) || SECRET_KEY.test(key) || SECRET_KEY.test(key.toLowerCase())
}

module.exports = { NOTE_FILE, PLAIN_WORD, SECRET, createRedactor, escapeHidden, hasSecret, isSecretKey, looksRandom }

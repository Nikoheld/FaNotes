// Anonymized page shapes of Schulnetz pages that broke a read, so new variants (maintenance, expired
// session, Microsoft sign-in pages, changed grade/timetable/absence/start layouts) can become test
// fixtures. Only pages the server already fetched are looked at: this module wraps the fetch the poller
// already uses and never sends a request itself.
//
// What is kept: the element tree, tag names, attribute names, safe identifier values (id/class/name/type/…),
// URL paths with parameter names (values only for pageid/mode/ansicht), the status code and content type, and a
// short list of Schulnetz/Microsoft UI words. Everything else becomes a placeholder: text is masked letter by
// letter (x/X/9), emails become [email], dates/times/grades fixed values, scripts/styles/comments are dropped,
// form values, hidden fields, cookies and headers are never stored. Captures live under <root>/captures (0700,
// files 0600), are deduplicated by shape, capped and deleted after 30 days. Nothing is served over HTTP.

import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { resolve } from 'node:path'
import { writeFileAtomic } from './atomic-file.mjs'
import { kontoStatementRead, microsoftLoginHost, parseTeacherAbsences, parseWeekSpan, readAbsenceStatement, schoolHostAllowed, sessionProblem } from './schulnetz-logic.mjs'

export const CAPTURE_LIMITS = Object.freeze({
  maxFiles: 300,
  maxBytes: 20 * 1024 * 1024,
  maxAgeMs: 30 * 24 * 60 * 60 * 1000,
  // Input beyond this is cut before anonymizing; output beyond this is cut after.
  maxInputChars: 512 * 1024,
  maxOutputChars: 256 * 1024,
  maxNodes: 30_000,
  maxDepth: 120,
  maxTextChars: 200,
  // Anonymizing is the expensive part: at most this many pages per hour, at most this many waiting.
  maxPerHour: 60,
  maxQueue: 8,
  pruneEveryMs: 6 * 60 * 60 * 1000,
})

export const CAPTURE_DIR = 'captures'
const FILE_PATTERN = /^([0-9a-f]{16})-([0-9a-z]{1,12})\.json$/u

// ---------------------------------------------------------------------------------------------------------
// Anonymizer

/**
 * UI words of Schulnetz and Microsoft pages that parsers and humans need. Never names or data. Lower case. A word that
 * is also a surname or first name (Zimmer, Schüler, Grund, Raum, Klassen, Back, Pick, More, An) is masked instead.
 */
const VOCABULARY = new Set(`
noten note notendurchschnitt durchschnitt notenblatt details zur zum datum von bis thema kurs kurse fach gewicht gewichtung
bewertung bezeichnung semester schuljahr klasse aktuelle letzten letzte weiter zurück zurueck total anzahl
absenzen absenz absenzmeldungen absenzmeldung absenzpunkte offene entschuldigt unentschuldigt bestätigt bestaetigt
bestätigen quittiert erfasst status bemerkung lektion lektionen termine termin terminliste agenda prüfungsplan
pruefungsplan prüfung prüfungen pruefung pruefungen stundenplan zeit start startseite konto kontoauszug saldo
betrag mitteilung mitteilungen lehrperson lehrpersonen abwesende exkursion vertretung vertretungen ausfall entfällt
verschoben hausaufgaben ferien wartungsarbeiten wartung wegen maintenance mode temporarily unavailable inaktivitätslimit
inaktivitaetslimit überschritten ueberschritten ip-adresse system zurückgewiesen zurueckgewiesen login anmelden anmeldung
angemeldet abmelden logout erfolgreich passwort kennwort benutzername benutzer sitzung abgelaufen fehler error seite
nicht kein keine bitte später spaeter wieder versuchen der die das den dem des und oder für fuer mit im in auf zu ist
sind wurde vom ihre ihr sie haben wird werden ein eine einer schülerinnen schülerplan schuelerinnen
sign signin password enter email phone next stay signed yes no account forgot microsoft organization verify
identity approve request code authenticator information required help cancel continue use another options
javascript enabled terms privacy cookies redirecting working please wait problem sorry trouble signing you your to the
of for and or not is are be was we with this ja nein abbrechen bleiben auswählen identität überprüfen
`.trim().split(/\s+/u))

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr', 'keygen'])
const DROP_CONTENT_TAGS = new Set(['script', 'style', 'noscript', 'template', 'svg', 'math', 'object', 'iframe'])
const TEXT_CONTENT_TAGS = new Set(['textarea', 'title'])
/** Opening one of these closes an open element of the listed kinds first (the parts of HTML's implied end tags that matter for tables and lists). */
const IMPLIED_CLOSE = {
  tr: ['td', 'th', 'tr'],
  td: ['td', 'th'],
  th: ['td', 'th'],
  li: ['li'],
  option: ['option'],
  p: ['p'],
  dt: ['dt', 'dd'],
  dd: ['dt', 'dd'],
  thead: ['td', 'th', 'tr', 'thead', 'tbody', 'tfoot'],
  tbody: ['td', 'th', 'tr', 'thead', 'tbody', 'tfoot'],
  tfoot: ['td', 'th', 'tr', 'thead', 'tbody', 'tfoot'],
}
/** These stop the implied closing, so a nested table's cells do not close the outer row. */
const SCOPE_TAGS = new Set(['table', 'ul', 'ol', 'select', 'dl', 'html', 'body'])

const TOKEN_ATTRS = new Set(['id', 'class', 'name', 'for', 'type', 'role', 'method', 'rel', 'scope', 'target', 'lang', 'xml:lang', 'dir', 'align', 'valign', 'autocomplete', 'http-equiv', 'charset', 'enctype', 'inputmode', 'headers', 'form', 'list', 'aria-hidden', 'aria-live', 'aria-labelledby', 'aria-describedby', 'aria-expanded', 'data-role', 'data-toggle'])
const NUMBER_ATTRS = new Set(['colspan', 'rowspan', 'width', 'height', 'border', 'cellpadding', 'cellspacing', 'size', 'maxlength', 'minlength', 'tabindex', 'span', 'cols', 'rows', 'start', 'aria-level'])
const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'background', 'poster', 'cite', 'data', 'longdesc', 'codebase', 'xmlns'])
const TEXT_ATTRS = new Set(['title', 'alt', 'placeholder', 'aria-label', 'label', 'summary'])
/** Query parameters whose values are page types, not people: pageid 21311 is the grades page for everyone. */
const KEEP_PARAM_VALUES = {
  pageid: /^\d{1,6}$/u,
  mode: /^\d{1,3}$/u,
  ansicht: /^[a-z]{1,30}$/u,
  response_type: /^[a-z_ ]{1,20}$/u,
  response_mode: /^[a-z_]{1,20}$/u,
  prompt: /^[a-z_]{1,20}$/u,
  sso_reload: /^(?:true|false)$/u,
}

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', auml: 'ä', ouml: 'ö', uuml: 'ü', Auml: 'Ä', Ouml: 'Ö', Uuml: 'Ü', szlig: 'ß', eacute: 'é', egrave: 'è', agrave: 'à', ndash: '–', mdash: '—', commat: '@', period: '.', hellip: '…' }

const decodeEntities = (text) => String(text).replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});?/giu, (whole, code) => {
  if (code[0] === '#') {
    const point = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
    if (!Number.isFinite(point) || point <= 0 || point > 0x10ffff) return ' '
    try { return String.fromCodePoint(point) } catch { return ' ' }
  }
  return Object.hasOwn(NAMED_ENTITIES, code) ? NAMED_ENTITIES[code] : whole
})

const escapeHtml = (text) => String(text).replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;')

/** A short identifier without long digit runs: kept. Anything that could be a number, token or name with dots/@ is not. */
export const safeToken = (token, { dots = false } = {}) => {
  const value = String(token || '')
  if (!value || value.length > 40) return false
  if (!(dots ? /^[A-Za-z0-9_.-]+$/u : /^[A-Za-z0-9_-]+$/u).test(value)) return false
  if (!/[A-Za-z]/u.test(value)) return false
  const runs = value.match(/\d+/gu) || []
  if (runs.length > 2 || runs.some((run) => run.length > 2)) return false
  // Hex-looking strings (session ids, hashes) even with few digits.
  if (/^[0-9a-f]{8,}$/iu.test(value) && /\d/u.test(value)) return false
  // Long mixed-case strings without separators look like tokens, not class names.
  if (value.length >= 16 && !/[-_.]/u.test(value) && /[a-z]/u.test(value) && /[A-Z]/u.test(value.slice(1))) return false
  return true
}

const maskChars = (word) => {
  let out = ''
  for (const char of word) {
    if (/\p{Lu}/u.test(char)) out += 'X'
    else if (/\p{L}/u.test(char)) out += 'x'
    else if (/\p{N}/u.test(char)) out += '9'
    else if (char === '@') out += '_'
    else if (/[\p{P}\p{S}]/u.test(char)) out += char
    else out += '_'
  }
  return out
}

/** One word of page text: a UI word stays, data keeps only its shape. */
const maskWord = (word) => {
  const parts = /^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/su.exec(word)
  const lead = parts?.[1] || ''
  const core = parts?.[2] || ''
  const tail = parts?.[3] || ''
  if (!core) return maskChars(word)
  if (word.includes('@')) return '[email]'
  if (/^(?:https?:)?\/\//iu.test(core) || /^www\./iu.test(core)) return `${maskChars(lead)}[url]${maskChars(tail)}`
  let masked
  if (VOCABULARY.has(core.toLowerCase())) masked = core
  else if (/^AADSTS\d{5,6}$/u.test(core)) masked = core
  else if (/^\d{1,2}\.\d{1,2}\.\d{4}$/u.test(core)) masked = '01.01.2000'
  else if (/^\d{1,2}\.\d{1,2}\.\d{2}$/u.test(core)) masked = '01.01.00'
  else if (/^\d$/u.test(core)) masked = '4'
  else if (/^\d[.,]\d{1,3}$/u.test(core)) masked = `4${core[1]}${'5'.repeat(core.length - 2)}`
  else if (/^\d{1,2}\.\d{1,2}\.?$/u.test(core)) masked = '01.01'
  else if (/^\d{4}-\d{2}-\d{2}$/u.test(core)) masked = '2000-01-01'
  else if (/^\d{1,2}:\d{2}(?::\d{2})?$/u.test(core)) masked = core.length > 5 ? '08:00:00' : '08:00'
  else masked = maskChars(core)
  return `${maskChars(lead)}${masked}${maskChars(tail)}`
}

/** Page text as placeholders. Whitespace runs become one space. */
export const maskText = (raw, limit = CAPTURE_LIMITS.maxTextChars) => {
  const text = decodeEntities(raw).replace(/[\s ]+/gu, ' ').trim()
  if (!text) return ''
  let out = ''
  let more = false
  for (const word of text.split(' ')) {
    if (out.length >= limit) { more = true; break }
    out += `${out ? ' ' : ''}${maskWord(word)}`
  }
  if (out.length > limit) { out = out.slice(0, limit); more = true }
  return more ? `${out}[+]` : out
}

const TENANT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu

/**
 * A link without anything personal: the host only when it is the school or Microsoft sign-in, path segments only
 * when they are plain names, parameter names with `_` for values (except page types such as pageid). No fragment
 * text, no user info, no port.
 */
export const scrubUrl = (value) => {
  const raw = decodeEntities(String(value ?? '')).trim()
  if (!raw) return ''
  const scheme = /^([a-z][a-z0-9+.-]{0,20}):/iu.exec(raw)?.[1]?.toLowerCase() || ''
  if (scheme && scheme !== 'http' && scheme !== 'https') return /^[a-z]+$/u.test(scheme) && scheme.length <= 12 ? `${scheme}:_` : '_:_'
  if (raw.startsWith('#')) return '#_'
  const absolute = Boolean(scheme) || raw.startsWith('//')
  let parsed
  try { parsed = new URL(raw, 'https://relative.invalid/') } catch { return '_' }
  let prefix = ''
  if (absolute) {
    const host = parsed.hostname.toLowerCase()
    const known = schoolHostAllowed(host) || microsoftLoginHost(host)
    prefix = `${parsed.protocol === 'http:' ? 'http' : 'https'}://${known ? host : 'host.invalid'}`
    // Another site's path and query say nothing about Schulnetz and may say something about a person.
    if (!known) return `${prefix}/_`
  }
  const relativePath = !absolute && !raw.startsWith('/')
  const segments = parsed.pathname.split('/').map((segment) => {
    if (!segment) return segment
    let decoded = segment
    try { decoded = decodeURIComponent(segment) } catch { decoded = segment }
    if (TENANT.test(decoded)) return '_tenant'
    // A plain name, optionally with a file extension (index.php, v2.0); not dotted names like first.last.
    if (/^v\d{1,2}\.\d{1,2}$/u.test(decoded)) return decoded
    const stem = /^(.*?)(\.(?:php|html?|aspx|srf|js|css|json|xml|ics|png|jpe?g|gif|svg|ico|woff2?))?$/iu.exec(decoded)
    return safeToken(stem[1]) && !stem[1].includes('.') ? decoded : '_'
  })
  let path = segments.join('/')
  if (relativePath) path = path.replace(/^\//u, '')
  const params = []
  for (const [name, paramValue] of parsed.searchParams) {
    if (params.length >= 20) break
    if (!safeToken(name)) { params.push('_=_'); continue }
    const keep = KEEP_PARAM_VALUES[name.toLowerCase()]
    params.push(`${name}=${keep && keep.test(paramValue) ? paramValue : '_'}`)
  }
  const query = params.length ? `?${params.join('&')}` : (parsed.search ? '?_' : '')
  return `${prefix}${path}${query}${parsed.hash ? '#_' : ''}`
}

const attributeValue = (tag, name, value, attrs) => {
  if (value == null) return null
  if (TOKEN_ATTRS.has(name)) {
    const tokens = decodeEntities(value).trim().split(/\s+/u).filter(Boolean).slice(0, 12)
    return tokens.map((token) => (safeToken(token) ? token : '_')).join(' ')
  }
  if (NUMBER_ATTRS.has(name)) return /^\d{1,3}(?:%|px)?$/u.test(value.trim()) ? value.trim() : '_'
  if (URL_ATTRS.has(name)) return scrubUrl(value)
  if (TEXT_ATTRS.has(name) && !(tag === 'input' && attrs.type === 'hidden')) return maskText(value, 60)
  return '_'
}

const SCRIPT_MARKERS = [
  ['ConvergedSignIn', /ConvergedSignIn/u],
  ['ConvergedTFA', /ConvergedTFA/u],
  ['ConvergedError', /ConvergedError/u],
  ['ProofUp', /ProofUp/u],
  ['Kmsi', /KmsiInterrupt/u],
  ['sso_reload', /sso_reload/iu],
  ['scheduler', /scheduler/iu],
  ['xajax', /xajax/iu],
]

/** A rough size (two leading digits) so the length of a name inside a dropped block does not show. */
const roughSize = (length) => {
  if (length < 100) return String(length ? Math.max(10, Math.round(length / 10) * 10) : 0)
  const step = 10 ** (String(length).length - 2)
  return String(Math.round(length / step) * step)
}

/** What a dropped script said without its content: rough size, sign-in markers, Microsoft page id and error codes. */
const scriptSummary = (content) => {
  const text = String(content || '')
  const markers = SCRIPT_MARKERS.filter(([, pattern]) => pattern.test(text)).map(([name]) => name)
  const pgid = /"pgid"\s*:\s*"([A-Za-z]{1,40})"/u.exec(text)?.[1]
  if (pgid && !markers.includes(`pgid:${pgid}`)) markers.push(`pgid:${pgid}`)
  const codes = [...new Set([...text.matchAll(/AADSTS(\d{5,6})/gu), ...text.matchAll(/"sErrorCode"\s*:\s*"(\d{4,6})"/gu)].map((match) => match[1]))].slice(0, 4)
  for (const code of codes) markers.push(`code:${code}`)
  return `[script ~${roughSize(text.length)} chars${markers.length ? ` ${markers.join(',')}` : ''}]`
}

/** Tag and attribute names as they may appear in the output. */
const tagName = (raw) => {
  const name = String(raw || '').toLowerCase()
  return /^[a-z][a-z0-9_:-]{0,30}$/u.test(name) && !/\d{3}/u.test(name) ? name : 'x-tag'
}
const OTHER_ATTRS = new Set(['style', 'value', 'checked', 'selected', 'disabled', 'readonly', 'required', 'multiple', 'hidden', 'nowrap', 'content', 'nonce', 'integrity', 'crossorigin', 'async', 'defer', 'novalidate', 'autofocus', 'srcset', 'sizes', 'media', 'accept', 'accept-charset', 'pattern', 'min', 'max', 'step', 'spellcheck', 'translate', 'draggable', 'contenteditable', 'referrerpolicy', 'loading', 'bgcolor', 'color', 'face', 'clear', 'frame', 'rules', 'shape', 'coords', 'usemap', 'ismap', 'datetime', 'dirname', 'wrap', 'xmlns:xlink', 'version', 'encoding'])
/** Known attribute names stay; data-* loses its suffix; anything else (it could be built from data) becomes x-attr. */
const attrName = (raw) => {
  const name = String(raw || '').toLowerCase()
  if (TOKEN_ATTRS.has(name) || NUMBER_ATTRS.has(name) || URL_ATTRS.has(name) || TEXT_ATTRS.has(name) || OTHER_ATTRS.has(name)) return name
  if (/^on(?:click|dblclick|load|unload|beforeunload|change|submit|reset|focus|blur|input|select|keyup|keydown|keypress|mouseover|mouseout|mousedown|mouseup|mouseenter|mouseleave|error|resize|scroll|contextmenu|touchstart|touchend)$/u.test(name)) return name
  if (/^aria-(?:hidden|live|label|labelledby|describedby|expanded|controls|current|selected|checked|disabled|haspopup|level|required|invalid|atomic|busy|modal|pressed|readonly|sort|valuenow|valuemin|valuemax|owns|role|roledescription|autocomplete|orientation|multiselectable|posinset|setsize|colcount|rowcount|colindex|rowindex)$/u.test(name)) return name
  if (name.startsWith('data-')) return 'data-_'
  return 'x-attr'
}

// One step inside a start tag: its end (`>` or `/>`), an attribute with an optional value, or a stray `/`.
const ATTRIBUTE_STEP = /\s*(?:(\/?>)|([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"?|'([^']*)'?|([^\s>]*)))?|(\/))/y

/** Attributes of one start tag, read up to its `>`. Returns the attribute list, where the tag ends and whether it self-closes. */
const readAttributes = (html, from) => {
  const attrs = []
  let pos = from
  const length = html.length
  while (pos < length) {
    ATTRIBUTE_STEP.lastIndex = pos
    const step = ATTRIBUTE_STEP.exec(html)
    if (!step || step[0].length === 0) break
    pos = ATTRIBUTE_STEP.lastIndex
    if (step[1]) return { attrs, end: pos, selfClosing: step[1] === '/>' }
    if (step[6]) continue
    if (attrs.length < 40) attrs.push([step[2], step[3] ?? step[4] ?? step[5] ?? null])
  }
  return { attrs, end: length, selfClosing: false }
}

const CLOSE_TAG = /<\/([A-Za-z][\w:.-]*)\s*>/y
const OPEN_TAG = /<([A-Za-z][\w:.-]{0,60})/y

/** Parses leniently into a small tree. Comments, processing instructions and CDATA markers are dropped. */
const parseTree = (html) => {
  const root = { tag: '#root', attrs: [], children: [] }
  const stack = [root]
  let nodes = 0
  let pos = 0
  let truncated = false
  const length = html.length
  const top = () => stack[stack.length - 1]
  const addText = (text) => {
    if (!text) return
    const parent = top()
    const last = parent.children[parent.children.length - 1]
    if (last && last.text != null) last.text += text
    else parent.children.push({ text })
  }
  const closeTo = (name) => {
    for (let index = stack.length - 1; index > 0; index -= 1) {
      if (stack[index].tag === name) { stack.length = index; return true }
      if (SCOPE_TAGS.has(stack[index].tag) && stack[index].tag !== name) return false
    }
    return false
  }
  while (pos < length) {
    if (nodes >= CAPTURE_LIMITS.maxNodes) { truncated = true; break }
    const lt = html.indexOf('<', pos)
    if (lt < 0) { addText(html.slice(pos)); break }
    if (lt > pos) addText(html.slice(pos, lt))
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4)
      pos = end < 0 ? length : end + 3
      continue
    }
    if (html.startsWith('<![CDATA[', lt)) {
      const end = html.indexOf(']]>', lt + 9)
      addText(html.slice(lt + 9, end < 0 ? length : end))
      pos = end < 0 ? length : end + 3
      continue
    }
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const end = html.indexOf('>', lt)
      const declaration = html.slice(lt, end < 0 ? length : end + 1)
      if (/^<!doctype\s+html/iu.test(declaration)) root.children.push({ declaration: '<!DOCTYPE html>' })
      else if (/^<\?xml\b/iu.test(declaration)) root.children.push({ declaration: '<?xml version="1.0"?>' })
      pos = end < 0 ? length : end + 1
      continue
    }
    if (html[lt + 1] === '/') {
      CLOSE_TAG.lastIndex = lt
      const match = CLOSE_TAG.exec(html)
      if (match) {
        closeTo(tagName(match[1]))
        pos = lt + match[0].length
      } else {
        const end = html.indexOf('>', lt)
        pos = end < 0 ? length : end + 1
      }
      continue
    }
    OPEN_TAG.lastIndex = lt
    const open = OPEN_TAG.exec(html)
    if (!open) { addText('<'); pos = lt + 1; continue }
    const name = tagName(open[1])
    const { attrs, end, selfClosing } = readAttributes(html, lt + open[0].length)
    pos = end
    nodes += 1
    for (const closes of IMPLIED_CLOSE[name] || []) {
      for (let index = stack.length - 1; index > 0; index -= 1) {
        if (SCOPE_TAGS.has(stack[index].tag)) break
        if (stack[index].tag === closes) { stack.length = index; break }
      }
    }
    const node = { tag: name, attrs, children: [] }
    if (DROP_CONTENT_TAGS.has(name) || TEXT_CONTENT_TAGS.has(name)) {
      let closeAt = -1
      if (!selfClosing) {
        const closer = new RegExp(`</${open[1].replace(/[^\w:-]/gu, '')}`, 'giu')
        closer.lastIndex = pos
        closeAt = closer.exec(html)?.index ?? -1
      }
      const content = selfClosing ? '' : html.slice(pos, closeAt < 0 ? length : closeAt)
      if (DROP_CONTENT_TAGS.has(name)) node.dropped = name === 'script' ? scriptSummary(content) : `[${name} ~${roughSize(content.length)} chars]`
      else node.children.push({ text: content })
      top().children.push(node)
      if (!selfClosing) {
        const after = closeAt < 0 ? length : html.indexOf('>', closeAt)
        pos = after < 0 ? length : after + 1
      }
      continue
    }
    top().children.push(node)
    if (!selfClosing && !VOID_TAGS.has(name)) {
      if (stack.length >= CAPTURE_LIMITS.maxDepth) { truncated = true; continue }
      stack.push(node)
    }
  }
  return { root, truncated }
}

/** A short stable hash for tree signatures (not for security). */
const shortHash = (text) => {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36)
}

/** Repeated rows (period 1 to 3, like a course row and its detail row) count once, so 8 and 12 grades share a shape. */
const foldRepeats = (signatures) => {
  const out = []
  for (const signature of signatures) {
    out.push(signature)
    for (let period = 1; period <= 3; period += 1) {
      if (out.length < period * 2) break
      let same = true
      for (let index = 1; index <= period; index += 1) {
        if (out[out.length - index] !== out[out.length - index - period]) { same = false; break }
      }
      if (same) { out.length -= period; break }
    }
  }
  return out
}

const SHAPE_ATTRS = new Set(['id', 'class', 'name', 'type', 'role', 'method'])

/** Anonymizes the tree into HTML and a structure signature that ignores the masked data. */
const render = (root) => {
  const lines = []
  let size = 0
  let cut = false
  const push = (depth, line) => {
    if (cut) return
    const text = `${' '.repeat(Math.min(depth, 40))}${line}`
    size += text.length + 1
    if (size > CAPTURE_LIMITS.maxOutputChars) { cut = true; lines.push('[cut]'); return }
    lines.push(text)
  }
  const visit = (node, depth) => {
    if (node.declaration) { push(depth, node.declaration); return 'decl' }
    if (node.text != null) {
      const masked = maskText(node.text)
      if (!masked) return ''
      push(depth, escapeHtml(masked))
      const words = masked.split(' ').filter((word) => VOCABULARY.has(word.replace(/[^\p{L}-]/gu, '').toLowerCase()))
      return `#${words.join(' ').slice(0, 80)}`
    }
    const attrs = {}
    for (const [name, value] of node.attrs) attrs[attrName(name)] = value
    const shown = []
    const shape = []
    for (const [raw, value] of node.attrs) {
      const name = attrName(raw)
      const clean = attributeValue(node.tag, name, value, attrs)
      shown.push(clean == null ? name : `${name}="${escapeHtml(clean)}"`)
      if (SHAPE_ATTRS.has(name) && clean != null) shape.push(`${name}=${clean}`)
      else if (URL_ATTRS.has(name) && clean) shape.push(`${name}=${clean.replace(/[?#].*$/u, '')}${/pageid=\d+/u.exec(clean)?.[0] || ''}`)
    }
    const open = `<${node.tag}${shown.length ? ` ${shown.join(' ')}` : ''}>`
    if (node.tag === '#root') {
      const children = node.children.map((child) => visit(child, depth)).filter(Boolean)
      return shortHash(foldRepeats(children).join('|'))
    }
    if (node.dropped != null) {
      push(depth, `${open}${escapeHtml(node.dropped)}</${node.tag}>`)
      return shortHash(`${node.tag}(${shape.join(',')})${node.dropped.replace(/~\d+ chars/u, '')}`)
    }
    if (VOID_TAGS.has(node.tag) && !node.children.length) {
      push(depth, open)
      return shortHash(`${node.tag}(${shape.join(',')})`)
    }
    push(depth, open)
    const children = node.children.map((child) => visit(child, depth + 1)).filter(Boolean)
    push(depth, `</${node.tag}>`)
    return shortHash(`${node.tag}(${shape.join(',')})[${foldRepeats(children).join('|')}]`)
  }
  const signature = visit(root, 0)
  return { html: lines.join('\n'), signature, cut }
}

/**
 * The anonymized page: `{ html, signature, truncated }`. `signature` changes with the element structure and the
 * kept identifiers, not with names, numbers or how many rows a table has.
 */
export const anonymizePage = (body) => {
  let text = String(body ?? '')
  let truncated = false
  if (text.length > CAPTURE_LIMITS.maxInputChars) {
    text = text.slice(0, CAPTURE_LIMITS.maxInputChars)
    truncated = true
  }
  const tree = parseTree(text)
  const rendered = render(tree.root)
  return { html: rendered.html, signature: rendered.signature, truncated: truncated || tree.truncated || rendered.cut }
}

const PAGE_MARKERS = [
  ['ConvergedSignIn', /ConvergedSignIn/u],
  ['ConvergedTFA', /ConvergedTFA/u],
  ['ProofUp', /ProofUp/u],
  ['Kmsi', /KmsiInterrupt/u],
  ['hiddenform', /name=["']?hiddenform/iu],
  ['sso_reload', /sso_reload/iu],
  ['password', /type=["']?password/iu],
  ['loginfmt', /name=["']?loginfmt/iu],
  ['pageid', /pageid=\d/iu],
  ['scheduler-data', /<data[\s>]/iu],
  ['maintenance', /wartungsarbeiten|wegen wartung|maintenance mode|temporarily unavailable/iu],
]

const cleanContentType = (value) => {
  const text = String(value || '').toLowerCase()
  const type = /^\s*([a-z]+\/[a-z0-9.+-]{1,40})/u.exec(text)?.[1] || ''
  const charset = /charset\s*=\s*["']?([a-z0-9_.:-]{1,20})/u.exec(text)?.[1] || ''
  return type ? `${type}${charset ? `; charset=${charset}` : ''}` : ''
}

const cleanReason = (reason) => String(reason || 'unknown').toLowerCase().replace(/[^a-z0-9-]/gu, '-').slice(0, 40) || 'unknown'

/** Everything stored for a calendar download: meta like a page, the calendar's shape instead of its HTML. */
const describeCalendarPage = ({ url = '', status = 0, contentType = '', location = '', body = '' } = {}) => {
  const text = String(body ?? '')
  const shape = describeCalendar(text)
  const meta = {
    status: Number(status) || 0,
    url: scrubUrl(url),
    location: location ? scrubUrl(location) : '',
    contentType: cleanContentType(contentType),
    bytes: Buffer.byteLength(text, 'utf8'),
    truncated: false,
    problem: '',
    markers: [],
    codes: [],
  }
  const hash = createHash('sha256').update(JSON.stringify([meta.status, meta.url, meta.contentType.split(';')[0], shape.hash])).digest('hex').slice(0, 16)
  return { hash, meta, calendar: shape.calendar, ics: shape.ics }
}

/** Everything stored for one page. The body itself is not part of the result. */
export const describePage = ({ url = '', status = 0, contentType = '', location = '', body = '' } = {}) => {
  const text = String(body ?? '')
  const page = text ? anonymizePage(text) : { html: '', signature: 'empty', truncated: false }
  let problem = ''
  try { problem = text || url ? sessionProblem(url, text) : '' } catch { problem = '' }
  const codes = [...new Set([...text.matchAll(/AADSTS(\d{5,6})/gu)].map((match) => match[1]))].slice(0, 4)
  const meta = {
    status: Number(status) || 0,
    url: scrubUrl(url),
    location: location ? scrubUrl(location) : '',
    contentType: cleanContentType(contentType),
    bytes: Buffer.byteLength(text, 'utf8'),
    truncated: page.truncated,
    problem,
    markers: PAGE_MARKERS.filter(([, pattern]) => pattern.test(text)).map(([name]) => name),
    codes,
  }
  // The query values that survive scrubbing (pageid, mode) are part of the page kind; the rest is not.
  const hash = createHash('sha256')
    .update(JSON.stringify([meta.status, meta.url, meta.location.replace(/\?.*$/u, ''), meta.contentType.split(';')[0], meta.markers, codes, page.signature]))
    .digest('hex')
    .slice(0, 16)
  return { hash, meta, html: page.html }
}

// ---------------------------------------------------------------------------------------------------------
// iCal (the timetable page's "Diesen Plan im iCal-Format herunterladen", pageid 22250): shape only

/** Values that are structure, not data: kept as they are. */
const ICS_KEEP_VALUE = new Set(['BEGIN', 'END', 'VERSION', 'CALSCALE', 'METHOD', 'STATUS', 'TRANSP', 'CLASS', 'ACTION', 'TZOFFSETFROM', 'TZOFFSETTO', 'PRIORITY', 'SEQUENCE'])
/** Date and time properties: only the form survives (date or date-time, UTC or local). */
const ICS_TIME = new Set(['DTSTART', 'DTEND', 'DTSTAMP', 'CREATED', 'LAST-MODIFIED', 'RECURRENCE-ID', 'EXDATE', 'RDATE', 'DUE', 'COMPLETED'])
/** Parameter values that are structure. Everything else (CN names, mail addresses, ids) is masked. */
const ICS_KEEP_PARAM = new Set(['VALUE', 'ENCODING', 'CHARSET', 'CUTYPE', 'ROLE', 'PARTSTAT', 'RSVP', 'FBTYPE', 'RELTYPE', 'LANGUAGE', 'RANGE', 'RELATED'])
const ICS_TIMEZONE = /^[A-Za-z]+(?:\/[A-Za-z_+-]+){1,2}$/u
const ICS_NAME = /^[A-Z][A-Z0-9-]{0,40}$/u

const icsTimeForm = (value) => String(value).split(',').map((part) => part.trim()
  .replace(/^\d{8}$/u, 'YYYYMMDD')
  .replace(/^\d{8}T\d{6}Z$/u, 'YYYYMMDDTHHMMSSZ')
  .replace(/^\d{8}T\d{6}$/u, 'YYYYMMDDTHHMMSS')).map((part) => (/^[YMDTHSZ]+$/u.test(part) ? part : maskChars(part))).join(',')

const icsParam = (param) => {
  const cut = param.indexOf('=')
  const name = (cut < 0 ? param : param.slice(0, cut)).toUpperCase()
  if (!ICS_NAME.test(name)) return '_'
  if (cut < 0) return name
  const value = param.slice(cut + 1)
  if (ICS_KEEP_PARAM.has(name) && /^"?[A-Za-z0-9._-]{1,20}"?$/u.test(value)) return `${name}=${value}`
  if (name === 'TZID' && ICS_TIMEZONE.test(value.replace(/"/gu, ''))) return `${name}=${value}`
  return `${name}=${maskText(value, 40)}`
}

/** One content line (already unfolded) as name, kept parameters and a masked value. */
const icsLine = (line) => {
  const colon = line.search(/:(?=(?:[^"]*"[^"]*")*[^"]*$)/u)
  if (colon < 0) return { name: '_', text: '_' }
  const [rawName, ...params] = line.slice(0, colon).split(';')
  const name = rawName.toUpperCase()
  if (!ICS_NAME.test(name)) return { name: '_', text: '_' }
  const value = line.slice(colon + 1)
  let shown
  if (ICS_KEEP_VALUE.has(name) && /^[A-Za-z0-9.:+/-]{0,40}$/u.test(value)) shown = value
  else if (ICS_TIME.has(name)) shown = icsTimeForm(value)
  else if ((name === 'TZID' || name === 'X-WR-TIMEZONE' || name === 'TZNAME') && (ICS_TIMEZONE.test(value) || /^[A-Z]{3,5}$/u.test(value))) shown = value
  else if (name === 'RRULE') shown = value.split(';').map((part) => { const [key, val = ''] = part.split('='); return /^(FREQ|INTERVAL|BYDAY|WKST|BYMONTH|BYSETPOS)$/u.test(key) && /^[A-Z0-9,+-]{0,30}$/u.test(val) ? `${key}=${val}` : `${maskChars(key)}=${maskChars(val)}` }).join(';')
  else shown = maskText(value.replace(/\\[nN]/gu, ' ').replace(/\\([,;\\])/gu, '$1'), 80)
  return { name, text: `${[name, ...params.map(icsParam)].join(';')}:${shown}` }
}

/**
 * What a calendar file looks like, without its content: property names, parameters, the form of dates and
 * times, counts, and the header plus the first few events with every value masked. Summaries, rooms, teachers,
 * descriptions, ids and the dates themselves never survive. For designing a parser later, not for reading.
 */
export const describeCalendar = (body, { events: keepEvents = 6, maxLines = 400 } = {}) => {
  const text = String(body ?? '').slice(0, CAPTURE_LIMITS.maxInputChars * 2)
  const lines = text.replace(/\r\n|\r/gu, '\n').replace(/\n[ \t]/gu, '').split('\n').filter((line) => line.trim())
  const out = []
  const names = new Map()
  const timeForms = new Map()
  const components = new Map()
  let events = 0
  let inEvent = false
  let shownEvents = 0
  for (const line of lines) {
    const { name, text: shown } = icsLine(line)
    const value = line.slice(line.indexOf(':') + 1).trim().toUpperCase()
    if (name === 'BEGIN') {
      components.set(value.slice(0, 20), (components.get(value.slice(0, 20)) || 0) + 1)
      if (value === 'VEVENT') { events += 1; inEvent = true }
    }
    if (inEvent) {
      names.set(name, (names.get(name) || 0) + 1)
      if (name === 'DTSTART' || name === 'DTEND') {
        const form = `${name}${/;TZID=/iu.test(line.slice(0, line.indexOf(':'))) ? ';TZID' : ''}${/VALUE=DATE(?!-)/iu.test(line) ? ';DATE' : ''}:${icsTimeForm(line.slice(line.indexOf(':') + 1).trim())}`
        timeForms.set(form, (timeForms.get(form) || 0) + 1)
      }
    }
    if (out.length < maxLines && (!inEvent || shownEvents < keepEvents)) out.push(shown)
    if (name === 'END' && value === 'VEVENT') { inEvent = false; shownEvents += 1 }
  }
  const sorted = (map) => Object.fromEntries([...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, 40))
  const calendar = {
    lines: lines.length,
    events,
    components: sorted(components),
    eventProperties: sorted(names),
    timeForms: sorted(timeForms),
    folded: (text.match(/\r?\n[ \t]/gu) || []).length,
    crlf: text.includes('\r\n'),
  }
  const hash = createHash('sha256')
    .update(JSON.stringify(['ical', Object.keys(calendar.components).sort(), Object.keys(calendar.eventProperties).sort(), Object.keys(calendar.timeForms).sort()]))
    .digest('hex')
    .slice(0, 16)
  return { hash, calendar, ics: out.join('\n') }
}

// ---------------------------------------------------------------------------------------------------------
// Watching the fetches the poller already makes

/**
 * A fetch that behaves exactly like [fetchImpl] and remembers the responses it handed out: status, URL, content
 * type, location and the body text the caller read. It never reads a body itself and never sends anything.
 */
export const watchFetch = (fetchImpl) => {
  const watch = { last: null, pages: new Map(), badScheduler: null }
  watch.fetch = async (url, init) => {
    const response = await fetchImpl(url, init)
    let entry = null
    try {
      const target = String(url)
      let location = ''
      let contentType = ''
      try { location = String(response?.headers?.get?.('location') || '') } catch { location = '' }
      try { contentType = String(response?.headers?.get?.('content-type') || '') } catch { contentType = '' }
      entry = { url: target, status: Number(response?.status) || 0, location, contentType, body: undefined, buffer: undefined }
      watch.last = entry
      const pageId = /[?&]pageid=(\d{1,6})/u.exec(target)?.[1]
      if (pageId && !target.includes('scheduler_processor')) watch.pages.set(pageId, entry)
    } catch {
      entry = null
    }
    if (!entry || !response || typeof response !== 'object') return response
    const remember = (body) => {
      try {
        entry.body = body
        if (entry.url.includes('scheduler_processor') && !watch.badScheduler && entry.status >= 200 && entry.status < 300) {
          const text = String(body || '')
          if (text && !text.includes('<data') && !text.includes('<event')) watch.badScheduler = entry
        }
      } catch { /* watching never changes the read */ }
    }
    return new Proxy(response, {
      get(target, property) {
        if (property === 'text' && typeof target.text === 'function') {
          return async () => {
            const body = await target.text()
            remember(body)
            return body
          }
        }
        if (property === 'arrayBuffer' && typeof target.arrayBuffer === 'function') {
          return async () => {
            const buffer = await target.arrayBuffer()
            try { entry.buffer = buffer } catch { /* ignore */ }
            return buffer
          }
        }
        const value = Reflect.get(target, property, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  }
  return watch
}

const entryText = (entry) => {
  if (!entry) return ''
  if (typeof entry.body === 'string') return entry.body
  if (entry.buffer) {
    const charset = /charset\s*=\s*["']?([\w.:-]+)/iu.exec(entry.contentType || '')?.[1] || 'utf-8'
    try { return new TextDecoder(charset).decode(entry.buffer) } catch { return new TextDecoder('utf-8').decode(entry.buffer) }
  }
  return ''
}

// ---------------------------------------------------------------------------------------------------------
// Storage

const captureEnabled = (env) => !['0', 'false', 'off', 'no'].includes(String(env.FANOTES_SCHULNETZ_CAPTURE ?? '1').trim().toLowerCase())

/** Lists stored captures without reading their page: `{ file, hash, firstSeen, size, mtimeMs }`, oldest first. */
export const listCaptureFiles = async (dir) => {
  let names = []
  try { names = await fs.readdir(dir) } catch { return [] }
  const files = []
  for (const name of names) {
    const match = FILE_PATTERN.exec(name)
    if (!match) continue
    try {
      const stat = await fs.stat(resolve(dir, name))
      files.push({ file: name, hash: match[1], firstSeen: parseInt(match[2], 36), size: stat.size, mtimeMs: stat.mtimeMs })
    } catch { /* gone meanwhile */ }
  }
  return files.sort((a, b) => a.firstSeen - b.firstSeen || a.file.localeCompare(b.file))
}

/** Deletes captures older than maxAgeMs (by first sight) and the oldest beyond the file and byte caps. */
export const pruneCaptures = async (dir, nowMs, limits = CAPTURE_LIMITS) => {
  let names = []
  try { names = await fs.readdir(dir) } catch { return 0 }
  let removed = 0
  for (const name of names) {
    // A temporary file left by a crash mid-write.
    if (name.endsWith('.tmp')) {
      try {
        const stat = await fs.stat(resolve(dir, name))
        if (nowMs - stat.mtimeMs > 60 * 60 * 1000) { await fs.rm(resolve(dir, name), { force: true }); removed += 1 }
      } catch { /* ignore */ }
    }
  }
  const files = await listCaptureFiles(dir)
  let total = files.reduce((sum, file) => sum + file.size, 0)
  let count = files.length
  for (const file of files) {
    const old = !Number.isFinite(file.firstSeen) || nowMs - file.firstSeen > limits.maxAgeMs
    if (!old && count <= limits.maxFiles && total <= limits.maxBytes) continue
    try {
      await fs.rm(resolve(dir, file.file), { force: true })
      removed += 1
      count -= 1
      total -= file.size
    } catch { /* next round */ }
  }
  return removed
}

/**
 * The capture service of one runtime. `read` and `signIn` wrap a read or a sign-in renewal with a watching fetch
 * and queue the pages worth keeping; they return or throw exactly what the wrapped call did. All work after the
 * read happens later, one page at a time, and a failure is swallowed.
 */
export const createPageCapture = ({ root, log = () => {}, now = () => new Date(), env = process.env, limits = CAPTURE_LIMITS, enabled } = {}) => {
  const on = enabled ?? captureEnabled(env)
  const dir = resolve(String(root || '/var/lib/fanotes-schulnetz'), CAPTURE_DIR)
  const queue = []
  let running = null
  let hourStart = 0
  let hourCount = 0
  let lastPrune = 0
  const idleWaiters = []
  const nowMs = () => {
    try { return now().getTime() } catch { return Date.now() }
  }

  const ensureDir = async () => {
    // Never create the data directory itself: a runtime whose root is gone has nothing to keep.
    try { await fs.mkdir(dir, { mode: 0o700 }) } catch (error) { if (error?.code !== 'EEXIST') throw error }
    const stat = await fs.lstat(dir)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('capture dir is not a directory')
    if ((stat.mode & 0o777) !== 0o700) await fs.chmod(dir, 0o700)
  }

  const store = async (page, reason) => {
    const at = nowMs()
    if (at - hourStart >= 60 * 60 * 1000) { hourStart = at; hourCount = 0 }
    if (hourCount >= limits.maxPerHour) return
    hourCount += 1
    const described = page.calendar ? describeCalendarPage(page) : describePage(page)
    await ensureDir()
    const iso = new Date(at).toISOString()
    const existing = (await listCaptureFiles(dir)).find((file) => file.hash === described.hash)
    if (existing) {
      const file = resolve(dir, existing.file)
      let record = null
      try { record = JSON.parse(await fs.readFile(file, 'utf8')) } catch { record = null }
      if (record && typeof record === 'object') {
        record.seen = (Number(record.seen) || 0) + 1
        record.lastSeen = iso
        record.reasons = { ...(record.reasons || {}), [reason]: (Number(record.reasons?.[reason]) || 0) + 1 }
        await writeFileAtomic(file, `${JSON.stringify(record, null, 1)}\n`, { mode: 0o600 })
        return
      }
    }
    const record = { version: 1, hash: described.hash, reasons: { [reason]: 1 }, seen: 1, firstSeen: iso, lastSeen: iso, ...described.meta, ...(described.calendar ? { calendar: described.calendar, ics: described.ics } : { html: described.html }) }
    await writeFileAtomic(resolve(dir, `${described.hash}-${at.toString(36)}.json`), `${JSON.stringify(record, null, 1)}\n`, { mode: 0o600 })
    log('info', `captured page shape ${described.hash} reason=${reason}`)
    if (at - lastPrune > 60_000) {
      lastPrune = at
      await pruneCaptures(dir, at, limits)
    }
  }

  const drain = async () => {
    while (queue.length) {
      const job = queue.shift()
      // Let the read that queued this finish first.
      await new Promise((resolveTurn) => setImmediate(resolveTurn))
      try { await job() } catch { /* a capture never matters to the read */ }
    }
    running = null
    while (idleWaiters.length) idleWaiters.shift()()
  }
  const enqueue = (job) => {
    if (!on || queue.length >= limits.maxQueue) return
    queue.push(job)
    if (!running) running = drain()
  }
  /** Queues [entry] (a watched response) under [reason]. */
  const keep = (entry, reason) => {
    if (!entry) return
    enqueue(() => store({ url: entry.url, status: entry.status, contentType: entry.contentType, location: entry.location, body: entryText(entry) }, cleanReason(reason)))
  }
  /** Like keep, but [check] decides in the background (with the page text) whether the page is kept. */
  const keepIf = (entry, reason, check) => {
    if (!entry) return
    enqueue(async () => {
      const body = entryText(entry)
      if (!body || !check(body)) return
      await store({ url: entry.url, status: entry.status, contentType: entry.contentType, location: entry.location, body }, cleanReason(reason))
    })
  }

  const reviewRead = (watch, result, stored) => {
    if (result?.problem) {
      keep(watch.last, `read-${result.problem}`)
      return
    }
    if (!result) return
    const had = (value) => Array.isArray(value) && value.length > 0
    if (result.gradesRead && Array.isArray(result.grades) && result.grades.length === 0 && had(stored?.grades)) keep(watch.pages.get('21311'), 'grades-empty')
    const absences = watch.pages.get('21111')
    if (absences && (had(stored?.absences) || Number(stored?.absenceParser) > 0)) {
      keepIf(absences, 'absences-unread', (body) => {
        const statement = readAbsenceStatement(body)
        return !statement.read || (had(stored?.absences) && statement.absences.length === 0)
      })
    }
    const konto = watch.pages.get('21411')
    if (konto && had(stored?.konto)) keepIf(konto, 'konto-unread', (body) => !kontoStatementRead(body))
    const start = watch.pages.get('1')
    if (start) keepIf(start, 'start-unrecognised', (body) => !sessionProblem(start.url, body) && parseTeacherAbsences(body) === null)
    const plan = watch.pages.get('22202')
    if (plan && stored?.weekSpanStart) keepIf(plan, 'timetable-span-missing', (body) => !sessionProblem(plan.url, body) && !parseWeekSpan(body))
    if (watch.badScheduler) keepIf(watch.badScheduler, 'scheduler-unusable', (body) => !sessionProblem('', body))
    // The iCal download is opened only for this capture: its shape is kept, its content never.
    const ical = watch.pages.get('22250')
    if (ical) {
      enqueue(() => {
        const body = entryText(ical)
        if (!body) return undefined
        return store({ url: ical.url, status: ical.status, contentType: ical.contentType, location: ical.location, body, calendar: true }, 'ical-shape')
      })
    }
  }

  // Only parser failures: a network error or timeout (stage fetch) says nothing about the page.
  const reviewFailure = (watch, error) => {
    const stage = String(error?.stage || '')
    if (stage === 'grades') keep(watch.pages.get('21311'), 'parse-grades')
    else if (stage === 'timetable' || stage === 'exams') keep(watch.last, `parse-${stage}`)
  }

  // Captures expire even when no new page arrives. The timer never keeps the process alive.
  if (on && limits.pruneEveryMs > 0) {
    const timer = setInterval(() => { pruneCaptures(dir, nowMs(), limits).catch(() => 0) }, limits.pruneEveryMs)
    timer.unref?.()
  }

  return {
    enabled: on,
    dir,
    /** Runs [run] with a watching fetch (a web read); keeps problem pages and pages that parsed suspiciously empty. */
    read: async (stored, fetchImpl, run) => {
      if (!on) return run(fetchImpl)
      let watch
      try { watch = watchFetch(fetchImpl) } catch { return run(fetchImpl) }
      let result
      try {
        result = await run(watch.fetch)
      } catch (error) {
        try { reviewFailure(watch, error) } catch { /* ignore */ }
        throw error
      }
      try { reviewRead(watch, result, stored) } catch { /* ignore */ }
      return result
    },
    /** Runs [run] (a sign-in renewal) with a watching fetch; keeps the page it ended on when it did not sign in. */
    signIn: async (fetchImpl, run) => {
      if (!on) return run(fetchImpl)
      let watch
      try { watch = watchFetch(fetchImpl) } catch { return run(fetchImpl) }
      const result = await run(watch.fetch)
      try { if (result?.needsInteraction) keep(watch.last, `signin-${result.error || 'unknown'}`) } catch { /* ignore */ }
      return result
    },
    /** Resolves when nothing is queued (tests). */
    idle: () => (running ? new Promise((resolveIdle) => idleWaiters.push(resolveIdle)) : Promise.resolve()),
    prune: () => pruneCaptures(dir, nowMs(), limits).catch(() => 0),
  }
}

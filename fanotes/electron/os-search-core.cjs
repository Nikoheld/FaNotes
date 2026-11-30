'use strict'

// System search (Windows Search, GNOME, KRunner, rofi, Tracker, Baloo, Recoll): the pure parts.
//  - fanotes://open/<vault-id>/<note path> deep links (strict parser),
//  - plain-text `.fnsearch` sidecar files (name and content),
//  - folding, matching and snippets for the headless search.
// No Electron and no I/O here, so the CLI, the D-Bus service and the tests share one implementation.

const crypto = require('node:crypto')
const path = require('node:path')

const SIDECAR_EXTENSION = '.fnsearch'
const SIDECAR_MAGIC = 'FaNotes search sidecar v1'
const MAX_PATH_CHARS = 1024
const MAX_SEGMENTS = 64
const VAULT_ID = /^[0-9a-f]{32}$/u
const NOTE_EXTENSIONS = new Set(['md', 'markdown', 'famd', 'pdf', 'story'])
const RESERVED_DEVICE = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/iu
/** Largest text of one note that is written to its sidecar. */
const MAX_SIDECAR_CHARS = 1_500_000

// ── deep links ──────────────────────────────────────────────────────────────

const IS_WINDOWS = process.platform === 'win32'

/** Hidden or internal names, separators and control characters never; Windows-only names (streams, devices, 8.3) on Windows. */
/** A real 8.3 short-name alias: up to 6 name characters, `~<digits>`, then the extension dot or the end (PROGRA~1, NOTES~2.MD). */
const SHORT_NAME = /^[^.~]{1,6}~\d+(?:\..*)?$/u

const badSegment = (segment, windows) => (
  !segment || segment === '.' || segment === '..' || segment.startsWith('.')
  || /[\u0000-\u001f\u007f\\/]/u.test(segment)
  || (windows && (/[:*?"<>|]/u.test(segment) || /[. ]$/u.test(segment) || RESERVED_DEVICE.test(segment) || SHORT_NAME.test(segment)))
)

/** True for a vault-relative note path that is safe to join onto a vault root. */
function validNotePath(value, windows = IS_WINDOWS) {
  if (typeof value !== 'string' || !value || value.length > MAX_PATH_CHARS) return false
  const segments = value.split('/')
  if (segments.length > MAX_SEGMENTS || segments.some((segment) => badSegment(segment, windows))) return false
  const name = segments[segments.length - 1]
  const dot = name.lastIndexOf('.')
  return dot > 0 && NOTE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase())
}

const decodeSegment = (segment) => {
  try { return decodeURIComponent(segment) } catch { return null }
}

/** `{ vaultId, path }` for exactly one valid open link, else null. Surrounding quotes and spaces are ignored. */
function parseOpenLink(value) {
  if (typeof value !== 'string' || value.length > 4 * MAX_PATH_CHARS) return null
  const text = value.trim().replace(/^(["'])(.*)\1$/u, '$2')
  if (!/^fanotes:\/\/open(?:[/?]|$)/iu.test(text) || /[\u0000-\u001f\u007f\s#]/u.test(text)) return null
  let vaultId = ''
  let notePath = ''
  const query = /^fanotes:\/\/open\/?\?(.*)$/iu.exec(text)
  if (query) {
    const params = new URLSearchParams(query[1])
    if ([...params.keys()].some((key) => key !== 'vault' && key !== 'path')) return null
    vaultId = params.get('vault') ?? ''
    notePath = params.get('path') ?? ''
  } else {
    const match = /^fanotes:\/\/open\/([^/?]+)\/(.+)$/iu.exec(text)
    if (!match || match[2].includes('?')) return null
    vaultId = match[1]
    const segments = match[2].split('/').map(decodeSegment)
    // An encoded slash must not turn one segment into two.
    if (segments.some((segment) => segment === null || segment.includes('/'))) return null
    notePath = segments.join('/')
  }
  vaultId = vaultId.toLowerCase()
  if (!VAULT_ID.test(vaultId) || !validNotePath(notePath)) return null
  return { vaultId, path: notePath }
}

/** The first argv element that is exactly an open link. */
function openLinkFromArgv(argv) {
  if (!Array.isArray(argv)) return null
  for (const arg of argv) {
    const link = parseOpenLink(arg)
    if (link) return link
  }
  return null
}

function buildOpenLink(vaultId, notePath) {
  if (!VAULT_ID.test(vaultId) || !validNotePath(notePath)) throw new Error('invalid open link')
  return `fanotes://open/${vaultId}/${notePath.split('/').map(encodeURIComponent).join('/')}`
}

const isInside = (root, target) => {
  const relative = path.relative(root, target)
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

/**
 * The absolute file of a link inside the vault `root`, or null. The note must exist, must not be a link
 * that leaves the vault, and its real path must stay inside the real vault root.
 */
async function resolveInsideVault(root, notePath, fsp, locate = null) {
  if (typeof root !== 'string' || !path.isAbsolute(root) || !validNotePath(notePath)) return null
  try {
    // Notes in a linked folder live outside the vault: `locate(logical)` returns `{ target, anchor }` for them. The real
    // file must stay inside the linked folder (the same guard as for the vault root).
    const located = locate ? await locate(notePath) : null
    if (located) {
      const anchor = await fsp.realpath(located.anchor)
      const real = await fsp.realpath(located.target)
      if (!isInside(anchor, real)) return null
      return (await fsp.stat(real)).isFile() ? real : null
    }
    const realRoot = await fsp.realpath(root)
    const target = path.join(realRoot, ...notePath.split('/'))
    if (!isInside(realRoot, target)) return null
    const real = await fsp.realpath(target)
    if (!isInside(realRoot, real)) return null
    const info = await fsp.stat(real)
    if (!info.isFile() && !info.isDirectory()) return null
    return real
  } catch {
    return null
  }
}

// ── text ────────────────────────────────────────────────────────────────────

/** Lower case, no diacritics, ß -> ss. */
const foldBase = (text) => String(text ?? '').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/ß/gu, 'ss')
/** Like the in-app search (docSearch/text.ts): the "e" of the German digraphs ae/oe/ue is dropped, so "Mueller" finds "Müller". */
const fold = (text) => foldBase(text).replace(/(?<=[aou])e/gu, '')
const tokenize = (text) => fold(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean)

const parseExcluded = (value) => {
  const list = Array.isArray(value) ? value : String(value ?? '').split(/[\n\r,;]+/u)
  const out = []
  for (const entry of list) {
    const clean = String(entry).trim().replaceAll('\\', '/').replace(/^\/+|\/+$/gu, '')
    if (clean && !clean.includes('\0') && !clean.split('/').some((segment) => segment === '..' || segment === '.')) out.push(clean.toLowerCase())
  }
  return out
}

/** `excluded` is the output of parseExcluded. */
const isExcludedPath = (notePath, excluded) => {
  const lower = String(notePath).toLowerCase()
  return excluded.some((entry) => lower === entry || lower.startsWith(`${entry}/`))
}

// ── sidecars ────────────────────────────────────────────────────────────────

const shortHash = (value, length = 8) => crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, length)

const MAX_NAME_BYTES = 150

/** `text` cut at whole characters so that its UTF-8 form has at most `limit` bytes. */
function cutBytes(text, limit) {
  let bytes = 0
  let out = ''
  for (const char of text) {
    bytes += Buffer.byteLength(char)
    if (bytes > limit) break
    out += char
  }
  return out
}

/** A title that is safe as a file name on Windows and Linux and still readable in the OS search. */
function readableName(title) {
  const capped = String(title ?? '')
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f\\/:*?"<>|]+/gu, ' ')
    .replace(/\s+/gu, ' ')
    .replace(/^[.\s]+|[.\s]+$/gu, '')
  const named = Array.from(capped).slice(0, 80).join('')
  // File systems limit names by bytes (255 on Linux), and a CJK character takes three: cap the title, not the suffixes.
  const cleaned = cutBytes(named, MAX_NAME_BYTES).replace(/^[.\s]+|[.\s]+$/gu, '')
  return RESERVED_DEVICE.test(cleaned) ? `_${cleaned}` : cleaned || 'Notiz'
}

/** `<Title> (<8 hex of the note path>).fnsearch`: stable per note, so a rename moves the file. */
const sidecarFileName = (title, notePath) => `${readableName(title)} (${shortHash(notePath)})${SIDECAR_EXTENSION}`

const KIND_LABEL = { note: 'Text', ink: 'Handschrift', 'pdf-page': 'PDF', worksheet: 'Arbeitsblatt', annotations: 'Anmerkungen', scene: 'Szene', bible: 'Bibel' }

const oneLine = (text) => String(text ?? '').replace(/[\r\n\t\u0085\u2028\u2029]+/gu, ' ').trim()

/**
 * The text of one sidecar. Header lines first (a fixed, parseable block), then the note text in sections.
 * `units` are the index units of the note: { kind, page?, source, text }.
 */
function renderSidecar({ title, notePath, vaultId, vaultName, units }) {
  const lines = [
    SIDECAR_MAGIC,
    `Title: ${oneLine(title)}`,
    `Path: ${oneLine(notePath)}`,
    `Vault: ${oneLine(vaultName)}`,
    `Open: ${buildOpenLink(vaultId, notePath)}`,
    '',
  ]
  let budget = MAX_SIDECAR_CHARS
  for (const unit of units) {
    if (budget <= 0) break
    const text = String(unit.text ?? '').replace(/\u0000/gu, '').trim()
    if (!text) continue
    const label = [KIND_LABEL[unit.kind] ?? unit.kind, unit.page ? `Seite ${unit.page}` : '', unit.source === 'ocr' ? 'OCR' : unit.source === 'transcript' ? 'Handschrift-Text' : '']
      .filter(Boolean).join(' · ')
    const cut = text.slice(0, budget)
    lines.push(`[${label}]`, cut, '')
    budget -= cut.length
  }
  return `${lines.join('\n')}\n`
}

/** The header of a sidecar, or null when `text` is not one. Reads only the first lines. */
function parseSidecarHeader(text) {
  const head = String(text ?? '').slice(0, 8192).split(/\r?\n/u)
  if (head[0] !== SIDECAR_MAGIC) return null
  const out = {}
  for (const line of head.slice(1, 6)) {
    const match = /^(Title|Path|Vault|Open): (.*)$/u.exec(line)
    if (match) out[match[1].toLowerCase()] = match[2]
  }
  const link = parseOpenLink(out.open ?? '')
  return link ? { title: out.title ?? '', path: link.path, vaultId: link.vaultId, vault: out.vault ?? '', open: out.open } : null
}

const bodyOf = (text) => {
  const index = text.indexOf('\n\n')
  return index < 0 ? '' : text.slice(index + 2)
}

// ── search ──────────────────────────────────────────────────────────────────

/** A parsed corpus entry: { header, body, folded, tokens, mtimeMs }. */
function prepareEntry(text, mtimeMs = 0) {
  const header = parseSidecarHeader(text)
  if (!header) return null
  const body = bodyOf(text)
  return { header, body, folded: fold(body), titleFolded: fold(`${header.title} ${header.path}`), mtimeMs }
}

function queryTerms(query) {
  const terms = tokenize(query).slice(0, 8)
  return terms
}

const wordHit = (folded, term) => {
  let index = folded.indexOf(term)
  while (index >= 0) {
    const before = index === 0 ? '' : folded[index - 1]
    if (!before || !/[\p{L}\p{N}]/u.test(before)) return index
    index = folded.indexOf(term, index + 1)
  }
  return -1
}

/**
 * Entries that contain every term as the start of a word, best first.
 * Title and path hits count more, then the number of occurrences, then recency.
 */
function searchEntries(entries, query, limit = 20) {
  const terms = queryTerms(query)
  if (!terms.length) return []
  const results = []
  for (const entry of entries) {
    let score = 0
    let first = -1
    let ok = true
    for (const term of terms) {
      const inTitle = wordHit(entry.titleFolded, term) >= 0
      const at = wordHit(entry.folded, term)
      if (!inTitle && at < 0) { ok = false; break }
      if (inTitle) score += 40
      if (at >= 0) {
        score += 10
        if (first < 0 || at < first) first = at
        let count = 0
        for (let from = at; count < 20; count += 1) {
          from = entry.folded.indexOf(term, from + 1)
          if (from < 0) break
        }
        score += Math.min(count, 20)
      }
    }
    if (!ok) continue
    results.push({ entry, score: score + Math.min(5, entry.mtimeMs / 1e13), first })
  }
  results.sort((left, right) => right.score - left.score || left.entry.header.title.localeCompare(right.entry.header.title))
  return results.slice(0, limit).map(({ entry, score, first }) => ({
    title: entry.header.title,
    path: entry.header.path,
    vaultId: entry.header.vaultId,
    vault: entry.header.vault,
    snippet: snippetAt(entry.body, first),
    uri: entry.header.open,
    score,
  }))
}

/** Offset in `body` of the folded offset `target` (folding can change the length: ß -> ss, decomposed accents). */
function originalOffset(body, target) {
  let folded = 0
  let index = 0
  let last = ''
  for (const char of body) {
    if (folded >= target) return index
    for (const piece of foldBase(char)) {
      if (piece === 'e' && (last === 'a' || last === 'o' || last === 'u')) { last = piece; continue }
      folded += 1
      last = piece
    }
    index += char.length
  }
  return index
}

/** About 160 characters around the folded offset `foldedAt` inside one section of `body`. */
function snippetAt(body, foldedAt) {
  if (!body) return ''
  const at = foldedAt < 0 ? 0 : originalOffset(body, foldedAt)
  const open = body.lastIndexOf('\n[', at)
  const sectionStart = open < 0 ? 0 : open + 1
  const close = body.indexOf('\n[', at)
  const label = /^\[[^\]\n]*\]\n?/u.exec(body.slice(sectionStart))?.[0].length ?? 0
  const section = body.slice(sectionStart + label, close < 0 ? body.length : close)
  const start = Math.max(0, at - sectionStart - label - 50)
  const piece = section.slice(start, start + 160).replace(/\s+/gu, ' ').trim()
  return `${start > 0 ? '…' : ''}${piece}${start + 160 < section.length ? '…' : ''}`
}

module.exports = {
  MAX_SIDECAR_CHARS,
  NOTE_EXTENSIONS,
  SIDECAR_EXTENSION,
  SIDECAR_MAGIC,
  VAULT_ID,
  buildOpenLink,
  fold,
  isExcludedPath,
  openLinkFromArgv,
  parseExcluded,
  parseOpenLink,
  parseSidecarHeader,
  prepareEntry,
  queryTerms,
  readableName,
  renderSidecar,
  resolveInsideVault,
  searchEntries,
  shortHash,
  sidecarFileName,
  tokenize,
  validNotePath,
}

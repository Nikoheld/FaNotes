/**
 * Per-device memory of the page turn of a PDF note ("Seite drehen"). It sits
 * next to the sheet camera memory (zoom, scroll, sheet rotation in
 * paperViewMemory.ts) and the reading spot, keyed by note path like them.
 * The turn is a view setting only: the file, the ink and the page frame
 * (pdfFrame.ts) are never touched. Notes without an entry open at 0.
 */
export const PDF_TURN_KEY = 'fanotes.pdfTurn.v1'
export const PDF_TURN_MAX = 400

export type PdfTurnEntry = { turn: number; at: number }
export type PdfTurnStore = Record<string, PdfTurnEntry>

/** Quarter turns only; anything else is 0. */
export const normalizePdfTurn = (raw: unknown): number => {
  const value = Math.round(Number(raw))
  if (!Number.isFinite(value) || value % 90 !== 0) return 0
  return ((value % 360) + 360) % 360
}

export const parsePdfTurns = (raw: string | null | undefined): PdfTurnStore => {
  if (typeof raw !== 'string' || !raw.trim()) return {}
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return {} }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
  const store: PdfTurnStore = {}
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!key || !value || typeof value !== 'object') continue
    const record = value as Record<string, unknown>
    const turn = normalizePdfTurn(record.turn)
    const at = Number(record.at)
    if (turn) store[key] = { turn, at: Number.isFinite(at) && at > 0 ? at : 0 }
  }
  return store
}

/** A turn of 0 is the default and is not stored; the entry is dropped. */
export const rememberPdfTurn = (store: PdfTurnStore, path: string, turn: number, now = Date.now(), max = PDF_TURN_MAX): PdfTurnStore => {
  if (!path) return store
  const value = normalizePdfTurn(turn)
  const next = { ...store }
  if (!value) {
    if (!(path in next)) return store
    delete next[path]
    return next
  }
  next[path] = { turn: value, at: now }
  const entries = Object.entries(next)
  if (entries.length <= max) return next
  entries.sort((a, b) => b[1].at - a[1].at)
  return Object.fromEntries(entries.slice(0, Math.max(1, max)))
}

/** A renamed or moved note (or folder) keeps its turn. */
export const remapPdfTurns = (store: PdfTurnStore, from: string, to: string): PdfTurnStore => {
  if (!from || !to || from === to) return store
  let changed = false
  const next: PdfTurnStore = {}
  for (const [key, entry] of Object.entries(store)) {
    if (key === from || key.startsWith(`${from}/`)) {
      next[`${to}${key.slice(from.length)}`] = entry
      changed = true
    } else if (!(key in next)) {
      next[key] = entry
    }
  }
  return changed ? next : store
}

export const loadPdfTurn = (path: string): number => {
  try {
    return parsePdfTurns(localStorage.getItem(PDF_TURN_KEY))[path]?.turn ?? 0
  } catch {
    return 0
  }
}

export const savePdfTurn = (path: string, turn: number) => {
  try {
    const store = parsePdfTurns(localStorage.getItem(PDF_TURN_KEY))
    const next = rememberPdfTurn(store, path, turn)
    if (next !== store) localStorage.setItem(PDF_TURN_KEY, JSON.stringify(next))
  } catch {
    // Storage full or unavailable: the note opens upright.
  }
}

export const remapSavedPdfTurns = (from: string, to: string) => {
  try {
    const store = parsePdfTurns(localStorage.getItem(PDF_TURN_KEY))
    const next = remapPdfTurns(store, from, to)
    if (next !== store) localStorage.setItem(PDF_TURN_KEY, JSON.stringify(next))
  } catch {
    // Same as above.
  }
}

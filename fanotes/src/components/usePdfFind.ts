import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { pdfTextLeafSpans } from '../lib/pdfMarkErase'
import { pageNeedsLocalOcr } from '../lib/pdfOcr'
import { noteOcrDemand } from '../lib/docSearch/ocrShared'
import { parseTranscriptLine } from '../lib/searchInkAnchor'
import { resolvePaperZoomScroller } from '../lib/paperView'
import { announcePaperCameraMoved } from '../lib/paperViewMemory'
import { createPdfFindBar, type PdfFindBar } from '../lib/pdfFindBar'
import { createPdfFindRegexRunner, type PdfFindRegexRunner } from '../lib/pdfFindRegexRunner'
import {
  EMPTY_PDF_FIND_QUERY,
  PDF_FIND_LIMIT,
  compilePdfFind,
  pdfFindRanges,
  pdfFindStatus,
  pdfItemsFindText,
  pdfLeafIndexAt,
  pdfLeafText,
  pdfReplaceAllInFields,
  pdfReplacementAt,
  replaceInText,
  sortPdfFindHits,
  syncPdfFindHits,
  type PdfFindAnnotationText,
  type PdfFindFieldText,
  type PdfFindHit,
  type PdfFindQuery,
} from '../lib/pdfFind'

const HIGHLIGHT_ALL = 'fanotes-find'
const HIGHLIGHT_CURRENT = 'fanotes-find-current'
/** Pages read per slice before the scan yields to the UI. */
const SCAN_SLICE = 4
/** After a jump the layout may still change (page boxes, text layers); re-centre during this window. */
const SETTLE_MS = 900

type Highlights = { set: (name: string, value: unknown) => void; delete: (name: string) => void }
const highlightRegistry = (): Highlights | null => {
  const registry = (globalThis.CSS as unknown as { highlights?: Highlights } | undefined)?.highlights
  return registry && typeof (globalThis as { Highlight?: unknown }).Highlight === 'function' ? registry : null
}

const scrollParentOf = (node: HTMLElement | null): HTMLElement | null => {
  for (let current = node; current; current = current.parentElement) {
    const overflow = getComputedStyle(current).overflowY
    if ((overflow === 'auto' || overflow === 'scroll') && current.scrollHeight > current.clientHeight + 1) return current
  }
  return null
}

type CompanionFind = { annotations: PdfFindAnnotationText[]; transcriptLines: Array<{ text: string; y: number | null }> }

const readCompanionFind = async (path: string): Promise<CompanionFind> => {
  const empty: CompanionFind = { annotations: [], transcriptLines: [] }
  try {
    const companion = await window.fanotes.readNoteCompanion?.(path)
    if (!companion) return empty
    const annotations: PdfFindAnnotationText[] = []
    for (const item of companion.annotations ?? []) {
      if (item.kind === 'callout' && item.text) annotations.push({ page: item.page, text: item.text, x: item.lx, y: item.ly })
      else if (item.kind === 'legend') {
        for (const name of Object.values(item.names ?? {})) if (name) annotations.push({ page: item.page, text: name, x: item.x, y: item.y })
      }
    }
    const transcript = (companion.ink as { searchTranscript?: unknown } | null)?.searchTranscript
    const transcriptLines = typeof transcript === 'string'
      ? transcript.split('\n').map((line) => parseTranscriptLine(line)).filter((line) => line.text)
      : []
    return { annotations, transcriptLines }
  } catch {
    return empty
  }
}

const sameHit = (a: PdfFindHit, b: PdfFindHit) => (
  a.page === b.page && a.source === b.source && a.ordinal === b.ordinal && a.start === b.start && a.fieldId === b.fieldId
)

type Options = {
  path: string
  pdf: PDFDocumentProxy | null
  viewRef: RefObject<HTMLElement | null>
  pagesRef: RefObject<HTMLElement | null>
  ocrPages: ReadonlyMap<number, string>
  currentPage: number
  rotation: number
  /** Text boxes of the note (live state, so replaced text is searched again at once). */
  fields: ReadonlyArray<PdfFindFieldText>
  /** Writes a text box's new text; without it PDF notes are find-only. */
  onReplaceField?: (id: string, text: string) => void
  /** Moves the page indicator after a jump. */
  onPage: (page: number) => void
}

/**
 * Find in a PDF note with the note editor's find bar: one hit list over the PDF text layer, OCR text, handwriting
 * transcript, text boxes and annotations; all matches highlighted, the current one stronger and centred.
 */
export function usePdfFind(options: Options) {
  const [open, setOpen] = useState(false)
  const optionsRef = useRef(options)
  optionsRef.current = options
  const barRef = useRef<PdfFindBar | null>(null)
  const queryRef = useRef<PdfFindQuery>(EMPTY_PDF_FIND_QUERY)
  const patternRef = useRef<RegExp | null | 'invalid'>(null)
  const hitsRef = useRef<PdfFindHit[]>([])
  const indexRef = useRef(0)
  const selectedRef = useRef<PdfFindHit | null>(null)
  const scanningRef = useRef(false)
  const anchorPageRef = useRef(1)
  const scanTokenRef = useRef(0)
  const regexRunnerRef = useRef<PdfFindRegexRunner | null>(null)
  const regexTimerRef = useRef<number | null>(null)
  const rawTextRef = useRef(new Map<number, string>())
  const textSourceRef = useRef(new Map<number, 'text' | 'ocr'>())
  const textHostsRef = useRef(new Map<number, HTMLElement>())
  const companionRef = useRef<CompanionFind>({ annotations: [], transcriptLines: [] })
  const settleRef = useRef<{ hit: PdfFindHit; until: number } | null>(null)
  const navTokenRef = useRef(0)
  const currentRangeRef = useRef<Range | null>(null)
  const openRef = useRef(false)

  // The text cache belongs to one document; an open search runs again on a new one.
  useEffect(() => {
    rawTextRef.current = new Map()
    textSourceRef.current = new Map()
    if (openRef.current && queryRef.current.search) void scan()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.pdf])

  /** Next / previous match for the bar and F3; from there on a new word is looked for around that match. */
  const stepRef = useRef<(direction: 1 | -1) => void>(() => {})

  const clearMarks = useCallback(() => {
    const registry = highlightRegistry()
    registry?.delete(HIGHLIGHT_ALL)
    registry?.delete(HIGHLIGHT_CURRENT)
    currentRangeRef.current = null
    const scope = optionsRef.current.viewRef.current?.closest('.unified-paper') ?? document
    for (const node of [...document.querySelectorAll('[data-find-page]'), ...scope.querySelectorAll('[data-find]')]) {
      node.removeAttribute('data-find-page')
      node.removeAttribute('data-find')
    }
  }, [])

  /** Paints every match on the painted pages, the current one stronger; remembers the current text range. */
  const paint = useCallback(() => {
    clearMarks()
    const hits = hitsRef.current
    if (!openRef.current || !hits.length) return
    const current = hits[indexRef.current] ?? null
    const registry = highlightRegistry()
    const pattern = patternRef.current
    const all: Range[] = []
    let currentRange: Range | null = null
    const textPages = new Set<number>()
    const pageMarks = new Map<number, 'hit' | 'current'>()
    const scope = optionsRef.current.viewRef.current?.closest('.unified-paper') ?? document
    for (const hit of hits) {
      if (hit.source === 'text') textPages.add(hit.page)
      else if (hit.source !== 'field') pageMarks.set(hit.page, 'hit')
      else {
        const area = scope.querySelector(`[data-note-text-field="${CSS.escape(hit.fieldId ?? '')}"]`)?.closest('.note-text-field')
        if (area && area.getAttribute('data-find') !== 'current') area.setAttribute('data-find', current && sameHit(current, hit) ? 'current' : 'hit')
      }
    }
    if (current && current.source !== 'text' && current.source !== 'field') pageMarks.set(current.page, 'current')
    if (current?.source === 'field') {
      scope.querySelector(`[data-note-text-field="${CSS.escape(current.fieldId ?? '')}"]`)?.closest('.note-text-field')?.setAttribute('data-find', 'current')
    }
    for (const [page, mark] of pageMarks) {
      optionsRef.current.pagesRef.current?.querySelector(`[data-pdf-page="${page}"]`)?.setAttribute('data-find-page', mark)
    }
    if (pattern && pattern !== 'invalid' && registry) {
      for (const page of textPages) {
        const host = textHostsRef.current.get(page)
        if (!host?.isConnected) continue
        const ranges = textRanges(host, pattern)
        ranges.forEach((range, index) => {
          if (current?.source === 'text' && current.page === page && current.ordinal === index) currentRange = range
          else all.push(range)
        })
        if (current?.source === 'text' && current.page === page && !currentRange && ranges.length) {
          currentRange = ranges[Math.min(current.ordinal, ranges.length - 1)] ?? null
        }
      }
      const HighlightCtor = (globalThis as unknown as { Highlight: new (...ranges: Range[]) => unknown }).Highlight
      if (all.length) registry.set(HIGHLIGHT_ALL, new HighlightCtor(...all))
      if (currentRange) registry.set(HIGHLIGHT_CURRENT, new HighlightCtor(currentRange))
    }
    currentRangeRef.current = currentRange
  }, [clearMarks])

  /** Screen rectangle of a hit, or null while its page is not laid out yet. */
  const rectOf = useCallback((hit: PdfFindHit): { left: number; top: number; width: number; height: number } | null => {
    const view = optionsRef.current.viewRef.current
    if (hit.source === 'text') {
      const rect = currentRangeRef.current?.getBoundingClientRect()
      return rect && (rect.width > 0 || rect.height > 0) ? rect : null
    }
    if (hit.source === 'field') {
      const scope = view?.closest('.unified-paper') ?? document
      const node = scope.querySelector(`[data-note-text-field="${CSS.escape(hit.fieldId ?? '')}"]`)?.closest('.note-text-field')
      const rect = node?.getBoundingClientRect()
      return rect && rect.height > 0 ? rect : null
    }
    const page = optionsRef.current.pagesRef.current?.querySelector(`[data-pdf-page="${hit.page}"]`)
    const rect = page?.getBoundingClientRect()
    if (!rect || rect.height <= 0) return null
    return { left: rect.left + rect.width * (hit.x ?? 0.5), top: rect.top + rect.height * (hit.y ?? 0.5), width: 0, height: 0 }
  }, [])

  const centre = useCallback((hit: PdfFindHit): boolean => {
    const view = optionsRef.current.viewRef.current
    const rect = rectOf(hit)
    if (!view || !rect) return false
    const scroller = resolvePaperZoomScroller(view) ?? scrollParentOf(view)
    if (!scroller) return false
    const area = scroller.getBoundingClientRect()
    // Sideways only when the hit is not in view: the sheet has room beside it, so centring a hit near an edge pushed the page half out of the window.
    const inView = rect.left >= area.left + 8 && rect.left + rect.width <= area.left + scroller.clientWidth - 8
    const dx = inView ? 0 : rect.left + rect.width / 2 - (area.left + area.width / 2)
    const dy = rect.top + rect.height / 2 - (area.top + area.height / 2)
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
      scroller.scrollBy({ left: dx, top: dy, behavior: 'auto' })
      announcePaperCameraMoved(scroller)
    }
    return true
  }, [rectOf])

  const updateBar = useCallback(() => {
    const bar = barRef.current
    if (!bar) return
    const hits = hitsRef.current
    const query = queryRef.current
    const index = Math.min(indexRef.current, Math.max(0, hits.length - 1))
    bar.setCount(pdfFindStatus(query, patternRef.current, hits.length, index, scanningRef.current))
    bar.setInvalid(Boolean(query.search) && patternRef.current === 'invalid')
    const hit = hits[index]
    bar.setReplaceAvailable(Boolean(hit && hit.source === 'field' && optionsRef.current.onReplaceField))
  }, [])

  /** Jumps to a hit: page first (it may not be painted), then the exact place, centred. */
  const reveal = useCallback(async (hit: PdfFindHit) => {
    const token = ++navTokenRef.current
    const { pagesRef, onPage } = optionsRef.current
    const node = pagesRef.current?.querySelector<HTMLElement>(`[data-pdf-page="${hit.page}"]`)
    node?.scrollIntoView({ block: 'center', behavior: 'auto' })
    onPage(hit.page)
    settleRef.current = { hit, until: Date.now() + SETTLE_MS }
    for (let tries = 0; tries < 40 && token === navTokenRef.current; tries += 1) {
      paint()
      const ready = hit.source === 'text' ? currentRangeRef.current !== null : rectOf(hit) !== null
      if (ready && centre(hit)) {
        paint()
        return
      }
      await new Promise((resolve) => window.setTimeout(resolve, 80))
    }
    // No text layer for this hit (empty page): at least the page is centred.
    if (token === navTokenRef.current) {
      node?.scrollIntoView({ block: 'center', behavior: 'auto' })
      announcePaperCameraMoved(optionsRef.current.viewRef.current ? (resolvePaperZoomScroller(optionsRef.current.viewRef.current) ?? scrollParentOf(optionsRef.current.viewRef.current)) : null)
    }
  }, [centre, paint, rectOf])

  const select = useCallback((index: number, move: boolean) => {
    const hits = hitsRef.current
    if (!hits.length) return
    const next = ((index % hits.length) + hits.length) % hits.length
    indexRef.current = next
    selectedRef.current = hits[next]
    updateBar()
    if (move) void reveal(hits[next])
    else paint()
  }, [paint, reveal, updateBar])

  /** Merges the scanned text hits with the other sources into the one list and keeps the selection steady. */
  const publish = useCallback((textHits: PdfFindHit[], frontier: number, complete: boolean) => {
    const pattern = patternRef.current
    const { fields, pdf } = optionsRef.current
    const synced = pattern && pattern !== 'invalid'
      ? syncPdfFindHits(pattern, {
        pageCount: pdf?.numPages ?? 1,
        fields,
        annotations: companionRef.current.annotations,
        transcriptLines: companionRef.current.transcriptLines,
      })
      : []
    let list = sortPdfFindHits([...textHits, ...synced])
    // Pages beyond the scan frontier may still gain earlier hits: do not select among them yet.
    const visible = complete ? list : list.filter((hit) => hit.page <= frontier)
    if (list.length > PDF_FIND_LIMIT) list = list.slice(0, PDF_FIND_LIMIT)
    hitsRef.current = complete ? list : visible
    const previous = selectedRef.current
    let index = previous ? hitsRef.current.findIndex((hit) => sameHit(hit, previous)) : -1
    if (index >= 0) {
      indexRef.current = index
      updateBar()
      paint()
      return
    }
    if (previous) {
      // Still scanning: the selected hit may simply not be in the partial list yet.
      if (!complete) { updateBar(); paint(); return }
      // The selected hit is gone (replaced text): stay at the same place in the list.
      index = Math.min(indexRef.current, hitsRef.current.length - 1)
      if (index >= 0) { select(index, true); return }
      selectedRef.current = null
    }
    const anchor = anchorPageRef.current
    const first = hitsRef.current.findIndex((hit) => hit.page >= anchor)
    if (first >= 0) select(first, true)
    else if (complete && hitsRef.current.length) select(0, true)
    else { indexRef.current = 0; updateBar(); paint() }
  }, [paint, select, updateBar])

  const scan = useCallback(async () => {
    const token = ++scanTokenRef.current
    const query = queryRef.current
    const pattern = compilePdfFind(query)
    patternRef.current = pattern
    regexRunnerRef.current?.dispose()
    // A user regex runs in a worker with a time budget per page; a literal search cannot backtrack and stays inline.
    const runner = query.regexp && pattern && pattern !== 'invalid' ? createPdfFindRegexRunner(pattern) : null
    regexRunnerRef.current = runner
    const rangesIn = async (text: string, limit: number) => (runner ? runner.ranges(text, limit) : pdfFindRanges(text, pattern as RegExp, limit))
    const { pdf } = optionsRef.current
    if (!pattern || pattern === 'invalid' || !pdf) {
      scanningRef.current = false
      hitsRef.current = []
      selectedRef.current = null
      indexRef.current = 0
      updateBar()
      paint()
      return
    }
    // Looking for a word counts as asking for the unread scanned pages: they are read even on battery power.
    noteOcrDemand()
    // A pattern that ran over its page budget is shown like an invalid one: no hits, red field.
    const runaway = () => {
      patternRef.current = 'invalid'
      scanningRef.current = false
      hitsRef.current = []
      selectedRef.current = null
      indexRef.current = 0
      updateBar()
      paint()
    }
    scanningRef.current = true
    const textHits: PdfFindHit[] = []
    publish(textHits, 0, false)
    for (let page = 1; page <= pdf.numPages; page += 1) {
      if (token !== scanTokenRef.current) return
      if (textHits.length >= PDF_FIND_LIMIT) break
      let raw = rawTextRef.current.get(page)
      let failed = false
      if (raw === undefined) {
        try {
          const pdfPage = await pdf.getPage(page)
          raw = pdfItemsFindText((await pdfPage.getTextContent()).items)
        } catch {
          // A damaged page must not abort in-document search; a failure is not cached (the document may be swapping).
          if (token !== scanTokenRef.current || optionsRef.current.pdf !== pdf) return
          raw = ''
          failed = true
        }
        if (token !== scanTokenRef.current || optionsRef.current.pdf !== pdf) return
        if (!failed) rawTextRef.current.set(page, raw)
      }
      // The text layer wins (its matches have a place on the page). A page with little text also gets its OCR text
      // searched, so a scanned page with a few stray glyphs is still found.
      let found = await rangesIn(raw, PDF_FIND_LIMIT - textHits.length)
      if (token !== scanTokenRef.current) return
      if (!found) { runaway(); return }
      let source: 'text' | 'ocr' = 'text'
      const recognized = optionsRef.current.ocrPages.get(page) ?? ''
      if (!found.length && recognized.trim() && pageNeedsLocalOcr(raw)) {
        found = await rangesIn(recognized, PDF_FIND_LIMIT - textHits.length)
        if (token !== scanTokenRef.current) return
        if (!found) { runaway(); return }
        source = 'ocr'
      }
      textSourceRef.current.set(page, source)
      found.forEach((range, ordinal) => textHits.push({ page, source, ordinal, ...range }))
      if (page % SCAN_SLICE === 0 || page === pdf.numPages) {
        publish(textHits, page, false)
        await new Promise((resolve) => window.setTimeout(resolve, 0))
      }
    }
    if (token !== scanTokenRef.current) return
    scanningRef.current = false
    publish(textHits, pdf.numPages, true)
  }, [paint, publish, updateBar])

  const close = useCallback((restoreFocus = true) => {
    scanTokenRef.current += 1
    regexRunnerRef.current?.dispose()
    regexRunnerRef.current = null
    if (regexTimerRef.current !== null) window.clearTimeout(regexTimerRef.current)
    regexTimerRef.current = null
    navTokenRef.current += 1
    settleRef.current = null
    openRef.current = false
    clearMarks()
    barRef.current?.destroy()
    barRef.current = null
    hitsRef.current = []
    selectedRef.current = null
    setOpen(false)
    if (restoreFocus) optionsRef.current.viewRef.current?.focus({ preventScroll: true })
  }, [clearMarks])

  const replaceCurrent = useCallback(() => {
    const { fields, onReplaceField } = optionsRef.current
    const hit = hitsRef.current[indexRef.current]
    if (!hit || hit.source !== 'field' || !onReplaceField) return
    const field = fields.find((entry) => entry.id === hit.fieldId)
    const pattern = patternRef.current
    if (!field || !pattern || pattern === 'invalid') return
    onReplaceField(field.id, replaceInText(field.text, [hit], (_matched, range) => pdfReplacementAt(field.text, range, pattern, queryRef.current)))
  }, [])

  const replaceAll = useCallback(() => {
    const { fields, onReplaceField } = optionsRef.current
    const pattern = compilePdfFind(queryRef.current)
    if (!onReplaceField || !pattern || pattern === 'invalid') return
    // Text boxes are searched here, not taken from the hit list: during a lazy page scan that list only holds the
    // scanned pages, and "replace all" must not skip the boxes on the pages that follow.
    for (const change of pdfReplaceAllInFields(pattern, fields, queryRef.current)) onReplaceField(change.id, change.text)
  }, [])

  stepRef.current = (direction) => {
    select(indexRef.current + direction, true)
    if (selectedRef.current) anchorPageRef.current = selectedRef.current.page
  }

  /**
   * Opens the bar (or focuses it); `search` prefills it. The first selected match is the first one from `page` on, or from the
   * page being read: looking a word up on page 40 does not throw the reader back to page 1.
   */
  const openBar = useCallback((search?: string, page?: number, replace = false) => {
    const { viewRef } = optionsRef.current
    if (barRef.current) {
      barRef.current.focus(replace)
      if (search !== undefined) {
        queryRef.current = { ...queryRef.current, search }
        barRef.current.setQuery(queryRef.current)
        anchorPageRef.current = page ?? optionsRef.current.currentPage
        selectedRef.current = null
        void scan()
      }
      return
    }
    const view = viewRef.current
    if (!view) return
    const area = resolvePaperZoomScroller(view) ?? view
    const parent = (area.closest('.app-shell') as HTMLElement | null) ?? document.body
    const selection = window.getSelection()?.toString().trim() ?? ''
    const initial = search ?? (selection && selection.length < 80 && !/\n/u.test(selection) ? selection : queryRef.current.search)
    queryRef.current = { ...queryRef.current, search: initial }
    anchorPageRef.current = page ?? optionsRef.current.currentPage
    selectedRef.current = null
    openRef.current = true
    barRef.current = createPdfFindBar({
      parent,
      area,
      onQuery: (next) => {
        const before = queryRef.current
        queryRef.current = next
        const matchChanged = before.search !== next.search || before.caseSensitive !== next.caseSensitive
          || before.wholeWord !== next.wholeWord || before.regexp !== next.regexp
        if (!matchChanged) return
        // While a word is being typed the search keeps starting where it began; only who scrolled on starts from there.
        if (selectedRef.current && selectedRef.current.page !== optionsRef.current.currentPage) anchorPageRef.current = optionsRef.current.currentPage
        selectedRef.current = null
        if (regexTimerRef.current !== null) window.clearTimeout(regexTimerRef.current)
        regexTimerRef.current = null
        // A regex is half typed on most keystrokes: let the typing settle before a worker runs it.
        if (next.regexp) regexTimerRef.current = window.setTimeout(() => { regexTimerRef.current = null; void scan() }, 160)
        else void scan()
      },
      onStep: (direction) => stepRef.current(direction),
      onClose: () => close(true),
      onReplace: replaceCurrent,
      onReplaceAll: replaceAll,
    })
    barRef.current.setQuery(queryRef.current)
    barRef.current.focus(replace)
    setOpen(true)
    // The previous note's callouts and transcript must not show up as hits of this one while this one is read,
    // and a read that finishes after the note changed is dropped.
    const companionPath = optionsRef.current.path
    companionRef.current = { annotations: [], transcriptLines: [] }
    void readCompanionFind(companionPath).then((companion) => {
      if (optionsRef.current.path !== companionPath) return
      companionRef.current = companion
      if (barRef.current && queryRef.current.search) void scan()
    })
    if (queryRef.current.search) void scan()
  }, [close, replaceAll, replaceCurrent, scan])

  /** F3 on the page: the next match, or the bar with the word looked for last when it is closed. */
  const step = useCallback((direction: 1 | -1) => {
    if (barRef.current) stepRef.current(direction)
    else openBar()
  }, [openBar])

  /** Called when a page's text layer was (re)built or removed. */
  const registerTextLayer = useCallback((page: number, host: HTMLElement | null) => {
    if (host) textHostsRef.current.set(page, host)
    else textHostsRef.current.delete(page)
    if (!openRef.current) return
    paint()
    const settle = settleRef.current
    if (settle && Date.now() < settle.until && host && settle.hit.page === page) centre(settle.hit)
  }, [centre, paint])

  // Text box edits (also our own replace) and finished OCR change the list.
  const fieldsKey = options.fields.map((field) => `${field.id}\u0001${field.page}\u0001${field.text}`).join('\u0002')
  useEffect(() => {
    if (openRef.current && queryRef.current.search) void scan()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fieldsKey, options.ocrPages])

  // A turn of the note re-lays-out every page: keep the current match in view.
  useEffect(() => {
    const hit = hitsRef.current[indexRef.current]
    if (!openRef.current || !hit) return
    settleRef.current = { hit, until: Date.now() + SETTLE_MS }
    paint()
  }, [options.rotation, paint])

  // A different document closes the bar.
  useEffect(() => () => {
    companionRef.current = { annotations: [], transcriptLines: [] }
    if (openRef.current) close(false)
  }, [options.path, close])

  return { open, openBar, close, step, registerTextLayer }
}

/** Matches inside one page's text layer as DOM ranges (the layer's runs joined the way the page text was). */
const textRanges = (host: HTMLElement, pattern: RegExp): Range[] => {
  const spans = pdfTextLeafSpans(host)
  if (!spans.length) return []
  const { text, starts } = pdfLeafText(spans.map((span) => span.textContent ?? ''))
  const locate = (offset: number, preferEnd: boolean): { node: Node; offset: number } | null => {
    const at = pdfLeafIndexAt(starts, preferEnd ? Math.max(0, offset - 1) : offset)
    const span = spans[at]
    let local = offset - starts[at]
    if (preferEnd && local < 0) local = 0
    const walker = document.createTreeWalker(span, NodeFilter.SHOW_TEXT)
    let last: Text | null = null
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      last = node
      const length = node.data.length
      if (local < length || (preferEnd && local <= length)) return { node, offset: Math.max(0, Math.min(length, local)) }
      local -= length
    }
    return last ? { node: last, offset: last.data.length } : null
  }
  const ranges: Range[] = []
  for (const match of pdfFindRanges(text, pattern, PDF_FIND_LIMIT)) {
    const from = locate(match.start, false)
    const to = locate(match.end, true)
    if (!from || !to) continue
    const range = document.createRange()
    try {
      range.setStart(from.node, from.offset)
      range.setEnd(to.node, to.offset)
    } catch {
      continue
    }
    ranges.push(range)
  }
  return ranges
}

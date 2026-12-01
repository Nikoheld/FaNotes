import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { flushSync } from 'react-dom'
import { Link2, X } from 'lucide-react'
import {
  noteLinkAppearanceToken,
  noteLinkMarkerCss,
  noteLinkPageAtPoint,
  noteLinksWithBasis,
  type NoteLinkRecord,
} from '../lib/noteLink'
import { readUsedSheetZoom } from '../lib/paperView'
import { paperPagesSized, watchNoteEdits, watchPaperPages } from '../lib/watchPaperPages'
import { clampAspect, noteTextFieldYOnSheet } from '../lib/noteTextField'
import { HAS_INK_EXTENT_CLASS } from '../lib/paperGrow'

type MarkerLayout = {
  id: string
  left: number
  top: number
}

type NoteLinkLayerProps = {
  links: NoteLinkRecord[]
  placing: boolean
  selectedId?: string | null
  pdf: boolean
  /**
   * PDF notes: whether the blank side pages are shown. False hides the links that sit on them; left out where
   * side pages do not exist (web), those links show on their PDF page.
   */
  sidePages?: boolean
  /**
   * False while the open note's sheet is not final yet (its handwriting is still being read, so the sheet has
   * not taken its page): the marks wait instead of showing on the short sheet and jumping a moment later.
   */
  layoutReady?: boolean
  /** Identifies the open note; the settled basis of one open never carries over to another note. */
  noteKey?: string
  /** The note has a handwriting page: the sheet is final once the ink board gave it that page. */
  inkPage?: boolean
  onPlace: (point: { page: number; x: number; y: number; side?: boolean; aspect?: number }) => void
  /** Typed notes: the links with the settled sheet's basis added, on the owner's next edit (written by the app). */
  onBasis?: (links: readonly NoteLinkRecord[]) => void
  onActivate: (link: NoteLinkRecord) => void
  onSelect: (link: NoteLinkRecord) => void
  onRemove?: (link: NoteLinkRecord) => void
}

export function NoteLinkLayer({
  links: allLinks,
  placing,
  selectedId,
  pdf,
  sidePages,
  layoutReady = true,
  noteKey,
  inkPage = false,
  onPlace,
  onBasis,
  onActivate,
  onSelect,
  onRemove,
}: NoteLinkLayerProps) {
  const layerRef = useRef<HTMLDivElement>(null)
  const [layout, setLayout] = useState<MarkerLayout[]>([])
  const noteKeyRef = useRef(noteKey)
  noteKeyRef.current = noteKey
  /**
   * The basis links without one are laid out from during this open of this note: the sheet's, taken the first
   * time the sheet is ready (its handwriting page on it), so they stay where they first showed however the
   * editor's estimate of the text height changes afterwards. Not written on open (see the edit watcher).
   */
  const shownBasisRef = useRef<{ key: string | undefined; aspect: number } | null>(null)
  const openedKeyRef = useRef<string | undefined>(undefined)
  const links = useMemo(
    () => (pdf && sidePages === false ? allLinks.filter((link) => !link.side) : allLinks),
    [allLinks, pdf, sidePages],
  )

  const measure = useCallback(() => {
    const layer = layerRef.current
    if (!layer) return
    const layerRect = layer.getBoundingClientRect()
    const paper = layer.closest('.unified-paper') as HTMLElement | null
    const host = paper ?? layer
    const layoutWidth = host.offsetWidth
    const layoutHeight = host.offsetHeight
    const zoom = readUsedSheetZoom(host)
    const paperBox = {
      layoutWidth,
      layoutHeight,
      visualWidth: layoutWidth * zoom,
      visualHeight: layoutHeight * zoom,
    }
    // Nothing is laid out on a sheet that is still taking its final size (its handwriting page, a PDF's page boxes).
    // A link with a basis (`aspect`) stays at the same distance from the sheet's top however tall the sheet is.
    const sheetAspect = !pdf && layoutWidth > 1 && layoutHeight > 1 ? layoutHeight / layoutWidth : 0
    const ready = layoutReady && paperPagesSized(paper) && (!inkPage || Boolean(paper?.classList.contains(HAS_INK_EXTENT_CLASS)))
    // One basis per open: a note opened again (also after a switch that never got ready) takes its own.
    if (openedKeyRef.current !== noteKey) {
      openedKeyRef.current = noteKey
      shownBasisRef.current = null
    }
    if (ready && !pdf && (shownBasisRef.current?.key !== noteKey)) {
      const aspect = layoutWidth > 1 && layoutHeight > 1 ? clampAspect(layoutHeight / layoutWidth) : undefined
      shownBasisRef.current = aspect !== undefined ? { key: noteKey, aspect } : null
    }
    const basisNow = shownBasisRef.current
    const shownBasis = !pdf && basisNow && basisNow.key === noteKey ? basisNow.aspect : undefined
    const next = !ready ? [] : links.flatMap((link) => {
      const sidePage = pdf && link.side && sidePages
        ? paper?.querySelector<HTMLElement>(`[data-pdf-side-page="${link.page}"]`)
        : null
      // The side pages are still being laid out: no place yet.
      if (pdf && link.side && sidePages && !sidePage) return []
      const page = pdf
        ? sidePage ?? paper?.querySelector<HTMLElement>(`[data-pdf-page="${link.page}"]`)
        : null
      // The PDF's pages are not on the sheet yet: no place yet, not a fraction of the whole sheet.
      if (pdf && !page) return []
      const pageRect = page?.getBoundingClientRect()
      const css = noteLinkMarkerCss(
        sheetAspect > 0 && (link.aspect ?? shownBasis) !== undefined
          ? { x: link.x, y: noteTextFieldYOnSheet({ y: link.y, aspect: link.aspect ?? shownBasis }, sheetAspect) }
          : link,
        paperBox,
        pageRect
          ? { left: pageRect.left, top: pageRect.top, width: pageRect.width, height: pageRect.height }
          : null,
        { left: layerRect.left, top: layerRect.top },
      )
      return { id: link.id, left: css.left, top: css.top }
    })
    // Pins sit on the sheet, so a pan does not move them. Skip the render
    // when a resize measured the same places.
    setLayout((current) => (
      current.length === next.length
      && current.every((item, index) => item.id === next[index].id && item.left === next[index].left && item.top === next[index].top)
        ? current
        : next
    ))
  }, [inkPage, layoutReady, links, noteKey, pdf, sidePages])

  useLayoutEffect(() => {
    measure()
    const layer = layerRef.current
    const paper = layer?.closest('.unified-paper')
    if (!paper || typeof ResizeObserver === 'undefined') return
    // The observer runs after layout and before paint. Rendering the new
    // positions right there keeps a sheet that just took its page (a note
    // opening) from painting one frame of the old layout.
    const unwatch = watchPaperPages(paper, () => flushSync(measure), measure)
    window.addEventListener('resize', measure)
    return () => {
      unwatch()
      window.removeEventListener('resize', measure)
    }
  }, [measure])

  const handlePlace = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!placing) return
    event.preventDefault()
    event.stopPropagation()
    const layer = layerRef.current
    if (!layer) return
    const point = noteLinkPageAtPoint(event.clientX, event.clientY, layer)
    const paper = layer.closest('.unified-paper') as HTMLElement | null
    // On a typed note the new link carries the sheet's basis, like a new text box.
    const aspect = !pdf && paper && paper.offsetWidth > 1 ? clampAspect(paper.offsetHeight / paper.offsetWidth) : undefined
    onPlace(aspect !== undefined ? { ...point, aspect } : point)
  }

  const linksRef = useRef(allLinks)
  linksRef.current = allLinks
  const onBasisRef = useRef(onBasis)
  onBasisRef.current = onBasis
  const layoutReadyRef = useRef(layoutReady)
  layoutReadyRef.current = layoutReady
  const inkPageRef = useRef(inkPage)
  inkPageRef.current = inkPage
  // A link without a basis follows the sheet's height, which follows the editor's estimate of the typed text.
  // Once the opened sheet is settled, the link is laid out from that sheet's basis for the rest of this open.
  // Opening stays read-only: the basis is written only with the owner's next edit of the note.

  useEffect(() => {
    if (pdf) return undefined
    const view = layerRef.current?.closest('.unified-note-view, .paper-view') ?? layerRef.current?.closest('.unified-paper')
    if (!view) return undefined
    return watchNoteEdits(view, () => {
      const basis = shownBasisRef.current
      if (!basis || basis.key !== noteKeyRef.current) return
      const current = linksRef.current
      const next = noteLinksWithBasis(current, basis.aspect)
      if (next !== current) onBasisRef.current?.(next)
    })
  }, [pdf])

  return (
    <div
      ref={layerRef}
      className={`note-link-layer ${placing ? 'is-placing' : ''}`}
      onPointerDown={placing ? handlePlace : undefined}
    >
      {links.map((link) => {
        const position = layout.find((item) => item.id === link.id)
        const appearance = noteLinkAppearanceToken(link.style)
        const showSymbol = appearance !== 'text'
        const showText = appearance !== 'symbol'
        const selected = selectedId === link.id
        return (
          <div
            key={link.id}
            className={`note-link-wrap ${selected ? 'is-selected' : ''}`}
            style={{ left: position?.left ?? 0, top: position?.top ?? 0, ...(position ? {} : { opacity: 0, pointerEvents: 'none' }) }}
          >
            <button
              type="button"
              className={`note-link-marker is-${appearance} ${selected ? 'is-selected' : ''}`}
              title={link.label}
              aria-label={link.label}
              data-note-link-style={link.style}
              onPointerDown={(event) => {
                event.stopPropagation()
              }}
              onClick={(event) => {
                event.preventDefault()
                event.stopPropagation()
                if (placing) {
                  onSelect(link)
                  return
                }
                onActivate(link)
              }}
              onContextMenu={(event) => {
                event.preventDefault()
                onSelect(link)
              }}
            >
              {showSymbol ? <Link2 size={14} aria-hidden="true" /> : null}
              {showText ? <span>{link.label}</span> : null}
            </button>
            {onRemove && (
              <button
                type="button"
                className="note-link-remove"
                title="Verlinkung entfernen"
                aria-label="Verlinkung entfernen"
                onPointerDown={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                }}
                onClick={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  onSelect(link)
                  onRemove(link)
                }}
              >
                <X size={11} aria-hidden="true" />
              </button>
            )}
          </div>
        )
      })}
    </div>
  )
}

import { createContext, useContext, useEffect, useState } from 'react'
import type { PDFDocumentProxy } from 'pdfjs-dist'
import { translateUiText } from '../i18n'
import { pdfLinkBox, pdfLinkTarget, MAX_PDF_PAGE_LINKS, type PdfLinkBox, type PdfLinkDocument, type PdfLinkTarget } from '../lib/pdfLinks'
import { pdfViewRotation } from '../lib/pdfViewRotation'

/** Null while PDF links stay inert (no host to follow them, or the pen is writing). */
export const PdfLinkContext = createContext<((target: PdfLinkTarget) => void) | null>(null)

/** Clickable areas over the hyperlinks of one PDF page. */
export function PdfPageLinks({ pdf, number, rotation, legacyFrame }: {
  pdf: PDFDocumentProxy
  number: number
  rotation: number
  legacyFrame: boolean
}) {
  const follow = useContext(PdfLinkContext)
  const enabled = follow !== null
  const [links, setLinks] = useState<PdfLinkBox[]>([])

  useEffect(() => {
    if (!enabled) return
    let alive = true
    void (async () => {
      const page = await pdf.getPage(number)
      const annotations = await page.getAnnotations({ intent: 'display' })
      const viewport = page.getViewport({ scale: 1, rotation: pdfViewRotation(page, rotation, legacyFrame) })
      const found: PdfLinkBox[] = []
      for (const annotation of annotations) {
        if (found.length >= MAX_PDF_PAGE_LINKS || !alive) break
        const target = await pdfLinkTarget(pdf as unknown as PdfLinkDocument, annotation, number)
        const box = target && Array.isArray(annotation.rect)
          ? pdfLinkBox([
              ...viewport.convertToViewportPoint(annotation.rect[0], annotation.rect[1]),
              ...viewport.convertToViewportPoint(annotation.rect[2], annotation.rect[3]),
            ], viewport.width, viewport.height)
          : null
        if (target && box) found.push({ ...box, target })
      }
      if (alive) setLinks(found)
    })().catch(() => undefined)
    return () => { alive = false }
  }, [enabled, legacyFrame, number, pdf, rotation])

  if (!follow) return null
  return (
    <>
      {links.map((link, index) => {
        const label = 'url' in link.target ? link.target.url : `${translateUiText('Gehe zu Seite')} ${link.target.page}`
        return (
          <button
            key={index}
            type="button"
            className="pdf-page-link"
            data-i18n-ignore
            title={label}
            aria-label={label}
            style={{ left: `${link.left}%`, top: `${link.top}%`, width: `${link.width}%`, height: `${link.height}%` }}
            onClick={(event) => {
              event.stopPropagation()
              // A drag that selected text ends in a click too.
              if (window.getSelection()?.toString()) return
              follow(link.target)
            }}
          />
        )
      })}
    </>
  )
}

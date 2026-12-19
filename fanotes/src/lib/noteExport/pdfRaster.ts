/** PDF pages as PNG bytes (renderer only): the DOCX export puts one picture on each Word page. */
import { openPdfDocument } from '../pdfDocument'
import { readPdfPageTones } from '../pdfMarkPaint'

export type RenderedPage = { png: Uint8Array; widthPt: number; heightPt: number; widthPx: number; heightPx: number }

/** `dpi` may depend on the page count, so a long PDF keeps its memory in check while a short one stays sharp. */
export const renderPdfPagesToPng = async (pdfBytes: Uint8Array, dpi: number | ((pageCount: number) => number) = 200): Promise<RenderedPage[]> => {
  const copy = new Uint8Array(pdfBytes.byteLength)
  copy.set(pdfBytes)
  const { pdf, task } = await openPdfDocument(copy)
  const pages: RenderedPage[] = []
  try {
    for (let number = 1; number <= pdf.numPages; number += 1) {
      const page = await pdf.getPage(number)
      const base = page.getViewport({ scale: 1 })
      const scale = (typeof dpi === 'function' ? dpi(pdf.numPages) : dpi) / 72
      const viewport = page.getViewport({ scale })
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(viewport.width))
      canvas.height = Math.max(1, Math.round(viewport.height))
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Canvas 2D is not available.')
      context.fillStyle = '#ffffff'
      context.fillRect(0, 0, canvas.width, canvas.height)
      await page.render({ canvasContext: context, viewport, canvas }).promise
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
      if (!blob) throw new Error('PNG encoding failed.')
      pages.push({ png: new Uint8Array(await blob.arrayBuffer()), widthPt: base.width, heightPt: base.height, widthPx: canvas.width, heightPx: canvas.height })
      canvas.width = 0
      canvas.height = 0
      page.cleanup()
    }
  } finally {
    await task.destroy()
  }
  return pages
}

/** Text items per page for locating marked passages (renderer only). */
export const openPdfTextSource = async (pdfBytes: Uint8Array) => {
  const copy = new Uint8Array(pdfBytes.byteLength)
  copy.set(pdfBytes)
  const { pdf, task } = await openPdfDocument(copy)
  return {
    source: async (number: number) => {
      const page = await pdf.getPage(number)
      const content = await page.getTextContent()
      page.cleanup()
      return content.items.flatMap((item) => ('str' in item ? [{ str: item.str, transform: item.transform as number[], width: item.width, height: item.height }] : []))
    },
    /** Brightness of the page box without the page's own /Rotate, like the text items' coordinates. */
    tones: async (number: number) => {
      const page = await pdf.getPage(number)
      const viewport = page.getViewport({ scale: 600 / Math.max(1, page.getViewport({ scale: 1, rotation: 0 }).width), rotation: 0 })
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(viewport.width))
      canvas.height = Math.max(1, Math.round(viewport.height))
      try {
        await page.render({ canvas, viewport, background: '#ffffff' }).promise
        return readPdfPageTones([{ canvas }], viewport.height / viewport.width)
      } finally {
        canvas.width = 0
        canvas.height = 0
        page.cleanup()
      }
    },
    close: () => task.destroy(),
  }
}

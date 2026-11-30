/**
 * Calls `onResize` when the sheet, a PDF page or a blank side page on it
 * changes size, and `onPages` when the PDF view marks the sheet (the side pages
 * came or went, which need not change any size). Returns the cleanup.
 */
export const watchPaperPages = (paper: Element, onResize: () => void, onPages: () => void) => {
  const sizes = new ResizeObserver(onResize)
  const observePages = () => paper.querySelectorAll('[data-pdf-page], [data-pdf-side-page]').forEach((page) => sizes.observe(page))
  sizes.observe(paper)
  observePages()
  const marked = new MutationObserver(() => {
    observePages()
    onPages()
  })
  marked.observe(paper, { attributes: true, attributeFilter: ['class'] })
  return () => {
    sizes.disconnect()
    marked.disconnect()
  }
}

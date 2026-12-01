/**
 * On a PDF note's sheet once every page has its final box. Until then a page
 * not painted yet has the first page's ratio, so the sheet's height and every
 * page's place still change: nothing stored as a fraction of them may be laid
 * out, rescaled or written against it.
 */
export const PDF_PAGES_SIZED_CLASS = 'is-pdf-sized'

/** Whether marks on this sheet may be laid out now (always, unless it is a PDF whose pages are still being sized). */
export const paperPagesSized = (paper: Element | null) => (
  !paper || !paper.classList.contains('is-pdf-note') || paper.classList.contains(PDF_PAGES_SIZED_CLASS)
)

const PAGE_SELECTOR = '[data-pdf-page], [data-pdf-side-page]'
const SKIP_SELECTOR = `${PAGE_SELECTOR}, .cm-editor`

/**
 * Calls `onResize` when the sheet, a PDF page or a blank side page on it
 * changes size, and `onPages` when the PDF view marks the sheet (the side pages
 * came or went, which need not change any size) or puts new page boxes on it.
 * Returns the cleanup.
 *
 * Page boxes come and go after the layers that place marks on them mounted: a
 * PDF that loads slowly mounts its pages seconds later, and turning the side
 * pages on wraps every page in a new box. Those boxes are observed as they
 * come; a mark laid out against a page box that was replaced stayed where the
 * old box had been until the sheet itself changed size.
 */
export const watchPaperPages = (paper: Element, onResize: () => void, onPages: () => void) => {
  const sizes = new ResizeObserver(onResize)
  const observed = new WeakSet<Element>()
  const observePages = () => {
    paper.querySelectorAll(PAGE_SELECTOR).forEach((page) => {
      if (observed.has(page)) return
      observed.add(page)
      sizes.observe(page)
    })
  }
  sizes.observe(paper)
  observePages()
  const marked = new MutationObserver((records) => {
    let changed = false
    for (const record of records) {
      if (record.type === 'attributes') {
        changed = true
        continue
      }
      // Text layers inside a page and the typed text change all the time; only boxes outside them can be pages.
      const target = record.target
      if (!(target instanceof Element) || target.closest(SKIP_SELECTOR)) continue
      for (const node of record.addedNodes) {
        if (node instanceof Element && (node.matches(PAGE_SELECTOR) || node.querySelector(PAGE_SELECTOR))) changed = true
      }
    }
    if (!changed) return
    observePages()
    onPages()
  })
  marked.observe(paper, { attributes: true, attributeFilter: ['class'], childList: true, subtree: true })
  return () => {
    sizes.disconnect()
    marked.disconnect()
  }
}

/**
 * Calls `onSettled` once the sheet has kept its size for `quietMs` and `ready()` holds (the note's handwriting
 * page is on it, a PDF's pages are sized). A sheet that keeps changing (the editor measuring lines it had only
 * estimated, a late page) postpones it. Returns the cleanup.
 */
export const watchSheetSettled = (paper: Element, ready: () => boolean, onSettled: () => void, quietMs = 400) => {
  let timer = 0
  let done = false
  const arm = () => {
    if (done) return
    if (timer) window.clearTimeout(timer)
    timer = window.setTimeout(() => {
      timer = 0
      if (!ready()) {
        arm()
        return
      }
      done = true
      sizes.disconnect()
      onSettled()
    }, quietMs)
  }
  const sizes = new ResizeObserver(arm)
  sizes.observe(paper)
  arm()
  return () => {
    done = true
    if (timer) window.clearTimeout(timer)
    sizes.disconnect()
  }
}

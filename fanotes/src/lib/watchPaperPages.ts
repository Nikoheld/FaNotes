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

/**
 * Puts `name` on the sheet and keeps it there until the returned cleanup runs. A mark that is set once and then
 * dropped by someone else is gone for good: the PDF view sets `is-pdf-sized` only when its pages become sized, so a
 * sheet that lost it hid its handwriting and text boxes until a reload. Anything that writes the sheet's whole class
 * attribute drops it (a React `className` render did, when a pasted picture added `has-worksheet`). A removal is
 * undone in the same microtask checkpoint, before the next paint.
 */
export const holdPaperClass = (paper: Element, name: string) => {
  paper.classList.add(name)
  const keep = new MutationObserver(() => {
    if (!paper.classList.contains(name)) paper.classList.add(name)
  })
  keep.observe(paper, { attributes: true, attributeFilter: ['class'] })
  return () => {
    keep.disconnect()
    paper.classList.remove(name)
  }
}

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
 * Calls `onEdit` right before the owner changes the note: typing or deleting in the text or a text box
 * (`beforeinput`), paste, cut and drop, and a pen or eraser stroke on the active ink board. Opening, clicking,
 * scrolling and arrow keys are not edits. Returns the cleanup.
 */
export const watchNoteEdits = (view: Element, onEdit: () => void) => {
  const edit = () => onEdit()
  const pen = (event: Event) => {
    if (event.target instanceof Element && event.target.closest('.lw-drawing-board.is-input-active')) onEdit()
  }
  const events = ['beforeinput', 'paste', 'cut', 'drop']
  for (const name of events) view.addEventListener(name, edit, true)
  view.addEventListener('pointerdown', pen, true)
  return () => {
    for (const name of events) view.removeEventListener(name, edit, true)
    view.removeEventListener('pointerdown', pen, true)
  }
}

/**
 * How high a note's sheet stays below an imported PDF or picture.
 *
 * Ink is stored as fractions of its page, and the sheet is that page. With a document in the text the sheet is only as
 * high as its content (styles.css `.has-worksheet`: no empty room below it), so a page saved higher, which is every
 * page of the tablet, was drawn squeezed, and the next save kept it like that. A page that holds ink therefore keeps
 * its height; a page without ink stays as short as its content.
 */
const HELD_HEIGHT = '--ink-sheet-height'

/** Holds the sheet at `height` paper px, or lets it be as high as its content (null). */
export const holdInkSheet = (paper: HTMLElement, height: number | null) => {
  if (height !== null && height > 1) paper.style.setProperty(HELD_HEIGHT, `${Math.round(height)}px`)
  else paper.style.removeProperty(HELD_HEIGHT)
}

/** Paper px the content of the sheet needs by itself. */
const contentHeight = (paper: HTMLElement) => {
  const before = paper.style.minHeight
  paper.style.minHeight = '0px'
  const height = paper.offsetHeight
  paper.style.minHeight = before
  return height
}

/**
 * v2026.12.2-beta.4 stored the page of a note it had inserted a note into 900 / 820 as high as its content, sometimes
 * measured without the hidden line of the handwriting (28 px).
 */
const INSERTED_STRETCH = 900 / 820
const HIDDEN_LINE_SLACK = 30
const SETTLED_MS = 300
/** The page a tablet note starts with; no insertion made one. */
const START_HEIGHT = 1273

/** Whether that version can have written the page: its height is not a whole number, or the desktop saved it since. */
export const mayBeStretchedInsert = (ink: { sourceHeight?: unknown; transcriptMode?: unknown }) => (
  typeof ink.sourceHeight === 'number' && ink.sourceHeight !== START_HEIGHT && (!Number.isInteger(ink.sourceHeight) || ink.transcriptMode !== undefined)
)

/** Whether a page `stored` px high is one of those: its content ends where that version drew the page's end. */
export const isStretchedInsert = (stored: number, content: number) => (
  content > 1 && content - stored / INSERTED_STRETCH >= -1.5 && content - stored / INSERTED_STRETCH <= HIDDEN_LINE_SLACK
)

/**
 * Calls `adopt` with the real height of a page that beta stored stretched, as soon as its documents are laid out: the
 * ink then stands where it was written, as it did before the sheet was held. `stored` returns null when there is
 * nothing to correct (no ink, or the page was changed since it was opened).
 */
export const watchStretchedInsert = (paper: HTMLElement | null, stored: () => number | null, adopt: (height: number) => void) => {
  if (!paper || typeof ResizeObserver === 'undefined') return () => {}
  const check = () => {
    // Placed pictures have a rule of their own, and a PDF note's sheet is its pages.
    if (!paper.classList.contains('has-worksheet') || paper.classList.contains('is-pdf-note') || paper.dataset.sheetImages) return
    const height = stored()
    if (height === null) return
    const content = contentHeight(paper)
    if (isStretchedInsert(height, content)) adopt(content)
  }
  // Text and documents are laid out one after the other: measured once they stand still.
  let timer = 0
  const sizes = new ResizeObserver(() => {
    window.clearTimeout(timer)
    timer = window.setTimeout(check, SETTLED_MS)
  })
  const watched = new Set<Element>()
  const watch = () => paper.querySelectorAll(':scope > .worksheet-layer, :scope > .editor-pane').forEach((layer) => {
    if (watched.has(layer)) return
    watched.add(layer)
    sizes.observe(layer)
  })
  const layers = new MutationObserver(watch)
  layers.observe(paper, { childList: true })
  watch()
  return () => { window.clearTimeout(timer); sizes.disconnect(); layers.disconnect() }
}

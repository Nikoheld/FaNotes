// What stands in the main window, for `window_snapshot` of the audit access (electron/audit/live-tools.cjs): a list of its
// parts, and whether a picture of it may be taken. Loaded with the first question. It only looks: nothing here changes
// the window, also not to hide something. One exception, for a moment: a small mark in the access bar (`drawMark`).
//
// What may be seen is a list, not what may not. Settings, sign-in, shares, every dialog, menu or page that is not in it,
// and whatever comes later, is closed: a picture is refused while it is open, and the list gives only the app's own words.
import { ownUiTexts } from '../../i18n'
import { SHARED_INBOX_FOLDER } from '../sync/sharedInbox'

/** From the outside in: in each of these only these parts. */
const OPEN: readonly (readonly [string, string])[] = [
  ['body', '#root, #audit-bar-root, .lw-pen-pointer, .lw-laser-layer, .lw-laser-dot'],
  ['#root', '.app-shell'],
  ['.app-shell', '.ribbon, .app-body, .snow-layer'],
  ['.app-body', '.sidebar, .workspace, .right-inspector'],
  ['.workspace', 'h1, .tabs-bar, .editor-toolbar, .editor-stage'],
  ['.editor-stage', '.editor-stage-main'],
  ['.editor-stage-main', '.editor-split, .editor-placeholder, .vault-overview'],
]
/** Layers above the page that belong to the note, or to the window as it always is: the bar, snow, the zoom of the sheet, the pen. */
const LAYERS = '#audit-bar-root, .app-shell > .snow-layer, .paper-view-hud, .lw-pen-pointer, .lw-laser-layer, .lw-laser-dot'
const OVERLAYS = 'dialog, [popover], [aria-modal], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="tooltip"]'
const FRAMES = 'iframe, frame, webview, object, embed'
/**
 * Every place outside of a dialog that shows a person: who edits a note (SharePresence.tsx), who is in it (LivePeople.tsx),
 * where their pen (DrawingBoard.tsx) and their cursor is (y-codemirror.next), and who shares with the owner: the list, and
 * the folder of a share, which has the name of that person (`chooseLocalRoot` in userShares.ts), also while it is renamed.
 */
const PEOPLE = `.share-presence, .live-avatar, .live-pen, .cm-ySelectionCaret, .shared-with-me__list, [data-path^="${SHARED_INBOX_FOLDER}/"], [data-renaming^="${SHARED_INBOX_FOLDER}/"]`
/** The text of a note: only its length is said, `note_content` gives it. */
const NOTE_TEXT = '.cm-content, [contenteditable="true"], .markdown-preview, .textLayer'

type Why = 'other' | 'frame' | 'secret' | 'people'
export type WindowRow = {
  depth: number; role: string; box: number[]; words?: string; withheld?: true; characters?: number; secret?: true; filled?: boolean
  disabled?: true; checked?: boolean; expanded?: boolean; selected?: boolean; pressed?: boolean; focused?: true
}

const ROLES: Record<string, string> = {
  A: 'link', ARTICLE: 'article', ASIDE: 'complementary', BUTTON: 'button', CANVAS: 'canvas', DIALOG: 'dialog', FORM: 'form', H1: 'heading', H2: 'heading', H3: 'heading', H4: 'heading', H5: 'heading', H6: 'heading',
  IFRAME: 'frame', IMG: 'img', LI: 'listitem', MAIN: 'main', NAV: 'navigation', OL: 'list', PROGRESS: 'progressbar', SELECT: 'combobox', TABLE: 'table', TEXTAREA: 'textbox', UL: 'list', VIDEO: 'video',
}
const INPUTS: Record<string, string> = { button: 'button', checkbox: 'checkbox', radio: 'radio', range: 'slider', submit: 'button' }
const ROWS = 5000
const WORDS = 300

const roleOf = (element: Element) => element.getAttribute('role') ?? (element instanceof HTMLInputElement ? INPUTS[element.type] ?? 'textbox' : ROLES[element.tagName]) ?? null
/** What shows something without words. */
const DRAWN = `img, svg, canvas, video, input, textarea, select, progress, meter, ${FRAMES}`
const isVisible = (element: Element): boolean => (element.parentElement && getComputedStyle(element).display === 'contents' ? isVisible(element.parentElement) : element.checkVisibility({ visibilityProperty: true }))
const isWider = (boxes: DOMRectList, than: number) => [...boxes].some((box) => box.width > than && box.height > than)
const isSeen = (element: Element) => isWider(element.getClientRects(), 0) && isVisible(element)
/** Words that stand in the element itself, also when it has no box or no height of its own. */
const wordsSeen = (element: Element) => [...element.childNodes].some((node) => {
  if (node.nodeType !== Node.TEXT_NODE || !(node as Text).data.trim()) return false
  const range = document.createRange()
  range.selectNode(node)
  return isWider(range.getClientRects(), 1)
})
/**
 * Whether the element itself can be seen in a picture. Many layers are always there and empty, and a line that only a screen
 * reader says is one pixel large: neither is a reason to refuse one.
 */
const isShown = (element: Element, style: CSSStyleDeclaration) => {
  if (!isVisible(element)) return false
  const large = isWider(element.getClientRects(), 1)
  if (large && (element.shadowRoot || element.matches(DRAWN) || style.backgroundImage !== 'none')) return true
  if (!large && /^(?:hidden|clip)$/u.test(style.overflow) && style.display !== 'contents') return false
  return ['::before', '::after'].some((part) => !['none', 'normal', '""'].includes(getComputedStyle(element, part).content)) || wordsSeen(element)
}
const ownText = (element: Element) => [...element.childNodes].map((node) => (node.nodeType === Node.TEXT_NODE ? (node as Text).data : ' ')).join('').replace(/\s+/gu, ' ').trim()
const flag = (element: Element, name: string) => { const value = element.getAttribute(`aria-${name}`); return value === 'true' ? true : value === 'false' ? false : undefined }

/** Why this part is closed although what is around it is open. */
const whyClosed = (element: Element, position: string, silent: boolean): Why | null => {
  if (element.matches('input[type="password"]')) return 'secret'
  if (element.matches(FRAMES) || element.shadowRoot) return 'frame'
  if (element.matches(PEOPLE) || (!silent && ownText(element).startsWith(`${SHARED_INBOX_FOLDER}/`))) return 'people'
  if (element.matches(OVERLAYS) || (position === 'fixed' && !element.closest(LAYERS))) return 'other'
  const around = element.parentElement
  return around && OPEN.some(([outer, parts]) => around.matches(outer) && !element.matches(parts)) ? 'other' : null
}

/** Goes over everything that is seen. Gives why there is no picture: the first closed thing that shows. `row`: called for each part worth a line. */
const walk = (row?: (element: Element, depth: number, closed: boolean, noteText: boolean) => boolean): Why | null => {
  let why: Why | null = null
  const visit = (element: Element, depth: number, closed: Why | null, silent: boolean) => {
    const style = getComputedStyle(element)
    if (style.display === 'none') return
    const own = closed ?? whyClosed(element, style.position, silent)
    const seen = isSeen(element)
    if (own && !why && isShown(element, style)) why = own
    const noteText = element.matches(NOTE_TEXT)
    const said = !silent && seen && row?.(element, depth, own !== null, noteText) === true
    for (const child of element.children) visit(child, said ? depth + 1 : depth, own, silent || noteText || element instanceof SVGElement)
  }
  visit(document.body, 0, null, false)
  return why
}

/**
 * The parts of the window. `text`: also words that are not the app's own, but only from what is open, and only what can be
 * read there. What stands in an attribute (`title`, `aria-label`, …) is given when it is a text of the app and never else:
 * the title of the cloud button holds the address of the account.
 */
export const describeWindow = async ({ text }: { text: boolean }) => {
  const isOwn = await ownUiTexts()
  const rows: WindowRow[] = []
  let left = 0
  const say = (element: Element, words: string, closed: boolean): Partial<WindowRow> => {
    if (!words) return {}
    if (isOwn(element, words) || (text && !closed)) return { words: words.slice(0, WORDS) }
    return { withheld: true, ...(closed ? {} : { characters: words.length }) }
  }
  walk((element, depth, closed, noteText) => {
    const role = roleOf(element)
    const words = ownText(element)
    if (!role && !words && !noteText) return false
    if (rows.length >= ROWS) { left += 1; return false }
    const { x, y, width, height } = element.getBoundingClientRect()
    const found: WindowRow = { depth, role: noteText ? 'note-text' : role ?? 'text', box: [x, y, width, height].map(Math.round) }
    rows.push(found)
    if (noteText) { if (!closed) found.characters = element.textContent?.length ?? 0; return true }
    const field = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
    if (field && element.type === 'password') { found.secret = true; return true }
    const labels = ['aria-label', 'alt', 'placeholder', ...(role ? ['title'] : [])].map((name) => element.getAttribute(name)?.trim() ?? '').filter(Boolean)
    const inIt = element instanceof HTMLSelectElement ? element.selectedOptions[0]?.text.trim() ?? '' : words
    const own = labels.find((one) => isOwn(element, one)) ?? ''
    // A title only for what has no words of its own.
    const said = own && own !== element.getAttribute('title')?.trim() ? own : inIt || own
    if (said) Object.assign(found, say(element, said, closed))
    else if (labels.length) found.withheld = true
    if (field && found.role === 'textbox') found.filled = element.value !== ''
    if (element.matches(':disabled') || flag(element, 'disabled')) found.disabled = true
    if (element === document.activeElement) found.focused = true
    const checked = element instanceof HTMLInputElement && ['checkbox', 'radio'].includes(element.type) ? element.checked : flag(element, 'checked')
    for (const [name, value] of [['checked', checked], ['expanded', flag(element, 'expanded')], ['selected', flag(element, 'selected')], ['pressed', flag(element, 'pressed')]] as const) if (value !== undefined) found[name] = value
    return true
  })
  return { rows, left, width: innerWidth, height: innerHeight }
}

const FRAME_MS = 1000
/** Longer than a picture takes; then nobody asks any more. */
const WATCH_MS = 15_000
const HAPPENS = ['input', 'change', 'keydown', 'pointerdown', 'wheel', 'scroll', 'resize', 'focusin']
/** Says once whether the window is still as it was, and stops looking. */
let isSame: (() => boolean) | null = null

const watch = () => {
  let same = true
  const changed = () => { same = false }
  const observer = new MutationObserver(changed)
  observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
  for (const name of HAPPENS) window.addEventListener(name, changed, { capture: true, passive: true })
  const end = () => { clearTimeout(timer); observer.disconnect(); for (const name of HAPPENS) window.removeEventListener(name, changed, { capture: true }) }
  const timer = setTimeout(() => { endPicture() }, WATCH_MS)
  return () => { if (observer.takeRecords().length) changed(); end(); return same && !document.hidden }
}
/** False when the window does not paint. That these are over does not say that they are on the screen: the mark does. */
const twoFrames = () => new Promise<boolean>((resolve) => {
  const timer = setTimeout(() => resolve(false), FRAME_MS)
  requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(true) }))
})

/** The side of one field of the mark: also at half the size its middle is one colour. */
const FIELD = 8
/** `[red, green, blue]`, new for every picture. */
type Colour = readonly number[]
let mark: HTMLElement | null = null
/**
 * On a slow page the last picture can still show what was closed long ago. So a row of small fields in colours the main
 * process has just made up is drawn with what was looked at: a picture that shows them shows nothing older. It stands at
 * the edge of the access bar, which is above everything and goes with the access, and moves nothing. Gives the middle of
 * each field as a part of the width and the height, or null without the bar.
 */
const drawMark = (colours: readonly Colour[]) => {
  const bar = document.getElementById('audit-bar-root')
  if (!bar) return null
  const { top, height } = bar.getBoundingClientRect()
  const [first, ...others] = colours.map((colour) => `rgb(${colour.map(Number).join(' ')})`)
  mark = document.createElement('div')
  mark.setAttribute('aria-hidden', 'true')
  Object.assign(mark.style, {
    all: 'initial', position: 'fixed', left: `${FIELD}px`, top: `${Math.round(top + (height - FIELD) / 2)}px`, width: `${FIELD}px`, height: `${FIELD}px`, pointerEvents: 'none', forcedColorAdjust: 'none',
    background: first, boxShadow: others.map((colour, index) => `${(index + 1) * FIELD}px 0 ${colour}`).join(', '),
  })
  bar.append(mark)
  const box = mark.getBoundingClientRect()
  return colours.map((_colour, index) => [(box.x + (index + 0.5) * FIELD) / innerWidth, (box.y + FIELD / 2) / innerHeight])
}
const endPicture = () => {
  const same = isSame?.() === true
  isSame = null
  // Also what has grown by a style alone.
  const why = same && walk()
  mark?.remove()
  mark = null
  return same && !why
}

/**
 * Before a picture: `{ why }` when there may be none, or `{ words, at }`: all that can be read in the window, for the main
 * process to look for secrets in, and where the mark is. From here on every change counts, until `afterPicture`.
 */
export const beforePicture = async (colours: readonly Colour[]): Promise<{ why: Why | 'hidden' | 'drawing' } | { words: string; at: number[][] }> => {
  endPicture()
  const why = document.hidden ? 'hidden' : walk()
  if (why) return { why }
  // All in one go: nothing can happen between the look, the mark and the watch.
  const at = drawMark(colours)
  if (!at) return { why: 'drawing' }
  isSame = watch()
  const own = isSame
  if (await twoFrames()) return { words: [document.body.innerText, ...[...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')].map((field) => field.value || field.placeholder)].join('\n'), at }
  if (own === isSame) endPicture()
  return { why: 'hidden' }
}
/** After it: whether the picture shows exactly what `beforePicture` has looked at. Asked in any case: it takes the mark away. */
export const afterPicture = () => ({ same: endPicture() })

// What stands in the main window, for `window_snapshot` of the audit access (electron/audit/live-tools.cjs): a list of its
// parts, and whether a picture of it may be taken. Loaded with the first question. It only looks: nothing here changes
// the window, also not to hide something.
//
// What may be seen is a list, not what may not. Settings, sign-in, shares, every dialog, menu or page that is not in it,
// and whatever comes later, is closed: a picture is refused while it is open, and the list gives only the app's own words.
import { ownUiTexts } from '../../i18n'

/** From the outside in: in each of these only these parts. */
const OPEN: readonly (readonly [string, string])[] = [
  ['body', '#root, #audit-bar-root'],
  ['#root', '.app-shell'],
  ['.app-shell', '.ribbon, .app-body, .snow-layer'],
  ['.app-body', '.sidebar, .workspace, .right-inspector'],
  ['.workspace', 'h1, .tabs-bar, .editor-toolbar, .editor-stage'],
  ['.editor-stage', '.editor-stage-main'],
  ['.editor-stage-main', '.editor-split, .editor-placeholder, .vault-overview'],
]
const OVERLAYS = 'dialog, [popover], [aria-modal], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="tooltip"]'
const FRAMES = 'iframe, frame, webview, object, embed'
/** Who a note is shared with. */
const PEOPLE = '.share-presence, .shared-with-me__list'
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
const isSeen = (element: Element) => element.checkVisibility({ visibilityProperty: true }) && [...element.getClientRects()].some((box) => box.width > 0 && box.height > 0)
const ownText = (element: Element) => [...element.childNodes].map((node) => (node.nodeType === Node.TEXT_NODE ? (node as Text).data : ' ')).join('').replace(/\s+/gu, ' ').trim()
const flag = (element: Element, name: string) => { const value = element.getAttribute(`aria-${name}`); return value === 'true' ? true : value === 'false' ? false : undefined }

/** Why this part is closed although what is around it is open. */
const whyClosed = (element: Element, position: string): Why | null => {
  if (element.matches('input[type="password"]')) return 'secret'
  if (element.matches(FRAMES) || element.shadowRoot) return 'frame'
  if (element.matches(PEOPLE)) return 'people'
  if (element.matches(OVERLAYS) || (position === 'fixed' && !element.closest('#audit-bar-root'))) return 'other'
  const around = element.parentElement
  return around && OPEN.some(([outer, parts]) => around.matches(outer) && !element.matches(parts)) ? 'other' : null
}

/** Goes over everything that is seen. `why`: the first thing that is closed. `row`: called for each part worth a line. */
const walk = (row?: (element: Element, depth: number, closed: boolean, noteText: boolean) => boolean): Why | null => {
  let why: Why | null = null
  const visit = (element: Element, depth: number, closed: Why | null, silent: boolean) => {
    const style = getComputedStyle(element)
    if (style.display === 'none') return
    const own = closed ?? whyClosed(element, style.position)
    const seen = isSeen(element)
    if (own && seen) why ??= own
    const noteText = element.matches(NOTE_TEXT)
    const said = !silent && seen && row?.(element, depth, own !== null, noteText) === true
    for (const child of element.children) visit(child, said ? depth + 1 : depth, own, silent || noteText || element instanceof SVGElement)
  }
  visit(document.body, 0, null, false)
  return why
}

/** The parts of the window. `text`: also words that are not the app's own, but only from what is open. */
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
    const label = element.getAttribute('aria-label') ?? element.getAttribute('alt') ?? element.getAttribute('placeholder') ?? ''
    Object.assign(found, say(element, (label || (element instanceof HTMLSelectElement ? element.selectedOptions[0]?.text ?? '' : words) || (role ? element.getAttribute('title') ?? '' : '')).trim(), closed))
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
const WATCH_MS = 10_000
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
  const timer = setTimeout(() => { changed(); end() }, WATCH_MS)
  return () => { if (observer.takeRecords().length) changed(); end(); return same && !document.hidden }
}
/** What is taken away now can still stand in the picture that was painted last. False when the window does not paint. */
const twoFrames = () => new Promise<boolean>((resolve) => {
  const timer = setTimeout(() => resolve(false), FRAME_MS)
  requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timer); resolve(true) }))
})

/**
 * Before a picture: `{ why }` when there may be none, or `{ words }`, all that can be read in the window, for the main
 * process to look for secrets in. From here on every change counts, until `afterPicture`.
 */
export const beforePicture = async (): Promise<{ why: Why | 'hidden' } | { words: string }> => {
  isSame?.()
  isSame = watch()
  const why = document.hidden ? 'hidden' : walk()
  const painted = !why && await twoFrames()
  if (painted) return { words: [document.body.innerText, ...[...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')].map((field) => field.value)].join('\n') }
  isSame?.()
  isSame = null
  return { why: why ?? 'hidden' }
}
/** After it: whether the picture shows exactly what `beforePicture` has looked at. */
export const afterPicture = () => { const same = isSame?.() === true; isSame = null; return { same } }

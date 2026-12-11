/**
 * Web pages (.html/.htm) in the vault, desktop only: the read-only view and "Als Notiz übernehmen".
 *
 * Isolation (security-critical, see also HtmlFileView.tsx):
 * 1. The page is parsed with DOMParser (which never runs scripts) and rebuilt from what is left after removing
 *    scripts, frames, objects, <base>, <meta>, <link>, event handler attributes and every URL attribute that could
 *    load something; pictures and stylesheets are only ever data: URLs or inline text that FaNotes put there.
 * 2. The result is shown in an iframe with `sandbox="allow-popups"`: no allow-scripts, no allow-same-origin, so the
 *    frame has an opaque origin, never runs script and cannot reach window.fanotes, the preload or the parent DOM.
 *    allow-popups only lets a clicked link ask for a new window, which the main process turns into the system
 *    browser (setWindowOpenHandler -> openExternalSafely: http, https and mailto only) and denies.
 * 3. A Content-Security-Policy in the frame itself (`default-src 'none'`, pictures and fonts from data: only,
 *    inline styles only) on top of the app's own policy, which a srcdoc frame inherits. Nothing from the network
 *    loads, even if a part of the page slipped through step 1.
 * Remote pictures and stylesheets load only after the user asks ("Einmal laden"): the main process fetches them
 * without cookies or referrer, and they come back as data: URLs / inline CSS.
 */
import { imageCandidates } from './noteImagePaths'

export const isHtmlFilePath = (path: string) => /\.html?$/iu.test(path)

export type HtmlRemoteItem = { url: string; kind: 'image' | 'css' }
export type HtmlRemoteResult = { url: string; ok: boolean; dataUrl?: string; css?: string }

/** The frame's own policy. `img-src data:` also covers CSS backgrounds; there is no script-src, so no script at all. */
export const HTML_VIEW_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:; media-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'"

const DROPPED_ELEMENTS = new Set([
  'script', 'noscript', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'base', 'meta', 'portal', 'template',
  'param', 'audio', 'video', 'source', 'track', 'foreignobject', 'animate', 'set', 'animatemotion', 'animatetransform', 'handler', 'listener',
])
/** Attributes that load something, navigate or submit. `href`, `src` and `style` are handled on their own. */
const DROPPED_ATTRIBUTES = new Set(['srcset', 'ping', 'formaction', 'action', 'background', 'poster', 'lowsrc', 'dynsrc', 'longdesc', 'manifest', 'codebase', 'archive', 'data', 'target', 'http-equiv', 'imagesrcset', 'xlink:href', 'srcdoc', 'download', 'integrity'])

const isRemoteUrl = (value: string) => /^(?:https?:)?\/\//iu.test(value.trim())
const absoluteRemote = (value: string) => {
  const trimmed = value.trim()
  try {
    const url = new URL(trimmed.startsWith('//') ? `https:${trimmed}` : trimmed)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

/** The vault path a relative reference of the page means (relative to the page's folder), or null (URL, climbs out of the vault). */
export function htmlLocalTarget(reference: string, filePath: string): string | null {
  let value = reference.trim().replace(/[?#].*$/u, '')
  if (!value || /^[a-z][a-z0-9+.-]*:/iu.test(value) || value.startsWith('//') || value.startsWith('\\')) return null
  try { value = decodeURIComponent(value) } catch { /* keep the raw path */ }
  const target = imageCandidates(value, filePath)[0] ?? null
  return target && !target.startsWith('.fanotes/') ? target : null
}

export type HtmlResources = {
  /** vault path -> data URL of a picture next to the page */
  localImages: string[]
  /** vault path -> text of a stylesheet next to the page */
  localStyles: string[]
  remote: HtmlRemoteItem[]
}

const stylesheetLinks = (doc: Document) => Array.from(doc.querySelectorAll('link[href]'))
  .filter((link) => (link.getAttribute('rel') ?? '').toLowerCase().split(/\s+/u).includes('stylesheet'))

/** What a page refers to: pictures and stylesheets next to it, and remote ones (which stay blocked until asked for). */
export function scanHtmlResources(html: string, filePath: string): HtmlResources {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const localImages = new Set<string>()
  const localStyles = new Set<string>()
  const remote = new Map<string, HtmlRemoteItem>()
  for (const image of Array.from(doc.querySelectorAll('img[src]'))) {
    const source = image.getAttribute('src') ?? ''
    if (isRemoteUrl(source)) {
      const url = absoluteRemote(source)
      if (url) remote.set(`image:${url}`, { url, kind: 'image' })
    } else {
      const target = htmlLocalTarget(source, filePath)
      if (target && /\.(?:png|jpe?g|gif|webp|svg|bmp|avif)$/iu.test(target)) localImages.add(target)
    }
  }
  for (const link of stylesheetLinks(doc)) {
    const href = link.getAttribute('href') ?? ''
    if (isRemoteUrl(href)) {
      const url = absoluteRemote(href)
      if (url) remote.set(`css:${url}`, { url, kind: 'css' })
    } else {
      const target = htmlLocalTarget(href, filePath)
      if (target && /\.css$/iu.test(target)) localStyles.add(target)
    }
  }
  return { localImages: [...localImages].slice(0, 200), localStyles: [...localStyles].slice(0, 20), remote: [...remote.values()].slice(0, 64) }
}

export type HtmlViewInput = {
  html: string
  filePath: string
  localImages: Map<string, string>
  localStyles: Map<string, string>
  /** Remote pictures and stylesheets fetched after the user asked; null while they are blocked. */
  remote: Map<string, HtmlRemoteResult> | null
}

export type HtmlViewDocument = { srcdoc: string; title: string; blocked: number }

/** `</style` inside inserted CSS would end the element early when the frame parses it. */
const safeCss = (css: string) => css.replace(/<\/(style)/giu, '<\\/$1')

const VIEW_CSS = `:where(html){background:#fff;color:#111;color-scheme:light}
:where(body){margin:16px;font-family:system-ui,-apple-system,"Segoe UI",sans-serif;line-height:1.5;overflow-wrap:anywhere}
:where(img){max-width:100%;height:auto}
img[data-fanotes-blocked]{display:inline-block;min-width:32px;min-height:24px;outline:1px dashed #9aa0a6;outline-offset:-1px;background:#f1f3f4}`

function sanitizeElement(element: Element, input: HtmlViewInput, counter: { blocked: number }) {
  const tag = element.tagName.toLowerCase()
  for (const attribute of Array.from(element.attributes)) {
    const name = attribute.name.toLowerCase()
    if (name.startsWith('on') || DROPPED_ATTRIBUTES.has(name) || name.includes(':href')) element.removeAttribute(attribute.name)
  }
  if (element.hasAttribute('src')) {
    const source = element.getAttribute('src') ?? ''
    element.removeAttribute('src')
    if (tag === 'img') {
      if (/^data:image\/[a-z0-9.+-]+[;,]/iu.test(source.trim())) {
        element.setAttribute('src', source.trim())
      } else if (isRemoteUrl(source)) {
        const url = absoluteRemote(source)
        const loaded = url ? input.remote?.get(url) : undefined
        if (loaded?.dataUrl) {
          element.setAttribute('src', loaded.dataUrl)
        } else {
          counter.blocked += 1
          element.setAttribute('data-fanotes-blocked', '')
        }
      } else {
        const target = htmlLocalTarget(source, input.filePath)
        const dataUrl = target ? input.localImages.get(target) : undefined
        if (dataUrl) element.setAttribute('src', dataUrl)
      }
    }
  }
  if (element.hasAttribute('href')) {
    const href = (element.getAttribute('href') ?? '').trim()
    element.removeAttribute('href')
    if (href.startsWith('#')) {
      element.setAttribute('href', href)
    } else if (tag === 'a' && /^(?:https?:|mailto:)/iu.test(href)) {
      // Opens through the main process in the system browser, never inside the app (see the comment at the top).
      element.setAttribute('href', href)
      element.setAttribute('target', '_blank')
      element.setAttribute('rel', 'noopener noreferrer')
    } else if (tag === 'a' && href) {
      element.setAttribute('title', href)
    }
  }
}

/** The sanitized page as the frame's srcdoc. */
export function buildHtmlView(input: HtmlViewInput): HtmlViewDocument {
  const doc = new DOMParser().parseFromString(input.html, 'text/html')
  const title = (doc.querySelector('title')?.textContent ?? '').replace(/\s+/gu, ' ').trim()
  const counter = { blocked: 0 }
  // Stylesheets become inline <style> when FaNotes has their text, else they are dropped.
  for (const link of Array.from(doc.querySelectorAll('link'))) {
    const rel = (link.getAttribute('rel') ?? '').toLowerCase().split(/\s+/u)
    const href = link.getAttribute('href') ?? ''
    let css: string | undefined
    if (rel.includes('stylesheet')) {
      if (isRemoteUrl(href)) {
        const url = absoluteRemote(href)
        css = url ? input.remote?.get(url)?.css : undefined
        if (css === undefined) counter.blocked += 1
      } else {
        const target = htmlLocalTarget(href, input.filePath)
        css = target ? input.localStyles.get(target) : undefined
      }
    }
    if (css !== undefined) {
      const style = doc.createElement('style')
      style.textContent = safeCss(css)
      link.replaceWith(style)
    } else {
      link.remove()
    }
  }
  for (const element of Array.from(doc.querySelectorAll('*'))) {
    if (!element.isConnected) continue
    if (DROPPED_ELEMENTS.has(element.tagName.toLowerCase())) { element.remove(); continue }
    sanitizeElement(element, input, counter)
  }
  const head = doc.head ?? doc.documentElement.insertBefore(doc.createElement('head'), doc.body)
  const policy = doc.createElement('meta')
  policy.setAttribute('http-equiv', 'Content-Security-Policy')
  policy.setAttribute('content', HTML_VIEW_CSP)
  const referrer = doc.createElement('meta')
  referrer.setAttribute('name', 'referrer')
  referrer.setAttribute('content', 'no-referrer')
  const prefetch = doc.createElement('meta')
  prefetch.setAttribute('http-equiv', 'x-dns-prefetch-control')
  prefetch.setAttribute('content', 'off')
  const base = doc.createElement('style')
  base.textContent = VIEW_CSS
  // The policy comes first, before anything the page brings.
  head.prepend(policy, referrer, prefetch, base)
  return { srcdoc: `<!DOCTYPE html>${doc.documentElement.outerHTML}`, title, blocked: counter.blocked }
}

export type HtmlNoteApi = {
  storeImage: (source: { path: string } | { dataUrl: string }) => Promise<{ relativePath: string }>
}

const IMAGE_TOKEN = (index: number) => `@@FANOTESHTMLIMG${index}@@`
const escapeAlt = (alt: string) => alt.replace(/[[\]\\]/gu, '\\$&')

/**
 * "Als Notiz übernehmen": the page as Markdown. Pictures next to the page (and remote ones that were loaded once)
 * are copied into the vault's attachment folder and referenced from there; a remote picture that was not loaded
 * stays a plain link, so opening the note never contacts the page's server.
 */
export async function htmlFileToMarkdown(
  html: string,
  filePath: string,
  api: HtmlNoteApi,
  remote: Map<string, HtmlRemoteResult> | null,
): Promise<string> {
  const { htmlDocumentToMarkdown } = await import('./htmlToMarkdown')
  const images: Array<{ source: string; alt: string }> = []
  let markdown = htmlDocumentToMarkdown(html, {
    image: (source, alt) => {
      if (!source.trim()) return null
      images.push({ source, alt })
      return IMAGE_TOKEN(images.length - 1)
    },
  })
  const stored = new Map<string, string>()
  const replacements = await Promise.all(images.map(async ({ source, alt }) => {
    const trimmed = source.trim()
    let request: { path: string } | { dataUrl: string } | null = null
    if (/^data:image\/(?:png|jpeg|gif|webp);base64,/iu.test(trimmed)) request = { dataUrl: trimmed }
    else if (isRemoteUrl(trimmed)) {
      const url = absoluteRemote(trimmed)
      const loaded = url ? remote?.get(url)?.dataUrl : undefined
      if (loaded && /^data:image\/(?:png|jpeg|gif|webp);/iu.test(loaded)) request = { dataUrl: loaded }
      else return url ? `[${escapeAlt(alt) || 'Bild'}](${url.replace(/\)/gu, '%29').replace(/ /gu, '%20')})` : escapeAlt(alt)
    } else {
      const target = htmlLocalTarget(trimmed, filePath)
      if (target && /\.(?:png|jpe?g|gif|webp)$/iu.test(target)) request = { path: target }
    }
    if (!request) return escapeAlt(alt)
    const key = 'path' in request ? `p:${request.path}` : `d:${request.dataUrl.length}:${request.dataUrl.slice(-64)}`
    try {
      let relativePath = stored.get(key)
      if (!relativePath) {
        relativePath = (await api.storeImage(request)).relativePath
        stored.set(key, relativePath)
      }
      return `![${escapeAlt(alt)}](/${relativePath})`
    } catch {
      return escapeAlt(alt)
    }
  }))
  markdown = markdown.replace(/@@FANOTESHTMLIMG(\d+)@@/gu, (_, index: string) => replacements[Number(index)] ?? '')
  return pullPicturesOntoOwnLines(markdown)
}

const PICTURE_UNIT = /\[!\[[^\]]*\]\([^)]+\)\]\([^)]*\)|!\[[^\]]*\]\([^)]+\)/gu

// A picture is only safe to move onto its own line when it is not inside link text or emphasis.
function pictureIsSafeToSplit(before: string): boolean {
  const text = before.replace(/\\./gu, '')
  let depth = 0
  for (const char of text) {
    if (char === '[') depth += 1
    else if (char === ']') depth = Math.max(0, depth - 1)
  }
  if (depth > 0) return false
  const pairs = (marker: string) => text.split(marker).length - 1
  if (pairs('**') % 2 || pairs('__') % 2 || pairs('~~') % 2) return false
  const singles = text.replace(/\*\*/gu, '').split('*').length - 1
  return singles % 2 === 0
}

// FaNotes shows a picture when it stands on its own line: a picture inside a paragraph gets one.
// A linked picture [![..](..)](..) moves as one unit; pictures inside a link or emphasis stay where they are.
export function pullPicturesOntoOwnLines(markdown: string): string {
  return markdown.split('\n').flatMap((line) => {
    if (!/!\[[^\]]*\]\([^)]+\)/u.test(line) || /^\s*(?:[-+*>|]|\d+[.)])/u.test(line)) return [line]
    const parts: string[] = []
    let text = ''
    let last = 0
    for (const match of line.matchAll(PICTURE_UNIT)) {
      const start = match.index ?? 0
      const nextChar = line[start + match[0].length] ?? ''
      const prefix = line.slice(0, start)
      const before = prefix.replace(PICTURE_UNIT, '')
      const glued = /[*_~]/u.test(nextChar) && /[*_~]$/u.test(prefix)
      text += line.slice(last, start)
      last = start + match[0].length
      if (!glued && pictureIsSafeToSplit(before)) {
        parts.push(text, match[0])
        text = ''
      } else text += match[0]
    }
    text += line.slice(last)
    parts.push(text)
    const pieces = parts.map((part) => part.trim()).filter(Boolean)
    return pieces.length <= 1 ? [line] : pieces.flatMap((part, index) => (index ? ['', part] : [part]))
  }).join('\n').replace(/\n{3,}/gu, '\n\n').trim()
}

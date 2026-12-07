// Note text for the website viewer: the app's own Markdown pipeline (GFM, math with KaTeX, sanitized raw HTML,
// src/lib/noteExport/htmlBody.ts), then a second, structural clean-up of the result before it reaches the page.
import { collectImageSources, parseNoteMarkdown } from '../lib/noteExport/ast'
import { renderMarkdownBody } from '../lib/noteExport/htmlBody'
import { prepareNoteMarkdown } from '../lib/noteExport/prepare'

const SAFE_IMAGE_DATA = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/u
const FORBIDDEN_TAGS = new Set([
  'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'link', 'meta', 'base', 'form',
  'button', 'select', 'textarea', 'foreignobject', 'animate', 'animatetransform', 'animatemotion', 'set', 'use', 'image',
  'audio', 'video', 'source', 'track', 'canvas', 'dialog', 'template', 'noscript', 'portal', 'slot',
])
const URL_ATTRIBUTES = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'poster', 'srcset', 'data', 'background', 'ping'])
const STYLE_CARRIER = 'data-vw-style'
const WORKSHEET_MARKER = /^\s*<!--\s*fanotes-worksheet:([a-zA-Z0-9_-]{1,96})\s*-->\s*$/u

export type MarkdownImageSource = { source: string; url: string | null; remote: boolean }

export const sheetImageSource = (id: string, page: number) => `fanotes-sheet/${id}/${page}`

/** Worksheet marker lines that need a picture in the text flow, by id, in the order they appear. */
export const worksheetMarkerIds = (markdown: string): string[] => {
  const ids: string[] = []
  let fence: string | null = null
  for (const line of markdown.split('\n')) {
    const fenceMarker = /^\s*(```+|~~~+)/u.exec(line)?.[1]
    if (fenceMarker) {
      if (!fence) fence = fenceMarker[0]
      else if (fenceMarker[0] === fence) fence = null
      continue
    }
    if (fence) continue
    const id = WORKSHEET_MARKER.exec(line)?.[1]
    if (id && !ids.includes(id)) ids.push(id)
  }
  return ids
}

/** Replaces worksheet marker lines by picture lines (`pagesOf` gives the picture sources of one worksheet, or none). */
export const placeWorksheetMarkers = (markdown: string, pagesOf: (id: string) => string[]): string => {
  let fence: string | null = null
  return markdown.split('\n').map((line) => {
    const fenceMarker = /^\s*(```+|~~~+)/u.exec(line)?.[1]
    if (fenceMarker) {
      if (!fence) fence = fenceMarker[0]
      else if (fenceMarker[0] === fence) fence = null
      return line
    }
    if (fence) return line
    const id = WORKSHEET_MARKER.exec(line)?.[1]
    if (!id) return line
    const sources = pagesOf(id)
    return sources.length ? `\n${sources.map((source) => `![fanotes-sheet](${source})`).join('\n\n')}\n` : ''
  }).join('\n')
}

export const prepareText = (markdown: string) => prepareNoteMarkdown(markdown)

export const imageSourcesOf = (prepared: string): string[] => {
  try {
    return collectImageSources(parseNoteMarkdown(prepared))
  } catch {
    return []
  }
}

export const isSafeImageData = (source: string) => SAFE_IMAGE_DATA.test(source) && source.length < 24_000_000

/** Sanitized HTML of the prepared Markdown. `images` maps each picture source to a URL the page may load. */
export const renderText = (prepared: string, images: Map<string, string>, language: 'de' | 'en'): string => (
  renderMarkdownBody(prepared, images, language)
)

const safeUrl = (value: string, allowRemote: boolean): boolean => {
  const url = value.trim()
  if (/^blob:/iu.test(url)) return true
  if (/^data:/iu.test(url)) return SAFE_IMAGE_DATA.test(url)
  if (/^#[\w:.-]*$/u.test(url)) return true
  if (/^mailto:/iu.test(url)) return true
  if (/^https?:\/\//iu.test(url)) return allowRemote
  return false
}

/**
 * Second line of defence on the HTML the Markdown pipeline made: parse it inert (DOMParser runs no scripts), drop
 * every tag and attribute that can run code or load something, and return the nodes. Nothing here trusts the first pass.
 */
export const cleanHtml = (html: string, options: { allowRemoteImages: boolean }): DocumentFragment => {
  // DOMParser documents inherit the page's policy, so a style attribute in the markup is reported even though the
  // document is inert. The attribute is renamed in the string (attribute values are quoted and never hold a quote) and
  // applied through the CSSOM below.
  const carried = html.replace(/(<[a-zA-Z][^<>]*?\s)style=("[^"]*")/giu, `$1${STYLE_CARRIER}=$2`)
  const parsed = new DOMParser().parseFromString(`<!doctype html><body>${carried}`, 'text/html')
  const fragment = document.createDocumentFragment()
  const walk = (element: Element) => {
    for (const child of [...element.children]) {
      const tag = child.localName.toLowerCase()
      if (FORBIDDEN_TAGS.has(tag)) {
        child.remove()
        continue
      }
      if (tag === 'input') {
        // Task list boxes are the only form control a note may show, and only as a read-only check mark.
        if ((child.getAttribute('type') ?? '').toLowerCase() !== 'checkbox') {
          child.remove()
          continue
        }
        const checked = child.hasAttribute('checked')
        for (const attribute of [...child.attributes]) child.removeAttribute(attribute.name)
        child.setAttribute('type', 'checkbox')
        child.setAttribute('disabled', '')
        if (checked) child.setAttribute('checked', '')
        continue
      }
      for (const attribute of [...child.attributes]) {
        const name = attribute.name.toLowerCase()
        const value = attribute.value
        if (name.startsWith('on') || name === 'srcdoc' || name === 'formaction' || name === 'style') {
          child.removeAttribute(attribute.name)
        } else if (URL_ATTRIBUTES.has(name)) {
          const ok = name === 'href'
            ? (safeUrl(value, true) || /^https?:/iu.test(value.trim()))
            : name === 'src' && tag === 'img'
              ? safeUrl(value, options.allowRemoteImages)
              : false
          if (!ok) child.removeAttribute(attribute.name)
        } else if (name === STYLE_CARRIER) {
          child.removeAttribute(attribute.name)
          // The page's policy has style-src 'self': a style attribute that arrives as markup is blocked (and reported),
          // one set through the CSSOM is not. The declarations are parsed by the browser; anything that can load or run
          // is dropped first.
          if (!/url\s*\(|expression|@import|javascript:|behavior|-moz-binding|image-set|\\/iu.test(value)) {
            ;(child as HTMLElement).style.cssText = value
          }
        }
      }
      if (tag === 'a') {
        child.setAttribute('rel', 'noopener noreferrer nofollow')
        child.setAttribute('target', '_blank')
        const href = child.getAttribute('href') ?? ''
        if (/^#/u.test(href)) child.removeAttribute('target')
      }
      if (tag === 'img') {
        child.setAttribute('loading', 'lazy')
        child.setAttribute('decoding', 'async')
        child.setAttribute('referrerpolicy', 'no-referrer')
        if (!child.getAttribute('src')) {
          child.remove()
          continue
        }
      }
      walk(child)
    }
  }
  walk(parsed.body)
  for (const node of [...parsed.body.childNodes]) fragment.append(document.adoptNode(node))
  return fragment
}

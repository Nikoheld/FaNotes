// A writing project (kind "story") as a reading page: the binder in order, every scene's paragraphs with their marks.
// Layout (pages, fonts, footnote placement) belongs to the writing mode; the viewer shows the text faithfully.
import { Box, type PageItem } from './box'
import { ENTRY_CAPS } from './note'
import type { PageContext } from './pages'

type Json = Record<string, unknown>
const isRecord = (value: unknown): value is Json => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
/** Paragraph keys are fractional keys over 0-9A-Za-z: the editor orders them by code point, never by locale. */
export const compareParagraphs = (a: Json, b: Json): number => {
  const ka = String(a.key ?? '')
  const kb = String(b.key ?? '')
  if (ka !== kb) return ka < kb ? -1 : 1
  return String(a.id ?? '') < String(b.id ?? '') ? -1 : String(a.id ?? '') > String(b.id ?? '') ? 1 : 0
}
const COLOR = /^#[0-9a-fA-F]{6}$/u

type BinderNode = { id: string; kind: string; title: string; exclude: boolean; children: BinderNode[] }

const readBinder = (value: unknown, depth = 0): BinderNode[] => {
  if (!Array.isArray(value) || depth > 8) return []
  return value.flatMap((entry): BinderNode[] => {
    if (!isRecord(entry) || typeof entry.id !== 'string') return []
    return [{
      id: entry.id,
      kind: typeof entry.kind === 'string' ? entry.kind : 'scene',
      title: typeof entry.title === 'string' ? entry.title.slice(0, 300) : '',
      exclude: entry.exclude === true,
      children: readBinder(entry.children, depth + 1),
    }]
  })
}

const appendRuns = (parent: HTMLElement, runs: unknown, footnotes: string[]) => {
  if (!Array.isArray(runs)) return
  for (const run of runs) {
    if (!isRecord(run) || typeof run.text !== 'string') continue
    const marks = isRecord(run.m) ? run.m : {}
    let node: Node = document.createTextNode(run.text)
    const wrap = (tag: keyof HTMLElementTagNameMap) => {
      const outer = document.createElement(tag)
      outer.append(node)
      node = outer
    }
    if (marks.b) wrap('strong')
    if (marks.i) wrap('em')
    if (marks.u) wrap('u')
    if (marks.s) wrap('s')
    if (marks.sup) wrap('sup')
    if (marks.sub) wrap('sub')
    if (typeof marks.color === 'string' && COLOR.test(marks.color) || typeof marks.hl === 'string' && COLOR.test(marks.hl) || marks.sc) {
      const span = document.createElement('span')
      if (typeof marks.color === 'string' && COLOR.test(marks.color)) span.style.color = marks.color
      if (typeof marks.hl === 'string' && COLOR.test(marks.hl)) span.style.backgroundColor = marks.hl
      if (marks.sc) span.style.fontVariant = 'small-caps'
      span.append(node)
      node = span
    }
    if (typeof marks.link === 'string' && /^https?:\/\//iu.test(marks.link)) {
      const anchor = document.createElement('a')
      anchor.href = marks.link
      anchor.rel = 'noopener noreferrer nofollow'
      anchor.target = '_blank'
      anchor.append(node)
      node = anchor
    }
    parent.append(node)
    if (typeof marks.fn === 'string') {
      footnotes.push(marks.fn)
      const reference = document.createElement('sup')
      reference.textContent = String(footnotes.length)
      parent.append(reference)
    }
  }
}

export const buildStory = async (ctx: PageContext): Promise<PageItem[]> => {
  const { note, t } = ctx
  const story = JSON.parse(new TextDecoder().decode(await note.read('story.json', ENTRY_CAPS.famd))) as unknown
  if (!isRecord(story)) throw new Error('story.json')
  const binder = readBinder(story.binder)
  const root = document.createElement('article')
  root.className = 'vw-text vw-story'
  const title = document.createElement('h1')
  title.textContent = typeof story.title === 'string' ? story.title : note.title
  root.append(title)
  if (typeof story.author === 'string' && story.author.trim()) {
    const author = document.createElement('p')
    author.className = 'vw-story-author'
    author.textContent = story.author.slice(0, 200)
    root.append(author)
  }
  const names = new Set(note.entries.map((entry) => entry.name))
  let missing = 0
  const visit = async (nodes: BinderNode[], level: number) => {
    for (const node of nodes) {
      if (node.exclude) continue
      if (node.kind !== 'scene') {
        const heading = document.createElement(level <= 0 ? 'h2' : 'h3')
        heading.textContent = node.title
        root.append(heading)
      } else if (node.title && node.children.length === 0) {
        const heading = document.createElement('h4')
        heading.className = 'vw-scene-title'
        heading.textContent = node.title
        root.append(heading)
      }
      const path = `scenes/${node.id}.json`
      if (node.kind === 'scene' && names.has(path)) {
        try {
          const scene = JSON.parse(new TextDecoder().decode(await note.read(path, ENTRY_CAPS.famd))) as unknown
          const paragraphs = isRecord(scene) && Array.isArray(scene.paragraphs) ? scene.paragraphs.filter(isRecord).filter((p) => p.deleted !== true) : []
          paragraphs.sort(compareParagraphs)
          const footnoteIds: string[] = []
          const footnotes = new Map<string, unknown>()
          if (isRecord(scene) && Array.isArray((scene as Json).footnotes)) for (const f of (scene as Json).footnotes as unknown[]) if (isRecord(f) && typeof f.id === 'string') footnotes.set(f.id, f.runs)
          for (const paragraph of paragraphs) {
            const style = typeof paragraph.style === 'string' ? paragraph.style : 'body'
            const heading = /^(?:heading|chapterTitle)/iu.test(style)
            const element = document.createElement(heading ? 'h3' : /quote/iu.test(style) ? 'blockquote' : 'p')
            if (/sceneBreak/iu.test(style)) element.className = 'vw-scene-break'
            if (typeof paragraph.align === 'string' && ['left', 'center', 'right', 'justify'].includes(paragraph.align)) element.style.textAlign = paragraph.align
            appendRuns(element, paragraph.runs, footnoteIds)
            if (!element.textContent && !/sceneBreak/iu.test(style)) element.append(document.createElement('br'))
            root.append(element)
          }
          if (footnoteIds.length) {
            const list = document.createElement('ol')
            list.className = 'vw-footnotes'
            for (const id of footnoteIds) {
              const item = document.createElement('li')
              appendRuns(item, footnotes.get(id), [])
              list.append(item)
            }
            root.append(list)
          }
        } catch {
          missing += 1
        }
      } else if (node.kind === 'scene') {
        missing += 1
      }
      await visit(node.children, level + 1)
    }
  }
  await visit(binder, 0)
  if (missing) ctx.problem(`Szenen ${missing}`)
  const width = 760
  const box = new Box(width, 600, 'vw-sheet vw-story-page')
  box.layer.append(root)
  const measure = () => { box.resize(width, Math.max(400, box.layer.offsetHeight)) }
  const observer = new ResizeObserver(measure)
  queueMicrotask(() => { observer.observe(box.layer); measure() })
  return [{
    el: box.el,
    label: t('Schreibprojekt'),
    naturalWidth: width,
    naturalHeight: () => box.height,
    setScale: (scale) => box.setScale(scale),
    paint: async () => undefined,
    release: () => undefined,
    dispose: () => observer.disconnect(),
  }]
}

import type { Heading, Root, RootContent } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

type SourceFile = { value?: unknown }

/**
 * remark plugin: `$$ ... $$` written on one line inside a paragraph of its own is parsed as inline math, but it
 * means a display equation (the editor shows it centred on its own line). The paragraph becomes a `math` block.
 */
export function remarkDisplayMathLines() {
  return (tree: Root, file: SourceFile) => {
    const source = typeof file?.value === 'string' ? file.value : String(file?.value ?? '')
    const visit = (parent: { children: RootContent[] }) => {
      parent.children = parent.children.map((node) => {
        if (node.type === 'paragraph' && node.children.length === 1) {
          const only = node.children[0]
          const start = only.position?.start.offset
          if (only.type === 'inlineMath' && start !== undefined && source.startsWith('$$', start)) {
            // The same shape remark-math gives a `$$` block, so rehype-katex renders it in display mode.
            const code = { type: 'element', tagName: 'code', properties: { className: ['language-math', 'math-display'] }, children: [{ type: 'text', value: only.value }] }
            return { type: 'math', value: only.value, position: node.position, data: { hName: 'pre', hChildren: [code] } } as unknown as RootContent
          }
        }
        if ('children' in node && Array.isArray(node.children) && (node.type === 'blockquote' || node.type === 'listItem' || node.type === 'list' || node.type === 'footnoteDefinition')) {
          visit(node as { children: RootContent[] })
        }
        return node
      })
    }
    visit(tree)
  }
}

/** The same Markdown dialect as the note preview: CommonMark, GFM and `$ math $`. */
export function parseNoteMarkdown(markdown: string): Root {
  const processor = unified().use(remarkParse).use(remarkGfm).use(remarkMath).use(remarkDisplayMathLines)
  return processor.runSync(processor.parse(markdown), markdown) as Root
}

/** All image sources in the tree, in order, without duplicates. */
export function collectImageSources(tree: Root): string[] {
  const found = new Set<string>()
  const walk = (node: Root | RootContent) => {
    if (node.type === 'image' && node.url) found.add(node.url)
    if ('children' in node) for (const child of node.children as RootContent[]) walk(child)
  }
  walk(tree)
  return [...found]
}

const plain = (node: RootContent | Root): string => {
  if ('value' in node && typeof node.value === 'string') return node.type === 'html' ? '' : node.value
  if ('children' in node) return (node.children as RootContent[]).map(plain).join('')
  return ''
}

const comparable = (text: string) => text.normalize('NFC').replace(/\s+/gu, ' ').trim().toLocaleLowerCase('de')

/**
 * The note's first block when it is a level-1 heading that says the same as the title. A new note starts with
 * `# <title>`; with "title as heading" on, the export uses that heading instead of printing the title twice.
 */
export function leadingTitleHeading(tree: Root, title: string): Heading | null {
  const first = tree.children.find((node) => node.type !== 'html' && node.type !== 'yaml' && node.type !== 'definition')
  if (!first || first.type !== 'heading' || first.depth !== 1) return null
  const wanted = comparable(title)
  return wanted && comparable(plain(first)) === wanted ? first : null
}

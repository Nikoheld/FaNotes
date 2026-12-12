// The manuscript as the editor and the layout see it: one ordered list of
// blocks built from the binder. A chapter or part contributes its title, each
// scene its paragraphs, and a scene that follows another in the same chapter
// is preceded by a scene break. Excluded nodes are left out.
import type { Align, BinderNode, Paragraph, Run, Scene, StoryLanguage, StoryManifest } from './types'

export type BlockRef =
  | { kind: 'title'; nodeId: string }
  | { kind: 'break'; sceneId: string }
  | { kind: 'para'; sceneId: string; paragraphId: string }

export type FlowBlock = {
  /** Unique in the flow: `t:<node>`, `b:<scene>`, `p:<paragraph>`. */
  key: string
  ref: BlockRef
  style: string
  runs: Run[]
  align?: Align
  lang?: StoryLanguage
  editable: boolean
  breakBefore?: 'page'
  /** The chapter (or part) this block belongs to, for headers and navigation. */
  chapterId: string | null
  chapterTitle: string
  sceneId: string | null
  /** First paragraph after a title or a scene break: no first-line indent, drop cap if the style has one. */
  afterBreak: boolean
  /** Starts a chapter: page break, header hidden on that page. */
  chapterStart: boolean
  conflictOf?: string
  /** The paragraph object (for identity-based layout caching). */
  paragraph?: Paragraph
}

export const titleKey = (nodeId: string) => `t:${nodeId}`
export const breakKey = (sceneId: string) => `b:${sceneId}`
export const paragraphKey = (paragraphId: string) => `p:${paragraphId}`

const titleRuns = new Map<string, Run[]>()
/** Same text → same array, so the layout cache keeps title blocks too. */
const runsFor = (key: string, text: string): Run[] => {
  const cached = titleRuns.get(key)
  if (cached && cached[0]?.text === text) return cached
  const runs = text ? [{ text }] : []
  titleRuns.set(key, runs)
  return runs
}

export const visibleParagraphs = (scene: Scene) => scene.paragraphs.filter((paragraph) => !paragraph.deleted)

type Reuse = (key: string) => FlowBlock | undefined

/**
 * The blocks of a scene's visible paragraphs. `previousBlock`: the block right before them (the scene break, the
 * chapter title or the previous scene's last paragraph); `reuse` finds the old block of a key (see buildFlow).
 */
export const sceneParagraphBlocks = (scene: Scene, chapterId: string | null, chapterTitle: string, previousBlock: FlowBlock | undefined, reuse: Reuse = () => undefined): FlowBlock[] => {
  const blocks: FlowBlock[] = []
  let first = true
  for (const paragraph of visibleParagraphs(scene)) {
    const key = paragraphKey(paragraph.id)
    const afterBreak = first && (!previousBlock || previousBlock.ref.kind !== 'para')
    first = false
    // Every field of a paragraph block comes from the paragraph object and these four.
    const old = reuse(key)
    if (old && old.paragraph === paragraph && old.sceneId === scene.id && old.chapterId === chapterId && old.chapterTitle === chapterTitle && old.afterBreak === afterBreak) {
      blocks.push(old)
      continue
    }
    blocks.push({
      key,
      ref: { kind: 'para', sceneId: scene.id, paragraphId: paragraph.id },
      style: paragraph.style,
      runs: paragraph.runs,
      ...(paragraph.align ? { align: paragraph.align } : {}),
      ...(paragraph.lang ? { lang: paragraph.lang } : {}),
      ...(paragraph.breakBefore ? { breakBefore: paragraph.breakBefore } : {}),
      ...(paragraph.conflictOf ? { conflictOf: paragraph.conflictOf } : {}),
      editable: true,
      chapterId,
      chapterTitle,
      sceneId: scene.id,
      afterBreak,
      chapterStart: false,
      paragraph,
    })
  }
  return blocks
}

/**
 * `previous`: the flow this one replaces (with its key → position index). A block that would come out exactly as
 * before is taken over as the same object, so an edit that adds or removes a paragraph keeps the identity of every
 * other block (the layout reuses blocks by identity, see paginate.ts).
 */
export const buildFlow = (manifest: StoryManifest, scenes: Map<string, Scene>, previous?: { flow: FlowBlock[]; index: Map<string, number> }): FlowBlock[] => {
  const blocks: FlowBlock[] = []
  const sceneBreak = manifest.page.sceneBreak
  const before: Reuse = (key) => {
    if (!previous) return undefined
    const position = previous.index.get(key)
    return position === undefined ? undefined : previous.flow[position]
  }
  // `count`: scenes placed so far in the chapter; folders inside it share the counter of the level that holds them.
  const walk = (nodes: BinderNode[], chapterId: string | null, chapterTitle: string, count = { scenes: 0 }) => {
    for (const node of nodes) {
      if (node.exclude) continue
      if (node.kind === 'part' || node.kind === 'chapter') {
        const key = titleKey(node.id)
        const style = node.kind === 'part' && manifest.styles.part ? 'part' : 'chapter'
        const runs = runsFor(key, node.title)
        const old = before(key)
        blocks.push(old && old.ref.kind === 'title' && old.style === style && old.runs === runs && old.chapterTitle === node.title ? old : {
          key,
          ref: { kind: 'title', nodeId: node.id },
          style,
          runs,
          editable: true,
          chapterId: node.id,
          chapterTitle: node.title,
          sceneId: null,
          afterBreak: false,
          chapterStart: true,
        })
        walk(node.children ?? [], node.id, node.title)
        count.scenes = 0
        continue
      }
      if (node.kind === 'folder') {
        walk(node.children ?? [], chapterId, chapterTitle, count)
        continue
      }
      const scene = scenes.get(node.id)
      if (!scene) continue
      if (count.scenes > 0) {
        const key = breakKey(scene.id)
        const runs = runsFor(key, sceneBreak)
        const old = before(key)
        blocks.push(old && old.runs === runs && old.chapterId === chapterId && old.chapterTitle === chapterTitle ? old : {
          key,
          ref: { kind: 'break', sceneId: scene.id },
          style: 'scenebreak',
          runs,
          editable: false,
          chapterId,
          chapterTitle,
          sceneId: scene.id,
          afterBreak: false,
          chapterStart: false,
        })
      }
      count.scenes += 1
      for (const block of sceneParagraphBlocks(scene, chapterId, chapterTitle, blocks[blocks.length - 1], before)) blocks.push(block)
    }
  }
  walk(manifest.binder, null, '')
  return blocks
}

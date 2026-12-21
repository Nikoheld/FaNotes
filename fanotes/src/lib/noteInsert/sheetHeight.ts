import { FLOW_TOP, flowBlocksHeight, SHEET_PAD } from '../../../electron/note-insert/core.mjs'
import type { NoteInsertSourceBlock } from './api'

const pictureRatio = async (bytes: Uint8Array) => {
  const picture = await createImageBitmap(new Blob([bytes.slice().buffer as ArrayBuffer]))
  try { return picture.height / Math.max(1, picture.width) } finally { picture.close() }
}

/** Height of the PDF pages, web pages and pictures that stand below a note's text, as the sheet shows them. */
export const sourceFlowHeight = async (blocks: readonly NoteInsertSourceBlock[], pane: number, cancelled: () => boolean) => {
  const sizes: number[][] = []
  for (const block of blocks) {
    const bytes = block.bytes instanceof ArrayBuffer ? new Uint8Array(block.bytes) : block.bytes
    if (block.ratio || !bytes) { sizes.push([block.ratio ?? 1.5]); continue }
    if (block.kind === 'pdf') {
      const { readPdfFacts } = await import('./pdf')
      sizes.push((await readPdfFacts(bytes, { legacy: false, marks: [], cancelled })).ratios)
    } else sizes.push([await pictureRatio(bytes).catch(() => 1.5)])
  }
  return flowBlocksHeight(sizes, pane)
}

/** Height the content of a note needs that is not open: its text (laid out on a sheet of its own), then its blocks. */
export const sourceContentHeight = (textBottom: number, flowHeight: number) => (
  textBottom > 0 || flowHeight > 0 ? (textBottom > 0 ? textBottom + FLOW_TOP.afterText : FLOW_TOP.alone) + flowHeight + SHEET_PAD : 0
)

// What the window asks the main process for when a note goes into another one (electron/note-insert/host.cjs).

export type NoteInsertAnswer<T> = { ok: true; value: T } | { ok: false; code: string; detail: Record<string, unknown> | null }

export type NoteInsertSource = {
  sessionId: string
  /** Vault path of the source; null for a file from anywhere else. */
  notePath: string | null
  title: string
  kind: 'note' | 'pdf'
  /** The text without the note's data block; markers are still in it. */
  body: string
  /** Markdown destinations and `[[targets]]` in its text and text boxes, as written. */
  targets: string[]
  noteLinks: string[]
  frame: 1 | 2
  paperStyle: string | null
  placed: boolean
  hasFlow: boolean
  empty: boolean
}

/** Paper px of the open sheet, from its top-left corner (electron/note-insert/core.mjs `planNoteInsert`). */
export type NoteInsertGeometry = {
  pane: number
  /** Width of the text column: the unit of placed pictures, and of the ink page of a sheet that holds one. */
  column: number
  sheetHeight: number
  lineHeight: number
  textBottom: number
  contentBottom: number
  flowBottom?: number
  /** Px of the sheet the stored ink page covers now (the pen layer knows it); unknown without one. */
  shown?: number
  /** The least height a sheet has in this window. */
  room?: number
}

/** The open sheet when an insertion is corrected, taken back or brought again. `drawn` (a correction): the strokes made on it since. */
export type NoteInsertSheetState = { shown: number; height: number; column?: number; drawn?: string[] }

export type NoteInsertSourceBlock = { kind: string; ratio: number | null; bytes: Uint8Array | ArrayBuffer | null }

/** One block of the source's text with its place on the source's sheet. */
export type NoteTextBlock = { text: string; top: number; height: number; width?: number; fontSize?: number }

export type NoteMarkRect = { page: number; x: number; y: number; width: number; height: number; color: string }

export type NoteInsertOptions = {
  /** `note`: into a typed or handwritten note. `pages`: as pages of a PDF note. */
  mode: 'note' | 'pages'
  links?: Array<[string, string]>
  geometry?: NoteInsertGeometry
  textBlocks?: NoteTextBlock[]
  fontSize?: number
  /** Height the source's content needs on its own sheet, of it the blocks below the text, and the end of the text. */
  sourceSheetHeight?: number
  sourceFlowHeight?: number
  sourceTextBottom?: number
  sourceRatios?: number[]
  targetRatios?: number[]
  markRects?: NoteMarkRect[]
  after?: number
  frame?: 1 | 2
}

export type NoteInsertBlankPage = { width: number; height: number; offset: number; scale: number; left: number }

export type NoteInsertInfo = {
  id: string
  kind: 'note' | 'pages'
  anchor: { kind: 'text'; offset: number; y: number } | { kind: 'flow'; id: string; y: number } | null
  top: number | null
  after: number | null
  count: number | null
  worksheetIds: string[]
  /** Px the note's ink page is stored high now; null without one. */
  sheet: number | null
}

export type NoteInsertApi = {
  pick: () => Promise<NoteInsertAnswer<string | null>>
  pathOf: (file: File) => string | null
  open: (request: { notePath: string } | { file: string }) => Promise<NoteInsertAnswer<NoteInsertSource>>
  sourcePdf: (sessionId: string) => Promise<NoteInsertAnswer<Uint8Array | null>>
  blankPages: (sessionId: string, options: { pane: number; column: number; textBlocks: NoteTextBlock[]; fontSize: number; sourceSheetHeight?: number }) => Promise<NoteInsertAnswer<{ blank: NoteInsertBlankPage[]; ratios: number[] }>>
  /** Pictures the text of a note file points to inside that file (`target` as written). */
  sourcePictures: (sessionId: string) => Promise<NoteInsertAnswer<Array<{ target: string; extension: string; bytes: Uint8Array }>>>
  /** PDF pages, web pages and unplaced pictures below the source's text. */
  sourceBlocks: (sessionId: string) => Promise<NoteInsertAnswer<NoteInsertSourceBlock[]>>
  apply: (request: { sessionId: string; notePath: string; text: string; options: NoteInsertOptions; pdf?: { bytes: Uint8Array; expectedSha256: string }; maxBytes?: number }) => Promise<NoteInsertAnswer<{ stepId: string; text: string; info: NoteInsertInfo }>>
  adjust: (stepId: string, dy: number, sheet?: NoteInsertSheetState) => Promise<NoteInsertAnswer<{ stepId: string; text: string; sheet: number | null }>>
  undo: (stepId: string, sheet?: NoteInsertSheetState) => Promise<NoteInsertAnswer<{ stepId: string; text: string; sheet: number | null }>>
  redo: (stepId: string, sheet?: NoteInsertSheetState) => Promise<NoteInsertAnswer<{ stepId: string; text: string; sheet: number | null }>>
  close: (sessionId: string) => Promise<NoteInsertAnswer<boolean>>
  forget: (stepIds: string[]) => Promise<NoteInsertAnswer<boolean>>
  onProgress: (callback: (progress: { sessionId: string; value: number }) => void) => () => void
}

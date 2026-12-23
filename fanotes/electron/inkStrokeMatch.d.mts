export type MatchPoint = { x: number; y: number }
export type MatchStroke = { points: MatchPoint[] } & Record<string, unknown>
/** A page in px: its size, where its paper begins on it (left and top), for a PDF note the page column. */
export type PageFrame = { w: number; h: number; ox: number; oy: number; pdf?: number[] }

export declare const LIVE_SHEET: 'liveSheet'
export declare const SAME_PX: number
export declare const NEAR_PX: number
export declare const stable: (value: unknown) => string
export declare const finite: (value: unknown) => value is number
export declare const signature: (stroke: MatchStroke, drawn?: boolean) => string
export declare const frameOf: (ink: unknown) => PageFrame | null
export declare const sameFrame: (left: PageFrame, right: PageFrame) => boolean
export declare const reachOf: (left: PageFrame, right: PageFrame, tolerance: number) => { x: number; y: number }
export declare const drawnApart: (left: { points: ReadonlyArray<{ t?: number }> }, right: { points: ReadonlyArray<{ t?: number }> }) => boolean
export declare const samePlace: (left: MatchStroke, leftFrame: PageFrame, right: MatchStroke, rightFrame: PageFrame, tolerance: number) => boolean
export declare const sameWriting: (left: MatchStroke, right: MatchStroke) => boolean
export declare const idOf: (stroke: MatchStroke) => string | null
export declare const pairStrokes: (left: readonly MatchStroke[], leftFrame: PageFrame, leftSignatures: readonly string[], right: readonly MatchStroke[], rightFrame: PageFrame, rightSignatures: readonly string[]) => { pairs: number[]; moved: number; same: number }
export declare const pdfFrame: (frame: PageFrame | null, layout: unknown) => PageFrame | null
export declare const framesFit: (left: PageFrame | null | undefined, right: PageFrame | null | undefined) => boolean
export declare const placeStroke: <S extends { points: MatchPoint[] }>(stroke: S, from: PageFrame, to: PageFrame) => S
export declare const offPage: (stroke: { points: MatchPoint[] }) => boolean
export declare const coveringFrame: (here: PageFrame, there: PageFrame) => PageFrame
export declare const sheetTag: (stroke: { points: MatchPoint[] }, frame: PageFrame | null) => number[] | undefined
export declare const readSheetTag: (stroke: unknown) => PageFrame | null
export declare const pairDrawings: (left: readonly MatchStroke[], right: readonly MatchStroke[], frame: PageFrame, hints?: ReadonlyArray<{ w: number; h: number }>) => number[]
export declare const grownPairs: (matches: ReadonlyArray<readonly [MatchStroke, MatchStroke]>, frame: PageFrame) => Set<number>
export declare const pageAround: (frame: PageFrame, strokes: ReadonlyArray<{ points: MatchPoint[] }>) => PageFrame
export declare const pageFrameOf: (ink: unknown) => PageFrame | null

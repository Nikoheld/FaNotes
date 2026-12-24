/** Where inserted text goes: after the last written line, before the hidden marker lines that end most notes. */
export declare const insertionOffset: (body: string) => number
/** Worksheet ids in a note's text, in order. */
export declare const worksheetIdsIn: (text: string) => string[]
/** Px below the content of a sheet with blocks. */
export declare const SHEET_PAD: number
/** Where the blocks begin: below the text's last line, or on a sheet without text. */
export declare const FLOW_TOP: { afterText: number; alone: number }
/** Px the blocks below the text take, with the space after each; one list of page ratios per block. */
export declare const flowBlocksHeight: (blocks: readonly number[][], pane: number) => number
/** The least part of its stored height an ink page is shown in on a sheet with a picture or a page (`column` px of text). */
export declare const leastPart: (column: number) => number
export declare const strokeRhythm: (stroke: { points: ReadonlyArray<{ pressure?: number; t?: number }> }) => string

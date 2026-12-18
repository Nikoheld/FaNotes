/** Where inserted text goes: after the last written line, before the hidden marker lines that end most notes. */
export declare const insertionOffset: (body: string) => number
/** Worksheet ids in a note's text, in order. */
export declare const worksheetIdsIn: (text: string) => string[]

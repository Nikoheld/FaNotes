export type OwnerNote = { file: string; text: string }
export type FamdFacts = { file?: string; text: string; inkId: string | null; pdfLayout: boolean; pdfFrame: boolean; marks: boolean; damaged?: boolean; newer?: boolean }
export type OwnerEntry = { notes: OwnerNote[]; famd: FamdFacts | null; pdf: string | null; pending?: string[]; unreadable?: string[] }
export type FamdOutcome = 'note' | 'pdf' | 'pdf-not-here' | 'unclear' | 'contradiction' | 'pending-claimed' | 'newer' | 'damaged' | 'unreadable' | 'no-pdf' | 'no-note'
export type PdfSays = 'maybe-hidden' | 'name-taken'
export type NoteSays = 'pdf-has-name' | 'pdf-not-here'
export type OwnerAnswer = { owner: 'note' | 'pdf' | 'unclear'; note?: string; noteSide?: 'note'; step: number; outcome: FamdOutcome; pdfSays: PdfSays | null; noteSays: NoteSays | null }
export type FileRule = 'with-famd' | 'alone' | 'copy-then-with-famd' | 'copy-then-alone' | 'waits' | 'refused'
export type OwnerRow = { show: 'famd' | 'record' | 'none'; writeText?: 'md+famd' | 'md'; write: 'famd' | 'copy-then-famd' | 'blocked' | 'refused' } & Record<'rename' | 'move' | 'delete' | 'trash' | 'duplicate' | 'convert' | 'import' | 'share', FileRule>
export declare const extensionOfName: (path: string) => string
export declare const isNoteName: (name: string) => boolean
export declare const nameKey: (path: string) => string
export declare const typedText: (text: string) => string
export declare const famdFacts: (text: string, payload: unknown, damaged?: boolean) => FamdFacts
export declare const readFamdFacts: (source: string, parser: { parseFamd: (source: string, options?: { unpack?: boolean }) => { payload: unknown }; stripFamdPayload: (source: string) => string }) => FamdFacts
export declare const famdHolds: (there: string, mine: string, parser: { parseFamd: (source: string, options?: { unpack?: boolean }) => { payload: unknown }; stripFamdPayload: (source: string) => string }) => boolean
export declare const newerFamd: (source: string) => boolean
export declare const unknownFamdHeader: (source: string) => boolean
export declare const famdClosed: (famd: FamdFacts | null | undefined) => boolean
export declare const saysPdf: (famd: FamdFacts | null | undefined) => boolean
export declare const famdContradicts: (entry: OwnerEntry) => boolean
export declare const ownerAsked: (entry: OwnerEntry) => boolean
export declare const famdOwner: (entry: OwnerEntry) => OwnerAnswer
export declare const FAMD_OUTCOMES: Readonly<Record<FamdOutcome, { note: OwnerRow | null; pdf: OwnerRow | null }>>
export declare const rowOf: (answer: OwnerAnswer, entry: OwnerEntry, file: string) => OwnerRow | null
export declare const folderKey: (dir: string) => string
export declare const ownPdfName: (pdfName: string, takenKeys: ReadonlySet<string>) => string | null
export declare const conflictFamdName: (stem: string, hash: string, whole?: boolean) => string

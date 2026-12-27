type StoredInk = { strokes?: unknown; inkHistory?: unknown; sourceWidth?: unknown; sourceHeight?: unknown; sourceOriginX?: unknown; sourceOriginY?: unknown }
export declare const inkStrokeMark: (stroke: unknown) => string
export declare const inkPageMark: (ink: StoredInk | null | undefined, strokeMark?: (stroke: unknown, index: number) => string) => string
/** Whether the undo steps of a stored page belong to the strokes it has now. */
export declare const inkHistoryFits: (ink: StoredInk | null | undefined, strokeMark?: (stroke: unknown, index: number) => string) => boolean
/** The undo steps a stored page may use; null for none. */
export declare const fittingInkHistory: <T extends StoredInk>(ink: T | null | undefined, strokeMark?: (stroke: unknown, index: number) => string) => T['inkHistory'] | null
export declare const withInkHistoryMark: <T extends StoredInk>(ink: T, strokeMark?: (stroke: unknown, index: number) => string) => T
export declare const withFittingInkHistory: <T extends StoredInk>(ink: T) => T

export type SidePagesState = 'none' | 'ok' | 'newer' | 'damaged'
export declare const judgeSidePages: (text: string | null | undefined, parse: (text: string) => { payload: unknown }) => SidePagesState
export declare const unreadableSidePagesError: (state: 'newer' | 'damaged') => Error
export declare const isUnreadableSidePages: (error: unknown) => boolean
type SideEntry = { page: number; width: number; height: number; ink: { strokes: unknown[]; sourceWidth: number } }
export declare const uniteSidePages: <Entry extends SideEntry>(known: readonly Entry[] | null | undefined, stored: readonly Entry[] | null | undefined, ours: readonly Entry[]) => { entries: Entry[]; changed: boolean; arrived: boolean }

type SideEntry = { page: number; width: number; height: number; ink: { strokes: unknown[]; sourceWidth: number } }
export declare const uniteSidePages: <Entry extends SideEntry>(known: readonly Entry[] | null | undefined, stored: readonly Entry[] | null | undefined, ours: readonly Entry[]) => { entries: Entry[]; changed: boolean; arrived: boolean }

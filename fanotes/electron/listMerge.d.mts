export function mergeListById<T extends { id: string }>(base: readonly T[] | null | undefined, mine: readonly T[], stored: readonly T[] | null | undefined, options?: { moves?: readonly string[] }): T[]
export const LINK_PLACE_FIELDS: readonly string[]

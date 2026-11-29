export type TreeSync<T> = {
  begin(): number
  accept(ticket: number, tree: T): boolean
  patch(tree: T, touch?: unknown): void
  request(load: () => Promise<T>): Promise<{ tree: T; applied: boolean }>
}

export function createTreeSync<T>(apply: (tree: T) => void, reapply?: (tree: T, touch: any) => T): TreeSync<T>

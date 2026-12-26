/**
 * The strokes a lasso holds. It keeps the strokes themselves and answers with their places in the list as it is now: another
 * person or device erases strokes in front of them, a new version of the page arrives, and a number kept from before then
 * named another stroke (the next resize or deletion took that one). A stroke that is gone leaves the selection.
 */
export type HeldInk<T extends object> = {
  current: number[]
  /** The strokes at these places are new objects of the same strokes (a move, another colour, a stroke another person moved). */
  follow: (from: readonly T[], to: readonly T[]) => void
}

export const holdInk = <T extends object>(list: () => readonly T[]): HeldInk<T> => {
  let strokes: T[] = []
  let indexes: number[] = []
  /** The list `indexes` count in. Strokes are only ever added to the end of one list; every other change makes a new one. */
  let counted: readonly T[] | null = null
  const read = () => {
    const now = list()
    if (now === counted || !strokes.length) return indexes
    const places = new Map(now.map((stroke, index) => [stroke, index]))
    strokes = strokes.filter((stroke) => places.has(stroke))
    indexes = strokes.map((stroke) => places.get(stroke) as number)
    counted = now
    return indexes
  }
  return {
    get current() { return read() },
    set current(next: number[]) {
      counted = list()
      indexes = next.filter((index) => counted?.[index])
      strokes = indexes.map((index) => (counted as readonly T[])[index])
    },
    follow(from, to) {
      if (!strokes.length || from.length !== to.length) return
      const renewed = new Map(from.map((stroke, index) => [stroke, to[index]]))
      strokes = strokes.map((stroke) => renewed.get(stroke) ?? stroke)
      counted = null
    },
  }
}

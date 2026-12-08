/**
 * `Math.min(...items.map(fn))` without the argument spread and the temporary array: spreading the points of
 * a long ink group (125k+) overflows the call stack. Same result, including NaN and the empty case
 * (`Infinity` for min, `-Infinity` for max).
 */
export const minBy = <T,>(items: readonly T[], value: (item: T, index: number) => number) => {
  let result = Infinity
  for (let index = 0; index < items.length; index += 1) result = Math.min(result, value(items[index], index))
  return result
}

export const maxBy = <T,>(items: readonly T[], value: (item: T, index: number) => number) => {
  let result = -Infinity
  for (let index = 0; index < items.length; index += 1) result = Math.max(result, value(items[index], index))
  return result
}

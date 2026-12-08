/**
 * Runs async tasks one after another, in call order. A failed task rejects its own caller only and never
 * blocks the tasks queued behind it.
 */
export const createSerialQueue = () => {
  let tail: Promise<unknown> = Promise.resolve()
  return {
    run<T>(task: () => Promise<T>): Promise<T> {
      const result = tail.then(task)
      tail = result.catch(() => undefined)
      return result
    },
  }
}

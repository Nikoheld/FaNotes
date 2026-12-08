'use strict'

/**
 * Runs operations one after another per key (a failed operation does not stop the ones behind it) and forgets a key
 * once its last operation has finished. Replaces four hand-written copies of the same promise-chain bookkeeping.
 */
function createKeyedQueue() {
  const tails = new Map()
  return {
    /** Starts `operation` after everything queued earlier under `key`; resolves or rejects with its own result. */
    run(key, operation) {
      const previous = tails.get(key) ?? Promise.resolve()
      const next = previous.catch(() => {}).then(operation)
      tails.set(key, next)
      next.finally(() => { if (tails.get(key) === next) tails.delete(key) }).catch(() => {})
      return next
    },
    /** The unfinished tail of every key, for an orderly shutdown. */
    pending: () => [...tails.values()],
    get size() { return tails.size },
  }
}

module.exports = { createKeyedQueue }

'use strict'

// Orders the main process's writes to vault files (moved out of main.cjs unchanged).
//
// - `queueFileWrite(target, op)`: writes to one absolute path run one after another.
// - `beginFileMutationBarrier(target, { recursive })`: a rename/move/trash takes a barrier first. Writes queued
//   before it finish first; writes queued while it is held wait for it, and fail instead of resurrecting a path the
//   mutation moved away (ABA) when the barrier was told to invalidate them.
// - `queueLogicalFileWrite(...)`: serialises on a vault-relative key (.fanote archives, whose physical file is
//   a pack, not the logical note).

const path = require('node:path')
const { createKeyedQueue } = require('./keyed-queue.cjs')

function isInsideRoot(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

/**
 * The one order for everybody who holds several notes at once (a text save, the conversion, the importer, an insertion): the
 * notes themselves (`.md`, `.pdf`, `.fanote`) first, the `.famd` beside them after, by name within each. A text save needs that
 * order: it writes the text at once and only then waits for the handwriting. Whoever holds a `.famd` never asks for a note.
 */
const isCompanion = (relativePath) => /\.famd$/iu.test(relativePath)
const lockOrder = (left, right) => Number(isCompanion(left)) - Number(isCompanion(right)) || (left < right ? -1 : Number(left > right))

function createFileWriteCoordinator() {
  const fileWriteQueues = new Map()
  const logicalFileWriteQueues = createKeyedQueue()
  const fileMutationBarriers = new Map()
  let nextFileMutationBarrierId = 1

  const barrierBlocksWrite = (barrier, target) => (
    barrier.target === target || (barrier.recursive && isInsideRoot(barrier.target, target))
  )

  const mutationScopesOverlap = (left, right) => (
    left.target === right.target ||
    (left.recursive && isInsideRoot(left.target, right.target)) ||
    (right.recursive && isInsideRoot(right.target, left.target))
  )

  function beginFileMutationBarrier(target, { recursive = false } = {}) {
    const id = nextFileMutationBarrierId
    nextFileMutationBarrierId += 1

    let resolveCompletion
    const completion = new Promise((resolve) => {
      resolveCompletion = resolve
    })
    const barrier = { id, target, recursive, completion, invalidatesQueuedWrites: false }

    // Capture only writes which were queued before this barrier. Writes queued
    // afterwards wait for `completion`; including those in this snapshot would
    // deadlock the mutation that is supposed to release them.
    const precedingWrites = [...fileWriteQueues.entries()]
      .filter(([queuedTarget]) => barrierBlocksWrite(barrier, queuedTarget))
      .map(([, queuedWrite]) => queuedWrite)
    const precedingMutations = [...fileMutationBarriers.values()]
      .filter((activeBarrier) => mutationScopesOverlap(barrier, activeBarrier))
      .map((activeBarrier) => activeBarrier.completion)

    fileMutationBarriers.set(id, barrier)
    let released = false

    return {
      async waitForPrecedingOperations() {
        await Promise.allSettled([...precedingMutations, ...precedingWrites])
      },
      invalidateQueuedWrites() {
        barrier.invalidatesQueuedWrites = true
      },
      release() {
        if (released) return
        released = true
        fileMutationBarriers.delete(id)
        resolveCompletion()
      },
    }
  }

  function queueFileWrite(target, operation) {
    const previous = fileWriteQueues.get(target) ?? Promise.resolve()
    const blockingMutations = [...fileMutationBarriers.values()]
      .filter((barrier) => barrierBlocksWrite(barrier, target))
    const next = Promise.all([
      previous.catch(() => {}),
      ...blockingMutations.map((barrier) => barrier.completion),
    ]).then(() => {
      // This write resolved its path before a rename/trash barrier completed.
      // Never let it target a newly-created entry which happens to reuse the old
      // pathname after the mutation (the classic ABA/resurrection race).
      if (blockingMutations.some((barrier) => barrier.invalidatesQueuedWrites)) {
        throw new Error('Die Datei wurde während des Speicherns verschoben oder gelöscht.')
      }
      return operation()
    })
    fileWriteQueues.set(target, next)
    next.finally(() => {
      if (fileWriteQueues.get(target) === next) fileWriteQueues.delete(target)
    }).catch(() => {})
    return next
  }

  function queueLogicalFileWrite(vaultPath, vaultGeneration, relativePath, operation) {
    return logicalFileWriteQueues.run(`${vaultGeneration}\0${vaultPath}\0${relativePath}`, operation)
  }

  /**
   * `operation` under the keys of all `relativePaths`. Always taken in the same order (`lockOrder`), whatever order the caller
   * names them in: two that need the same two notes never wait for each other.
   */
  function queueLogicalFileWrites(vaultPath, vaultGeneration, relativePaths, operation) {
    return [...new Set(relativePaths)].sort(lockOrder)
      .reduceRight((inner, relativePath) => () => queueLogicalFileWrite(vaultPath, vaultGeneration, relativePath, inner), operation)()
  }

  /** Every write accepted so far that has not finished (for an orderly shutdown or reset). */
  const pendingWrites = () => [...fileWriteQueues.values(), ...logicalFileWriteQueues.pending()]

  return { beginFileMutationBarrier, pendingWrites, queueFileWrite, queueLogicalFileWrite, queueLogicalFileWrites }
}

module.exports = { createFileWriteCoordinator }

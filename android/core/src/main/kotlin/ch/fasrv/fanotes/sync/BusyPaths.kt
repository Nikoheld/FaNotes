package ch.fasrv.fanotes.sync

import java.util.concurrent.ConcurrentHashMap

/**
 * Paths the sync must leave alone right now, kept per owner (an open editor, the planner hold, …). Owners never
 * replace each other's paths: a path is busy while any owner holds it. Before, one shared set was assigned whole, so
 * the planner hold could wipe an open editor's protection and a remote version landed under unsaved edits.
 */
class BusyPaths {
    private val owners = ConcurrentHashMap<String, Set<String>>()

    /** Replaces what [owner] holds (an empty set releases it). */
    fun set(owner: String, paths: Set<String>) {
        if (paths.isEmpty()) owners.remove(owner) else owners[owner] = paths.toSet()
    }

    fun add(owner: String, paths: Collection<String>) {
        owners.compute(owner) { _, held -> (held.orEmpty() + paths).ifEmpty { null } }
    }

    fun remove(owner: String, paths: Collection<String>) {
        owners.compute(owner) { _, held -> (held.orEmpty() - paths.toSet()).ifEmpty { null } }
    }

    fun clear(owner: String) {
        owners.remove(owner)
    }

    operator fun contains(path: String): Boolean = owners.values.any { path in it }

    /** Whether an owner other than [owner] holds [path]. */
    fun heldByOtherThan(owner: String, path: String): Boolean = owners.any { (holder, paths) -> holder != owner && path in paths }

    /** Everything any owner holds. */
    fun all(): Set<String> = owners.values.flatMapTo(mutableSetOf()) { it }

    fun held(owner: String): Set<String> = owners[owner].orEmpty()
}

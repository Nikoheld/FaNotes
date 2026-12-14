package ch.fasrv.fanotes.companion

/**
 * The sign-in state of all schools shown together: connected when any is, asking when any asks, and then naming the
 * school. [active] gives what belongs to one connection only (its settings stamp, its push fields); the address is the
 * Alte Kanti's when one of them is, because other classes and free rooms hang on it.
 */
internal fun combinedLink(active: SchulnetzLinkState, links: List<Pair<String, SchulnetzLinkState>>): SchulnetzLinkState {
    val asking = links.firstOrNull { it.second.needsReauth }
    val failed = asking ?: links.firstOrNull { it.second.lastError.isNotBlank() }
    return active.copy(
        linked = links.any { it.second.linked },
        needsReauth = asking != null,
        reachable = links.any { it.second.reachable },
        baseUrl = links.firstOrNull { it.second.linked && ch.fasrv.fanotes.schulnetz.isAksaBase(it.second.baseUrl) }?.second?.baseUrl ?: active.baseUrl,
        lastError = failed?.let { (label, link) -> if (link.lastError.isBlank()) "" else "$label: ${link.lastError}" }.orEmpty(),
        displayName = links.joinToString(" · ") { it.first },
    )
}

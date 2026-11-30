package ch.fasrv.fanotes.sync

/**
 * Short text of the status-bar sync chip. Unlike the account card it tells how many local changes still wait
 * for upload, so an offline tablet shows that nothing is lost, and an error never shows a long raw message.
 * [t] translates a fixed German phrase (the count stays outside the translated text).
 */
fun syncChipText(state: SyncPublicState, t: (String) -> String): String {
    val waiting = if (state.pendingLocal > 0) " · ${t("Wartet")} ${state.pendingLocal}" else ""
    if (state.status == SyncStatus.SYNCING && state.stopping) return t("Sync angehalten …")
    if (state.status == SyncStatus.SYNCING) {
        val progress = state.progress
        if (progress != null && progress.total > 0) {
            val verb = when (progress.phase) {
                "pull" -> t("Laden")
                "push" -> t("Senden")
                else -> t("Prüfen")
            }
            return "$verb ${progress.done}/${progress.total}"
        }
        return t("Synchronisiert…")
    }
    return when (state.status) {
        SyncStatus.IDLE -> t("Synchron") + waiting
        SyncStatus.OFFLINE -> t("Offline") + waiting
        SyncStatus.ERROR -> t("Sync-Fehler") + waiting
        SyncStatus.SIGNED_OUT -> t("Anmelden")
        SyncStatus.PAUSED -> t("Pausiert") + waiting
        else -> t("Sync")
    }
}

/**
 * Tone of the save dot on the note screen once sync is taken into account: the worse of [saveTone] and the sync state.
 * Signed-out or unavailable sync never changes the save tone. Tones: "success", "warning", "danger".
 */
fun noteDotTone(saveTone: String, state: SyncPublicState): String {
    val sync = when (state.status) {
        SyncStatus.UNAVAILABLE, SyncStatus.SIGNED_OUT -> "success"
        SyncStatus.ERROR -> "danger"
        SyncStatus.OFFLINE, SyncStatus.PAUSED, SyncStatus.SYNCING -> "warning"
        SyncStatus.IDLE -> if (state.pendingLocal > 0) "warning" else "success"
    }
    fun rank(tone: String) = when (tone) { "danger" -> 2; "warning" -> 1; else -> 0 }
    return if (rank(sync) > rank(saveTone)) sync else saveTone
}

/** Small count badge for changes waiting for upload ("" when none or when no account is signed in). */
fun noteDotBadge(state: SyncPublicState): String = when {
    state.status == SyncStatus.UNAVAILABLE || state.status == SyncStatus.SIGNED_OUT -> ""
    state.pendingLocal <= 0 -> ""
    state.pendingLocal > 99 -> "99+"
    else -> state.pendingLocal.toString()
}

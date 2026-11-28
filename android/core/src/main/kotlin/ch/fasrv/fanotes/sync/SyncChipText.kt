package ch.fasrv.fanotes.sync

/**
 * Short text of the status-bar sync chip. Unlike the account card it tells how many local changes still wait
 * for upload, so an offline tablet shows that nothing is lost, and an error never shows a long raw message.
 * [t] translates a fixed German phrase (the count stays outside the translated text).
 */
fun syncChipText(state: SyncPublicState, t: (String) -> String): String {
    val waiting = if (state.pendingLocal > 0) " · ${t("Wartet")} ${state.pendingLocal}" else ""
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

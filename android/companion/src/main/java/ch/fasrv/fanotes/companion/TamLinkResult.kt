package ch.fasrv.fanotes.companion

/** Outcome of saving the TAM calendar link: not this school's link, or the sealed storage refused it. */
enum class TamLinkResult { SAVED, INVALID, STORAGE_FAILED }

/** Validates the link for the school at [baseUrl] and stores it with [put] (false when the keystore refused). Empty clears it. */
fun storeTamCalendarLink(url: String, baseUrl: String, put: (String?) -> Boolean): TamLinkResult {
    val clean = url.trim()
    if (clean.isEmpty()) return if (put(null)) TamLinkResult.SAVED else TamLinkResult.STORAGE_FAILED
    if (!ch.fasrv.fanotes.schulnetz.tamReadAllowed("GET", clean, baseUrl) || !clean.contains("/rest/ics/")) return TamLinkResult.INVALID
    return if (put(clean)) TamLinkResult.SAVED else TamLinkResult.STORAGE_FAILED
}

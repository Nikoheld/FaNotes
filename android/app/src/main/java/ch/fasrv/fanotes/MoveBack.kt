package ch.fasrv.fanotes

import ch.fasrv.fanotes.desk.ChromeText
import ch.fasrv.fanotes.desk.chromeFormat
import ch.fasrv.fanotes.desk.remapPath

/** One entry that was moved. [turn]: how many moves and renames the app had made right after it, so later ones are known. */
internal class MovedEntry(val from: String, val to: String, val turn: Int) {
    /** Gone from its place without the app doing it (sync, another app): what lies there later is another entry. */
    var lost = false

    /** Where it is now, under the name and in the folder it has by now. */
    fun now(relocations: List<Pair<String, String>>) = follow(to, relocations)

    /** Its old folder, under the name that has by now; empty: the top level. */
    fun folder(relocations: List<Pair<String, String>>) = parentOf(from).let { if (it.isEmpty()) it else follow(it, relocations) }

    private fun follow(path: String, relocations: List<Pair<String, String>>) =
        relocations.drop(turn).fold(path) { at, (old, next) -> remapPath(at, old, next) ?: at }
}

internal enum class NotBackReason { GONE, FOLDER, FAILED }

/** An entry that is not back: it is still in the folder [at]. */
internal class NotBack(val name: String, val at: String, val why: NotBackReason, val folder: String = "", val reason: String? = null)

internal fun parentOf(path: String) = path.substringBeforeLast('/', "")

/** The name as the file list shows it. */
internal fun shownEntryName(path: String): String {
    val leaf = path.substringAfterLast('/')
    return if (leaf.substringAfterLast('.', "").lowercase() in setOf("md", "pdf", "famd", "fanote")) leaf.substringBeforeLast('.') else leaf
}

/** What the way back says. [renamed]: back, but the old name was taken there by then (old and new name). */
internal fun moveBackNotice(left: List<NotBack>, renamed: List<Pair<String, String>>, back: Int): String {
    val ui = { text: String -> ChromeText.ui(text) }
    val folder = { path: String -> path.substringAfterLast('/').ifEmpty { ui("Oberste Ebene") } }
    val names = { all: List<String> -> all.take(4).joinToString(", ") { "„$it“" } + if (all.size > 4) ", …" else "" }
    if (left.isEmpty() && renamed.isEmpty()) return "Wieder am alten Ort."
    val sentences = mutableListOf<String>()
    if (renamed.size == 1) {
        sentences += chromeFormat("„{1}“ ist zurück und heisst jetzt „{2}“: Den alten Namen hat dort inzwischen etwas anderes.", renamed[0].first, renamed[0].second, translate = ui)
    } else if (renamed.isNotEmpty()) {
        sentences += chromeFormat("Zurück unter neuem Namen, weil der alte vergeben war: {1}.", names(renamed.map { it.second }), translate = ui)
    }
    val one = left.singleOrNull()
    if (one != null) {
        sentences += when (one.why) {
            NotBackReason.GONE -> chromeFormat("Nicht zurück: „{1}“ liegt nicht mehr in „{2}“.", one.name, folder(one.at), translate = ui)
            NotBackReason.FOLDER -> chromeFormat("Nicht zurück: „{1}“ bleibt in „{2}“, den alten Ordner „{3}“ gibt es nicht mehr.", one.name, folder(one.at), folder(one.folder), translate = ui)
            NotBackReason.FAILED -> chromeFormat("Nicht zurück: „{1}“ bleibt in „{2}“.", one.name, folder(one.at), translate = ui)
        }
        one.reason?.let { sentences += ui(it) }
    } else if (left.isNotEmpty()) {
        sentences += chromeFormat("Nicht zurück: {1}.", names(left.map { it.name }), translate = ui)
    }
    if (left.isNotEmpty() && back > 0) sentences += ui("Die anderen sind wieder am alten Ort.")
    return sentences.joinToString(" ")
}

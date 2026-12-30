package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.json.JsonValue
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * What the store does with the two files of one name, against the outcomes table the shared cases carry (the table of
 * FANOTE_FORMAT.md 11.6): every case, both sides, every operation the store has, each on files of its own. Synthetic data.
 */
class FamdOwnerOperationsTest {
    private val data = famdOwnerCases()
    private val cases = data.array("cases")!!.items.map { it as JsonValue.Obj }
    private val operations = listOf("rename", "move", "delete", "trash", "duplicate", "share")
    private val now = "2026-12-28T08:00:00.000Z"

    private fun JsonValue.Obj.notes() = array("notes")!!.items.map { (it as JsonValue.Obj).string("file")!! }
        .sortedBy { listOf("md", "markdown", "fanote").indexOf(it.substringAfterLast('.')) }

    /** Every file outside the history and the trash, with its bytes. */
    private fun snapshot(vault: CaseVault): Map<String, List<Byte>> =
        vault.disk.walkFiles().map { it.path }.filterNot { it.startsWith(".fanotes/") || it.endsWith("/.keep") }
            .associateWith { vault.disk.read(it)!!.toList() }

    private fun endingOf(path: String) = path.substring(path.lastIndexOf('.'))

    /** Null when what happened is what [wanted] says for the file at [path]; else what differs. */
    private fun run(entry: JsonValue.Obj, path: String, operation: String, wanted: String): String? = CaseVault(data, entry).use { case ->
        if (!Files.exists(case.root.resolve(path))) return@use null
        val famd = entry.obj("famd")?.let { caseFamdName(entry) }
        val original = famd?.let { case.disk.read(it)!!.toList() }
        val holds = entry.obj("famd")?.array("holds")?.items.orEmpty()
        val marks = holds.isNotEmpty() || entry.obj("famd")?.string("text")?.contains("<!-- fanotes-pdf-marks-") == true
        val store = NoteStore(case.io, awaited = { case.awaited })
        store.createFolder("", "Ziel")
        val before = snapshot(case)
        var copy: String? = null
        var shared: Set<String> = emptySet()
        val failed = runCatching {
            when (operation) {
                "rename" -> store.rename(path, "Neu")
                "move" -> store.moveEntry(path, "Ziel")
                "delete" -> store.delete(path)
                "trash" -> store.trashEntry(path, "t1", now)
                "duplicate" -> copy = store.duplicateNote(path, now)
                "share" -> shared = looseContentFiles(case.io, path, case.awaited).keys
            }
        }.exceptionOrNull()
        val after = snapshot(case)
        fun wrong(what: String) = "$what (before ${before.keys.sorted()}, after ${after.keys.sorted()}${failed?.let { ", $it" } ?: ""})"
        if (wanted == "refused") return@use if (failed != null && after == before) null else wrong("not refused")
        // Kanti+ and the tablet copy no PDF note, whoever has the file.
        if (operation == "duplicate" && path.endsWith(".pdf", true)) return@use if (failed != null && after == before) null else wrong("a PDF was duplicated")
        if (failed != null) return@use wrong("failed")
        val copies = after.keys - before.keys
        val conflict = copies.filter { "(Konflikt " in it }
        // A copy is kept only where a PDF of the name could want the file.
        val pdfThere = entry.string("pdf") != null || case.awaited.any { it.endsWith(".pdf", true) }
        val expectCopy = wanted.startsWith("copy-then-") && marks && pdfThere
        if (expectCopy) {
            val hash = java.security.MessageDigest.getInstance("SHA-256").digest(original!!.toByteArray()).joinToString("") { "%02x".format(it) }.take(8)
            val name = "${famd.substringBeforeLast('.')} (Konflikt $hash).famd"
            if (conflict != listOf(name) || after.getValue(name) != original) return@use wrong("no copy of the file as it was")
        } else if (conflict.isNotEmpty()) return@use wrong("a copy nobody asked for")

        val along = wanted.endsWith("with-famd") && famd != null
        when (operation) {
            "share" -> if ((ENTRY_NOTE_FAMD in shared) != along) return@use wrong("shared the wrong files: $shared")
            "duplicate" -> {
                if (famd != null && after[famd] != original) return@use wrong("the original's file changed")
                // Nobody can write a damaged file anew: the copy has both files as they are.
                if (entry.obj("famd")?.bool("damaged") == true && along) {
                    val madeFamd = copy!!.substringBeforeLast('.') + ".famd"
                    if (after[madeFamd] != original || after[copy!!] != before[path]) return@use wrong("the copy is not byte for byte")
                    return@use null
                }
                val made = NoteStore(case.io).readNote(copy!!)
                val strokes = made.document.strokes.size
                val wantedStrokes = if (along && "ink" in holds.map { (it as JsonValue.Str).value }) 1 else 0
                if (strokes != wantedStrokes) return@use wrong("the copy has $strokes strokes, not $wantedStrokes")
                if (!along && made.payload.array("textFields")?.items?.isNotEmpty() == true) return@use wrong("the copy has the boxes")
            }
            else -> {
                if (path in after) return@use wrong("the file itself is still there")
                val newName = when (operation) {
                    "rename" -> "Neu"
                    "move" -> "Ziel/" + famd?.substringBeforeLast('.')
                    else -> null
                }
                if (operation == "rename" || operation == "move") {
                    val moved = if (operation == "rename") "Neu${endingOf(path)}" else "Ziel/$path"
                    if (moved !in after) return@use wrong("not at $moved")
                }
                if (famd != null && along) {
                    if (famd in after) return@use wrong("the .famd stayed")
                    // It takes the spelling of the note it goes with.
                    if (newName != null && after.entries.none { it.key.equals("$newName.famd", ignoreCase = true) && it.value == original }) {
                        return@use wrong("the .famd is not at $newName.famd")
                    }
                    if (operation == "trash" && case.disk.read(".fanotes/trash/t1/$famd")?.toList() != original) return@use wrong("the .famd is not in the trash")
                }
                if (famd != null && !along) {
                    if (after[famd] != original) return@use wrong("the .famd left or changed")
                }
            }
        }
        null
    }

    private fun famdSpelledApart(entry: JsonValue.Obj, path: String) =
        entry.obj("famd") != null && caseFamdName(entry).substringBeforeLast('.') != path.substringBeforeLast('.')

    private fun sweep(select: (outcome: String) -> Boolean) {
        val wrong = ArrayList<String>()
        var ran = 0
        for (entry in cases) {
            val expect = entry.obj("expect")!!
            val outcome = expect.string("outcome")!!
            if (!select(outcome)) continue
            val row = data.obj("outcomes")!!.obj(outcome)!!
            val note = expect.string("note")?.takeIf { it in entry.notes() } ?: entry.notes().firstOrNull()
            // Without a text note in the folder there is nothing 11.3 asks: the PDF, or the page, moves as it always did.
            val sides = listOfNotNull(note?.let { "note" to it }, entry.string("pdf")?.let { "pdf" to it })
            for ((side, path) in sides) {
                val table = row.obj(side) ?: continue
                for (operation in operations) {
                    // A `.fanote` is shared and copied as it is, with what it holds.
                    if (operation in listOf("share", "duplicate") && path.endsWith(".fanote")) continue
                    // Spelled apart, a storage that tells capitals apart shows the note no ink, so its copy has none either.
                    if (operation == "duplicate" && side == "note" && famdSpelledApart(entry, path)) continue
                    var wanted = table.string(operation)!!
                    // A newer format is not damaged: as before, no app that does not know it writes it anew.
                    if (operation == "duplicate" && side == "note" && entry.obj("famd")?.bool("newer") == true) wanted = "refused"
                    // An unclear or damaged file is not the typed note's.
                    if (path.endsWith(".fanote") && outcome in setOf("unclear", "damaged", "contradiction")) wanted = "alone"
                    // The folder gives no list: then nothing can be moved at all.
                    if (entry.array("unreadable")?.items.orEmpty().any { (it as JsonValue.Str).value == "." } && operation in listOf("rename", "move", "delete", "trash")) {
                        wanted = "refused"
                    }
                    ran += 1
                    run(entry, path, operation, wanted)?.let { wrong += "${entry.string("name")} | $side $operation, $wanted: $it" }
                }
            }
            // With two text notes the one that does not get the file does everything alone.
            for (other in entry.notes().filter { it != note && !it.endsWith(".fanote") }) {
                for (operation in operations) {
                    ran += 1
                    run(entry, other, operation, "alone")?.let { wrong += "${entry.string("name")} | other note $operation: $it" }
                }
            }
        }
        assertTrue(ran > 0)
        assertEquals("", wrong.joinToString("\n"), "${wrong.size} of $ran")
    }

    @Test
    fun whereTheNoteHasTheFile() = sweep { it == "note" || it == "no-pdf" }

    @Test
    fun whereThePdfHasTheFile() = sweep { it == "pdf" || it == "pdf-not-here" || it == "no-note" }

    @Test
    fun whereItIsUnclear() = sweep { it == "unclear" || it == "pending-claimed" }

    @Test
    fun whereAClaimContradictsTheFile() = sweep { it == "contradiction" }

    @Test
    fun whereTheFileIsDamaged() = sweep { it == "damaged" }

    @Test
    fun whereAFileCannotBeRead() = sweep { it == "unreadable" }
}

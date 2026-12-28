package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.documentHasMarks
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/**
 * What a link takes, against every `share` value of the cases the computer and web app check too (`famd-owner-cases.json`), with the
 * two differences of [untilThePdfHidesIt] that the computer and web app have as well (`check-share-wrong-note.mjs`, scene "whose
 * handwriting goes along, all shared cases").
 */
class ShareOwnerCasesTest {
    private val data = famdOwnerCases()
    private val cases = data.array("cases")!!.items.map { it as JsonValue.Obj }

    private fun agreed(outcome: String, side: String) = (data.obj("outcomes")!!.obj(outcome)!!.fields[side] as? JsonValue.Obj)?.string("share")

    /**
     * Where a link differs from the table until the PDF of a shared name shows no handwriting any more that may be the note's. The
     * two go with that change:
     * 1. a file cannot be read: nothing is sent, the PDF neither (table: "alone"), or a short failure would take the handwriting out of its link;
     * 2. unclear, also for a transfer only: the handwriting goes along with the PDF and with a second text note too (table: "alone"), as they show it.
     */
    private fun untilThePdfHidesIt(outcome: String): String? = when (outcome) {
        "unreadable" -> "refused"
        "unclear", "pending-claimed" -> "with-famd"
        else -> null
    }

    private val differences = java.util.TreeSet<String>()

    /** Runs [check] for each loose file of each case that can be shared, with the agreed value. */
    private fun each(check: (what: String, vault: CaseVault, entry: JsonValue.Obj, main: String, agreed: String) -> Unit): Int {
        var checked = 0
        for (entry in cases) CaseVault(data, entry).use { vault ->
            val expect = entry.obj("expect")!!
            val outcome = expect.string("outcome")!!
            val notes = entry.array("notes")!!.items.map { (it as JsonValue.Obj).string("file")!! }
            // Of two text notes the one that has the file takes it: the named one, or the first while it is unclear.
            val taker = expect.string("note") ?: notes.firstOrNull()
            for (main in notes.filter { !isFanotePath(it) } + listOfNotNull(entry.string("pdf"))) {
                val table = if (main == entry.string("pdf")) agreed(outcome, "pdf") else agreed(outcome, "note").let { if (it == "with-famd" && main != taker) "alone" else it }
                val value = untilThePdfHidesIt(outcome) ?: table!!
                if (value != table) differences += outcome
                check("${entry.string("name")}: $main", vault, entry, main, value)
                checked++
            }
        }
        return checked
    }

    @Test
    fun aLinkTakesWhatWasAgreed() {
        val seen = HashSet<String>()
        val checked = each { what, vault, entry, main, agreed ->
            seen += agreed
            if (agreed == "refused") { assertFailsWith<java.io.IOException>(what) { shareFilesOf(vault.io, main, vault.awaited) }; return@each }
            val taken = shareFilesOf(vault.io, main, vault.awaited)
            assertEquals(if (agreed == "with-famd" && entry.obj("famd") != null) caseFamdName(entry) else null, taken.files[ENTRY_NOTE_FAMD], what)
            assertTrue(main in taken.files.values, what)
            assertTrue(stillTaken(vault.io, main, taken, vault.awaited), "$what: nothing changed")
        }
        assertEquals(setOf("with-famd", "alone", "refused"), seen)
        assertTrue(checked > cases.size, "$checked")
        assertEquals(listOf("pending-claimed", "unclear", "unreadable"), differences.toList(), "the only differences from the table")
    }

    /** Told only where a text note's link goes without handwriting that is the PDF's. */
    @Test
    fun theOwnerIsToldWhatStaysOut() {
        each { what, vault, entry, main, agreed ->
            if (agreed == "refused") return@each
            val hint = main != entry.string("pdf") && entry.obj("expect")!!.string("owner") == "pdf"
            assertEquals(hint, shareFilesOf(vault.io, main, vault.awaited).inkLeftOut, what)
        }
    }

    /** The reader follows the list: handwriting, boxes and highlights of the `.famd` only where it is named, also when the names differ in capitals. */
    @Test
    fun theReaderTakesTheFilesOfTheList() {
        each { what, vault, entry, main, agreed ->
            if (agreed == "refused" || entry.obj("famd") == null) return@each
            val taken = shareFilesOf(vault.io, main, vault.awaited)
            val note = NoteStore(vault.io).peekExactNote(main, taken.sidecar(main))
            val holds = entry.obj("famd")!!.array("holds")!!.items.map { (it as JsonValue.Str).value }
            assertEquals(agreed == "with-famd" && "ink" in holds, documentHasMarks(note.document), "$what: strokes")
            assertEquals(agreed == "with-famd" && "textFields" in holds, note.payload.array("textFields")?.items?.isNotEmpty() == true, "$what: boxes")
        }
    }

    private fun folder(vararg files: Pair<String, ByteArray>): VaultIo {
        val root = Files.createTempDirectory("share-owner")
        for ((name, bytes) in files) Files.write(root.resolve(name), bytes)
        return DirectoryVault(root)
    }
    private fun typed(text: String) = newMarkdownFanote("X", text.toByteArray(), FanoteTestVault.generator, "2026-01-01T00:00:00.000Z")
    private fun drawn(text: String) = caseFamdText(data, parseJson("""{"text": "$text", "holds": ["ink"]}""") as JsonValue.Obj).toByteArray()

    /** An archive has its own handwriting. The rule names it as the owner of a loose `.famd` too ([FamdName.goesWithNote]): not for a link. */
    @Test
    fun aLooseFamdNeverGoesWithAnArchive() {
        val archive = "X.fanote" to typed("# Archiv\n")
        // Unclear, and one that repeats the archive's text.
        for (ink in listOf(drawn("# Fremd\\n"), drawn("# Archiv\\n"))) for (pdf in listOf(emptyList(), listOf("X.pdf" to FanoteTestVault.pdfBytes))) {
            val io = folder(archive, "X.famd" to ink, *pdf.toTypedArray())
            val taken = shareFilesOf(io, "X.fanote")
            assertEquals(null, taken.files[ENTRY_NOTE_FAMD])
            assertEquals(null, taken.sidecar("X.fanote"))
            assertTrue(stillTaken(io, "X.fanote", taken))
        }
    }

    /**
     * Damaged handwriting stops the upload, of the note and of the PDF, alone or beside each other. The reader says so itself: it must
     * hold also when the rule takes a damaged `.famd` for unclear.
     */
    @Test
    fun damagedHandwritingIsNeverLeftOutSilently() {
        val whole = drawn("Getippt\\n")
        val note = "X.md" to "Getippt\n".toByteArray()
        val pdf = "X.pdf" to FanoteTestVault.pdfBytes
        for (damaged in listOf(whole.copyOf(whole.size - 40), "damaged".toByteArray(), ByteArray(0))) {
            for (files in listOf(listOf(note), listOf(pdf), listOf(note, pdf))) for ((main, _) in files) {
                val io = folder(*files.toTypedArray(), "X.famd" to damaged)
                assertFailsWith<java.io.IOException>("$main of ${files.map { it.first }}, ${damaged.size} bytes") {
                    val taken = shareFilesOf(io, main)
                    NoteStore(io).peekExactNote(main, taken.sidecar(main))
                }
                assertFailsWith<java.io.IOException>("the reader, $main") { NoteStore(io).peekExactNote(main) }
            }
        }
    }
}

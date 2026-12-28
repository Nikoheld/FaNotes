package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.documentHasMarks
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.json.JsonValue
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/** What a link takes, against every `share` value of the cases the computer and web app check too (`famd-owner-cases.json`). */
class ShareOwnerCasesTest {
    private val data = famdOwnerCases()
    private val cases = data.array("cases")!!.items.map { it as JsonValue.Obj }

    private fun agreed(outcome: String, side: String) = (data.obj("outcomes")!!.obj(outcome)!!.fields[side] as? JsonValue.Obj)?.string("share")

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
                val value = if (main == entry.string("pdf")) agreed(outcome, "pdf") else agreed(outcome, "note").let { if (it == "with-famd" && main != taker) "alone" else it }
                check("${entry.string("name")}: $main", vault, entry, main, value!!)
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
    }

    /** Told only where handwriting stays out that is the PDF's, or that may be the PDF's own. A note that takes it in doubt has no hint. */
    @Test
    fun theOwnerIsToldWhatStaysOut() {
        each { what, vault, entry, main, agreed ->
            if (agreed == "refused") return@each
            val expect = entry.obj("expect")!!
            val pdf = main == entry.string("pdf")
            val hint = if (pdf) expect.string("pdfSays") == "maybe-hidden" && expect.string("owner") == "unclear"
            else expect.string("owner") == "pdf"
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
}

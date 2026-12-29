package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.documentHasMarks
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.famd.serializeFamd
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
 * difference of [untilThePdfHidesIt] that the computer and web app have as well (`check-share-wrong-note.mjs`, scene "whose
 * handwriting goes along, all shared cases").
 */
class ShareOwnerCasesTest {
    private val data = famdOwnerCases()
    private val cases = data.array("cases")!!.items.map { it as JsonValue.Obj }

    private fun agreed(outcome: String, side: String) = (data.obj("outcomes")!!.obj(outcome)!!.fields[side] as? JsonValue.Obj)?.string("share")

    /**
     * Where a link differs from the table until the PDF of a shared name shows no handwriting any more that may be the note's:
     * unclear, also for a transfer only, the handwriting goes along with the PDF and with a second text note too (table: "alone"), as they show it.
     */
    private fun untilThePdfHidesIt(outcome: String): String? = when (outcome) {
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
        assertEquals(listOf("pending-claimed", "unclear"), differences.toList(), "the only differences from the table")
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
            // What a newer version wrote makes no page here: the reader sends nothing.
            if (entry.obj("famd")!!.bool("newer") == true && agreed == "with-famd") {
                assertFailsWith<Exception>(what) { NoteStore(vault.io).peekExactNote(main, taken.sidecar(main)) }
                return@each
            }
            val note = NoteStore(vault.io).peekExactNote(main, taken.sidecar(main))
            val holds = entry.obj("famd")!!.array("holds")!!.items.map { (it as JsonValue.Str).value }
            assertEquals(agreed == "with-famd" && "ink" in holds, documentHasMarks(note.document), "$what: strokes")
            assertEquals(agreed == "with-famd" && "textFields" in holds, note.payload.array("textFields")?.items?.isNotEmpty() == true, "$what: boxes")
        }
    }

    /** The note shared again by a link: what the link remembers decides whether its own handwriting would be lost there. */
    @Test
    fun aLinkThatShowsTheNotesOwnHandwritingKeepsIt() {
        val links = data.array("links")!!.items.map { it as JsonValue.Obj }
        val seen = HashSet<String?>()
        for (entry in links) CaseVault(data, entry).use { vault ->
            val what = entry.string("name")!!
            val expect = entry.obj("expect")!!
            val main = (entry.array("notes")!!.items.single() as JsonValue.Obj).string("file")!!
            val sent = (entry.fields["link"] as? JsonValue.Obj)?.string("inkId")
            seen += expect.string("says")
            if (expect.string("share") == "refused") {
                assertEquals(SHARE_KEEPS_OWN_INK, assertFailsWith<java.io.IOException>(what) { shareFilesOf(vault.io, main, sentInk = sent) }.message, what)
                return@use
            }
            val taken = shareFilesOf(vault.io, main, sentInk = sent)
            assertEquals(if (expect.string("share") == "with-famd") "Biologie.famd" else null, taken.files[ENTRY_NOTE_FAMD], what)
            val says = when {
                taken.ownInkAway -> "own-ink-away"
                taken.inkLeftOut -> "ink-left-out"
                else -> null
            }
            assertEquals(expect.string("says"), says, what)
            assertTrue(stillTaken(vault.io, main, taken), what)
            // What this upload is remembered with, and what the PDF's link sent.
            assertEquals(if (expect.string("share") == "with-famd") "ink-note" else null, inkIdSent(vault.io, main, taken), what)
            if (expect.string("share") != "with-famd") assertEquals("ink-pdf", inkIdSent(vault.io, "Biologie.pdf", shareFilesOf(vault.io, "Biologie.pdf")), what)
        }
        assertEquals(setOf("keeps-own-ink", "own-ink-away", "ink-left-out", null), seen)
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
        for (ink in listOf(drawn("# Fremd\\n"), drawn("# Archiv\\n"))) for (pdf in listOf(listOf("X.pdf" to FanoteTestVault.pdfBytes), emptyList())) {
            val io = folder(archive, "X.famd" to ink, *pdf.toTypedArray())
            val taken = shareFilesOf(io, "X.fanote")
            assertEquals(null, taken.files[ENTRY_NOTE_FAMD])
            assertEquals(null, taken.sidecar("X.fanote"))
            assertTrue(stillTaken(io, "X.fanote", taken))
        }
    }

    /** The ways a file was seen damaged, [ink] being the whole one. */
    private fun damages(ink: ByteArray): Map<String, ByteArray> {
        val text = ink.toString(Charsets.ISO_8859_1)
        val head = text.lastIndexOf("<!-- fanotes-famd:")
        val payload = text.indexOf('\n', head) + 1
        fun zeros(from: Int) = ink.copyOf().also { it.fill(0, from) }
        return linkedMapOf(
            "cut in the payload" to ink.copyOf((payload + ink.size) / 2), "zeros at the end" to zeros(ink.size - 40), "empty" to ByteArray(0), "only zeros" to zeros(0),
            "zeros from the header on" to zeros(head), "cut before the header" to ink.copyOf(head), "cut in the header" to ink.copyOf(head + 24),
        )
    }

    /**
     * Damaged handwriting stops the upload, of the note and of the PDF, alone or beside each other. The reader says so itself: it must
     * hold also when the rule takes a damaged `.famd` for unclear.
     */
    @Test
    fun damagedHandwritingIsNeverLeftOutSilently() {
        val pdf = "X.pdf" to FanoteTestVault.pdfBytes
        var checked = 0
        for (line in listOf("", "<!-- fanotes-ink:abc-1 -->\n")) for (text in listOf("", "Getippt\n")) for (inkLine in listOf("", line).distinct()) {
            val note = "X.md" to "${line}Getippt\n".toByteArray()
            val old = drawn((inkLine + text).replace("\n", "\\n"))
            val payload = parseFamd(old.decodeToString()).payload!!
            for ((format, whole) in listOf("v1" to old, "v2" to serializeFamd(inkLine + text, payload, "v2").toByteArray())) for ((damage, bytes) in damages(whole)) {
                for (files in listOf(listOf(note), listOf(pdf), listOf(note, pdf))) for ((main, _) in files) {
                    val io = folder(*files.toTypedArray(), "X.famd" to bytes)
                    val what = "$format $damage, $main of ${files.map { it.first }}, note line '$line', famd '$inkLine$text'"
                    assertFailsWith<Exception>("the reader: $what") { NoteStore(io).peekExactNote(main) }
                    val taken = runCatching { shareFilesOf(io, main) }.getOrNull()
                    checked++
                    // The rest of the file still names the note as its owner: the PDF's link never had this handwriting.
                    if (main == "X.pdf" && note in files && taken?.famdStays == true) { assertEquals(FamdSide.NOTE, famdOwner(io, main).owner, what); continue }
                    if (taken != null) assertFailsWith<Exception>(what) { NoteStore(io).peekExactNote(main, taken.sidecar(main)) }
                }
            }
        }
        assertEquals(6 * 2 * 7 * 4, checked)
    }

    /** No handwriting is no damage: a whole file without strokes goes out, and so does a note or PDF without any. */
    @Test
    fun noHandwritingIsNoDamage() {
        val none = caseFamdText(data, parseJson("""{"text": "", "holds": []}""") as JsonValue.Obj)
        val v2 = serializeFamd("", parseFamd(none).payload!!, "v2")
        for (ink in listOf(null, none, v2)) for (pdf in listOf(false, true)) for (main in listOfNotNull("X.md", if (pdf) "X.pdf" else null)) {
            val files = listOfNotNull("X.md" to "Getippt\n".toByteArray(), if (pdf) "X.pdf" to FanoteTestVault.pdfBytes else null, ink?.let { "X.famd" to it.toByteArray() })
            val io = folder(*files.toTypedArray())
            assertTrue(NoteStore(io).peekExactNote(main, shareFilesOf(io, main).sidecar(main)).document.strokes.isEmpty(), main)
        }
        val alone = folder("X.pdf" to FanoteTestVault.pdfBytes, "X.famd" to none.toByteArray())
        assertTrue(NoteStore(alone).peekExactNote("X.pdf", shareFilesOf(alone, "X.pdf").sidecar("X.pdf")).document.strokes.isEmpty())
    }

    /** A file of a newer version makes no page here: nothing is sent, and nothing calls it damaged. */
    @Test
    fun aFileOfANewerVersionIsNotSent() {
        val ink = drawn("").decodeToString()
        for (newer in listOf(ink.replace("fanotes-famd:v1", "fanotes-famd:v9"), ink.replace("fanotes-famd-v1", "fanotes-famd-v9"))) for (main in listOf("X.md", "X.pdf")) {
            assertTrue(newer != ink)
            val io = folder(main to if (main == "X.md") "Getippt\n".toByteArray() else FanoteTestVault.pdfBytes, "X.famd" to newer.toByteArray())
            val error = assertFailsWith<Exception>(main) { NoteStore(io).peekExactNote(main, shareFilesOf(io, main).sidecar(main)) }
            assertTrue("damaged" !in error.message.orEmpty(), "${error.message}")
        }
    }
}

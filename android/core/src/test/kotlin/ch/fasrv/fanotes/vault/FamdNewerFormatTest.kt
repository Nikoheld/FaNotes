package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.json.parseJson
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/**
 * A `.famd` of a format this version does not know (a later schema, or a header after v2) is never written anew, given to
 * another file, converted or sent; and a folder that gives no list stops an action with a sentence. Synthetic data only.
 */
class FamdNewerFormatTest {
    private val now = "2026-12-28T08:00:00.000Z"
    private val text = "# Made-up text\n<!-- fanotes-ink:ink-n -->\n"

    private fun known(front: String): String {
        val payload = emptyFamdPayload(now)
        payload.fields["ink"] = parseJson(
            """{"version":1,"title":"t","paperStyle":"blank","sourceWidth":1114,"sourceHeight":1200,"createdAt":"$now","updatedAt":"$now",
              "strokes":[{"id":"s1","tool":"pen","color":"#111111","size":3,"createdAt":"$now","points":[{"x":0.2,"y":0.2,"t":0,"p":0.5}]}]}""",
        )
        return serializeFamd(front, payload)
    }

    private fun newer(front: String): Map<String, ByteArray> {
        val whole = known(front)
        val header = Regex("<!-- fanotes-famd:v[12]")
        return linkedMapOf(
            "schema v3" to whole.replace(Regex("\"fanotes-famd-v[12]\""), "\"fanotes-famd-v3\""),
            "header v3" to whole.replace(header, "<!-- fanotes-famd:v3"),
            "header v12, no JSON" to whole.substring(0, header.find(whole)!!.range.first) + "<!-- fanotes-famd:v12 enc=x -->\n\u0000\u0001binary",
        ).mapValues { (name, value) -> check(value != whole) { name }; value.encodeToByteArray() }
    }

    private fun vault(famd: ByteArray, pdf: Boolean) = DirectoryVault(Files.createTempDirectory("famd-newer")).also { disk ->
        disk.write("X.md", text.encodeToByteArray())
        disk.write("X.famd", famd)
        if (pdf) disk.write("X.pdf", FanoteTestVault.pdfBytes)
        disk.mkdir("Ziel")
    }

    private fun DirectoryVault.files() = walkFiles().map { it.path }.filterNot { it.startsWith(".fanotes/") || it.endsWith(".keep") }.sorted()

    private fun each(check: (what: String, disk: DirectoryVault, famd: ByteArray, pdf: Boolean) -> Unit) {
        for (front in listOf(text, "<!-- fanotes-ink:ink-p -->\n")) for ((name, famd) in newer(front)) for (pdf in listOf(true, false)) {
            check("$name, ${front.lines().first()}, PDF $pdf", vault(famd, pdf), famd, pdf)
        }
    }

    @Test
    fun itIsNotOpenedWrittenDuplicatedOrSent() = each { what, disk, famd, pdf ->
        val store = NoteStore(disk)
        val before = disk.files()
        // Opened as an empty page it would be written over with the next word.
        assertTrue("could not be read" in assertFailsWith<IllegalStateException>(what) { store.readNote("X.md") }.message!!, what)
        // The PDF opens, for it is whole: without handwriting, with the reason, and it takes none.
        if (pdf) store.readNote("X.pdf").let { page ->
            assertEquals(PdfInkHeld.MAYBE_HIDDEN, page.inkHeld, what)
            assertFailsWith<IllegalStateException>(what) { store.save(page, page.document, page.markdown, now, guardDisk = true) }
        }
        assertFails(what) { store.duplicateNote("X.md", now) }
        for (main in listOfNotNull("X.md", "X.pdf".takeIf { pdf })) {
            assertEquals(FAMD_NEWER_SHARE_MESSAGE, assertFailsWith<java.io.IOException>(what) { shareFilesOf(disk, main) }.message, what)
        }
        assertEquals(before, disk.files(), what)
        assertContentEquals(famd, disk.read("X.famd"), what)
    }

    /** One that arrives while the note is open: the edit becomes a copy, and the file stays as it came. */
    @Test
    fun oneThatArrivesUnderAnOpenNoteIsNotWrittenOver() = each { what, disk, famd, _ ->
        disk.write("X.famd", known(text).encodeToByteArray())
        disk.delete("X.pdf")
        val store = NoteStore(disk)
        val open = store.readNote("X.md")
        disk.write("X.famd", famd)
        assertFailsWith<NoteChangedOnDiskException>(what) { store.save(open, open.document, "# Other\n$text", now, guardDisk = true) }
        assertContentEquals(famd, disk.read("X.famd"), what)
    }

    @Test
    fun theConversionLeavesItWhereItIs() = each { what, disk, famd, _ ->
        disk.write("Z.md", "# Another\n".encodeToByteArray())
        val before = disk.files()
        val work = Files.createTempDirectory("famd-newer-work")
        val report = FanoteMigration(disk, work.toFile(), FanoteTestVault.generator, deviceName = { "Test" }).run()
        assertEquals((before - "Z.md" + "Z.fanote").sorted(), disk.files(), "$what $report")
        assertContentEquals(famd, disk.read("X.famd"), what)
        work.toFile().deleteRecursively()
    }

    /** Renamed, moved or trashed it goes as it is, and beside a PDF it is kept there first. */
    @Test
    fun itMovesByteForByteAndIsKeptBesideThePdf() {
        for ((name, leave) in linkedMapOf<String, (NoteStore) -> String>(
            "rename" to { it.rename("X.md", "Y"); "Y.famd" },
            "move" to { it.moveEntry("X.md", "Ziel"); "Ziel/X.famd" },
            "trash" to { it.trashEntry("X.md", "t1", now); ".fanotes/trash/t1/X.famd" },
        )) each { what, disk, famd, pdf ->
            val at = leave(NoteStore(disk))
            assertContentEquals(famd, disk.read(at), "$name $what")
            val copies = disk.files().filter { "(Konflikt " in it }
            assertEquals(if (pdf) 1 else 0, copies.size, "$name $what ${disk.files()}")
            for (copy in copies) assertContentEquals(famd, disk.read(copy), "$name $what")
        }
    }

    /** A note may write about the format: its own payload follows, or there is none. */
    @Test
    fun aTextAboutANewerFormatIsNoNewerFile() {
        val about = "# Formats\n<!-- fanotes-famd:v3 -->\nis not there yet\n<!-- fanotes-ink:ink-n -->\n"
        val disk = DirectoryVault(Files.createTempDirectory("famd-newer"))
        disk.write("X.md", about.encodeToByteArray())
        assertEquals("# Formats", NoteStore(disk).readNote("X.md").markdown.lines().first())
        disk.write("X.famd", known(about).encodeToByteArray())
        disk.write("X.pdf", FanoteTestVault.pdfBytes)
        assertEquals(1, NoteStore(disk).readNote("X.md").document.strokes.size)
        assertEquals(FamdSide.NOTE, famdOwner(disk, "X.md").owner)
    }

    @Test
    fun aFolderThatCannotBeListedStopsWithASentence() {
        for ((name, act) in linkedMapOf<String, (NoteStore, String) -> Unit>(
            "rename" to { store, path -> store.rename(path, "Y") },
            "move" to { store, path -> store.moveEntry(path, "Ziel") },
            "trash" to { store, path -> store.trashEntry(path, "t1", now) },
            "delete" to { store, path -> store.delete(path) },
        )) for (path in listOf("X.md", "X.pdf")) {
            val disk = vault(known(text).encodeToByteArray(), pdf = true)
            val before = disk.files()
            val deaf = object : VaultIo by disk {
                override fun list(directory: String): List<VaultEntry> = if (directory.isEmpty()) throw java.io.IOException("EIO 5") else disk.list(directory)
            }
            assertEquals(FAMD_UNREADABLE_MESSAGE, assertFailsWith<IllegalStateException>("$name $path") { act(NoteStore(deaf), path) }.message, "$name $path")
            assertEquals(before, disk.files(), "$name $path")
        }
    }
}

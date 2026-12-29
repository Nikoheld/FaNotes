package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import java.io.IOException
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.attribute.FileTime
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * What the conversion makes of a storage that fails or answers wrongly for a moment (a chosen folder, a card): nothing is
 * decided from such a look. And handwriting on a PDF that is not here beside a text of the same name.
 */
class FanoteMigrationLooksTest {
    private enum class Miss { ERROR, ABSENT }

    /** [inner], where the look number [at] at [path] fails or does not show the file; with 0 the file itself never answers. */
    private class Flaky(private val inner: VaultIo, private val path: String, private val at: Int, private val how: Miss) : VaultIo by inner {
        var looks = 0
        private fun missed(): Boolean {
            looks += 1
            if (at != 0 && looks != at) return false
            if (how == Miss.ERROR) throw IOException("the drive does not answer")
            return true
        }
        private fun <T> file(asked: String, absent: T, read: () -> T): T = if (asked == path && missed()) absent else read()
        private fun listing(read: List<VaultEntry>) = if (at != 0 && read.any { it.path == path } && missed()) read.filter { it.path != path } else read
        override fun exists(path: String) = file(path, false) { inner.exists(path) }
        override fun size(path: String) = file(path, -1L) { inner.size(path) }
        override fun mtime(path: String) = file(path, 0L) { inner.mtime(path) }
        override fun read(path: String) = file(path, null) { inner.read(path) }
        override fun readHead(path: String, maxBytes: Int) = file(path, null) { inner.readHead(path, maxBytes) }
        override fun openInput(path: String) = file(path, null) { inner.openInput(path) }
        override fun openSource(path: String) = file(path, null) { inner.openSource(path) }
        override fun list(directory: String) = listing(inner.list(directory))
        override fun walkFiles() = listing(inner.walkFiles())
    }

    private val time = FileTime.fromMillis(1_760_000_000_000L)
    private val picture = FanoteTestVault.WORKSHEET_ID

    private fun vault(vararg files: Pair<String, ByteArray>): Path {
        val root = Files.createTempDirectory("fanote-looks")
        for ((path, bytes) in files) put(root, path, bytes)
        return root
    }

    private fun put(root: Path, path: String, bytes: ByteArray) {
        Files.createDirectories(root.resolve(path).parent)
        Files.write(root.resolve(path), bytes)
        Files.setLastModifiedTime(root.resolve(path), time)
    }

    private fun famd(text: String, vararg fields: Pair<String, JsonValue>) =
        serializeFamd(text, JsonValue.Obj(linkedMapOf("updatedAt" to jsonString("2026-12-01T08:00:00.000Z"), *fields))).encodeToByteArray()

    private fun onPdf(vararg pictures: String) =
        famd("", "pdfFrame" to jsonNumber(2.0), "worksheets" to JsonValue.Arr(pictures.map { jsonString(it) }.toMutableList()))

    private fun migration(
        io: VaultIo,
        quiet: Long = 0,
        inUse: (String) -> Boolean = { false },
        hooks: MigrationSyncHooks = object : MigrationSyncHooks {},
        at: (MigrationItem) -> Unit = {},
    ) = FanoteMigration(
        io, Files.createTempDirectory("looks-work").toFile(), FanoteTestVault.generator, now = { 1_765_000_000_000L },
        hooks = hooks, inUse = inUse, busyWaitMs = 0, quietMs = quiet, checkpoint = at,
    )

    private fun names(root: Path) = DirectoryVault(root).walkFiles().map { it.path }.filter { !it.startsWith(".") }.toSortedSet()

    /** Archive -> its entries with their hashes. */
    private fun notes(root: Path): Map<String, Map<String, String>> = names(root).filter(::isFanotePath).associateWith { path ->
        openFanote(Files.readAllBytes(root.resolve(path))).use { a -> a.names.filter { it != ENTRY_PREVIEW_PDF }.associateWith(a::sha256Of) }
    }

    /** Notes of one name: a text, a PDF with side pages, and the handwriting on the PDF. */
    private fun mix() = vault(
        "Mix.md" to "# Mix\n".encodeToByteArray(), "Mix.pdf" to FanoteTestVault.pdfBytes, "Mix.famd" to famd("", "pdfFrame" to jsonNumber(2.0)),
        ".fanotes/pdf-side/Mix.pdf.famd" to famd("side"),
    )
    private val mixFiles = listOf("Mix.md", "Mix.pdf", "Mix.famd", ".fanotes/pdf-side/Mix.pdf.famd", "Mix.fanote", "Mix (2).fanote")

    private val shared = "1${picture.drop(1)}"

    /** A picture that one note shows and one that both show, one of them only in its handwriting. */
    private fun pictures() = vault(
        "Bild.md" to "# Bild\n\n<!-- fanotes-worksheet:$picture -->\n<!-- fanotes-worksheet:$shared -->\n".encodeToByteArray(),
        "Zwei.md" to "# Zwei\n".encodeToByteArray(), "Zwei.famd" to famd("# Zwei\n", "worksheets" to JsonValue.Arr(mutableListOf(jsonString(shared)))),
        ".fanotes/worksheets/$picture.png" to byteArrayOf(1, 2, 3), ".fanotes/worksheets/$shared.png" to byteArrayOf(4, 5, 6),
    )
    private val pictureFiles = listOf("Bild.md", "Bild.fanote", "Zwei.md", "Zwei.famd", "Zwei.fanote", ".fanotes/worksheets/$picture.png", ".fanotes/worksheets/$shared.png")

    /** [loose]: files that rightly stay as they are. */
    private fun expectSame(how: Miss, looked: List<String>, make: () -> Path, loose: Set<String> = emptySet()) {
        val expected = make().let { root -> assertTrue(migration(DirectoryVault(root)).run().finished); notes(root) }
        val wrong = ArrayList<String>()
        for (path in looked) {
            val looks = Flaky(DirectoryVault(make()), path, -1, how).also { migration(it).run() }.looks
            // Also one that fails all through the first run. (A file no look shows is not there.)
            for (at in (if (how == Miss.ERROR) 0 else 1)..looks) {
                val root = make()
                val io = DirectoryVault(root)
                runCatching { migration(Flaky(io, path, at, how)).run() }
                migration(io).run()
                migration(io).run()
                val now = notes(root)
                if (now != expected || names(root) != (now.keys + loose).toSortedSet()) wrong += "$path, look $at of $looks: ${names(root)} ${now.mapValues { it.value.keys }}"
                root.toFile().deleteRecursively()
            }
        }
        assertEquals(emptyList(), wrong, "${wrong.size} looks changed the result, expected ${expected.mapValues { it.value.keys }}")
    }

    @Test
    fun aLookThatFailsChangesNothing() = expectSame(Miss.ERROR, mixFiles, ::mix)

    @Test
    fun aFileThatIsNotThereForAMomentChangesNothing() = expectSame(Miss.ABSENT, mixFiles, ::mix)

    @Test
    fun aLookAtPicturesThatFailsChangesNothing() = expectSame(Miss.ERROR, pictureFiles, ::pictures)

    @Test
    fun aPictureThatIsNotThereForAMomentChangesNothing() = expectSame(Miss.ABSENT, pictureFiles, ::pictures)

    /** Killed when the PDF was gone, then handwriting for it: that stays beside, as it is made after the note went. */
    private fun killed(): Path {
        val root = mix()
        runCatching {
            migration(DirectoryVault(root), hooks = object : MigrationSyncHooks {
                override fun legacyGone(legacy: String, archive: String) { if (legacy == "Mix.pdf") throw MigrationKilled() }
            }).run()
        }
        put(root, "Mix.famd", famd("", "pdfFrame" to jsonNumber(2.0), "tag" to jsonString("new")))
        return root
    }

    @Test
    fun aLookThatFailsInAResumedRunChangesNothing() = expectSame(Miss.ERROR, mixFiles, ::killed, setOf("Mix.famd"))

    @Test
    fun aFileThatIsNotThereForAMomentInAResumedRunChangesNothing() = expectSame(Miss.ABSENT, mixFiles, ::killed, setOf("Mix.famd"))

    @Test
    fun aPictureThatArrivesDuringTheRunGoesIntoItsNote() {
        val root = vault("A.md" to "# A\n\n<!-- fanotes-worksheet:$picture -->\n".encodeToByteArray())
        val io = DirectoryVault(root)
        assertTrue(migration(io, at = { if (it.state == MigrationItemState.WRITTEN) put(root, ".fanotes/worksheets/$picture.png", byteArrayOf(1, 2, 3)) }).run().finished)
        assertEquals(setOf(ENTRY_NOTE_MD, "pictures/$picture.png"), notes(root).getValue("A.fanote").keys)
        assertFalse(io.exists(".fanotes/worksheets/$picture.png"))
    }

    @Test
    fun aFileThatCannotBeReadForLongIsReportedAndLeftAlone() {
        val root = vault("A.md" to "# A\n".encodeToByteArray(), "B.md" to "# B\n".encodeToByteArray())
        val io = DirectoryVault(root)
        assertFalse(migration(io, inUse = { true }).run().finished)
        val report = migration(Flaky(io, "A.md", 0, Miss.ERROR)).run()
        assertTrue(report.finished, "one unreadable file does not hold up the account for ever")
        assertEquals(listOf("A.md"), report.failed.map { it.first })
        assertEquals(sortedSetOf("A.md", "B.fanote"), names(root))
        assertTrue(migration(io).run().finished)
        assertEquals(sortedSetOf("A.fanote", "B.fanote"), names(root))
    }

    @Test
    fun theOldNameLeadsToTheArchiveBeforeAnyFileGoesAlsoForNotesThatStartOver() {
        val root = vault(
            "Alt.md" to "# Alt\n".encodeToByteArray(), "Skript.pdf" to FanoteTestVault.pdfBytes,
            "Alt.fanote" to newMarkdownFanote("Alt", "schon da\n".encodeToByteArray(), FanoteTestVault.generator, "2026-01-01T00:00:00.000Z"),
        )
        val io = DirectoryVault(root)
        val removed = ArrayList<String>()
        val hooks = object : MigrationSyncHooks {
            override fun legacyRemoved(legacy: String, archive: String) {
                if (legacy.endsWith(".famd")) return
                assertEquals(archive, noteAliases(io)[legacy], legacy)
                removed += legacy
            }
        }
        // Killed when the PDF was gone, before the list said so; then handwriting for it arrives.
        runCatching { migration(io, hooks = object : MigrationSyncHooks by hooks { override fun legacyGone(legacy: String, archive: String) { if (legacy == "Skript.pdf") throw MigrationKilled() } }).run() }
        assertEquals(sortedSetOf("Alt (2).fanote", "Alt.fanote", "Skript.fanote"), names(root))
        put(root, "Skript.famd", famd("", "tag" to jsonString("new")))
        // The text is edited after its archive was checked: it starts over.
        put(root, "Neu.md", "# Neu\n".encodeToByteArray())
        var edited = false
        repeat(2) {
            assertTrue(migration(io, hooks = hooks, at = { if (it.main == "Neu.md" && it.state == MigrationItemState.VERIFIED && !edited) { edited = true; put(root, "Neu.md", "# Neuer\n".encodeToByteArray()) } }).run().finished)
        }
        assertTrue(edited)
        assertEquals(listOf("Alt.md", "Skript.pdf", "Skript.pdf", "Neu.md"), removed)
        assertEquals(sortedSetOf("Alt (2).fanote", "Alt.fanote", "Neu.fanote", "Skript.fanote"), names(root))
        assertEquals("Skript.fanote", noteAliases(io)["Skript.pdf"])
        assertTrue(ENTRY_NOTE_FAMD in notes(root).getValue("Skript.fanote"))
    }

    @Test
    fun aFileThatComesBackNeverReplacesOneWrittenMeanwhile() {
        val root = vault("Skript.pdf" to FanoteTestVault.pdfBytes)
        val io = DirectoryVault(root)
        runCatching { migration(io, hooks = object : MigrationSyncHooks { override fun legacyGone(legacy: String, archive: String) = throw MigrationKilled() }).run() }
        assertFalse(io.exists("Skript.pdf"))
        put(root, "Skript.famd", famd("", "tag" to jsonString("new")))
        // The sync writes another PDF there while the old one is being written back.
        val newer = FanoteTestVault.pdfBytes.copyOf().also { it[500] = 1 }
        io.afterTempWrite = { temp -> if (temp.parent == root && Files.size(temp) == newer.size.toLong() && !io.exists("Skript.pdf")) put(root, "Skript.pdf", newer) }
        migration(io).run()
        io.afterTempWrite = null
        migration(io).run()
        assertEquals(sortedSetOf("Skript.fanote"), names(root))
        assertContentEquals(newer, openFanote(Files.readAllBytes(root.resolve("Skript.fanote"))).read(ENTRY_DOCUMENT_PDF))
    }

    @Test
    fun anArchiveThatArrivesWhileOursIsWrittenIsNotWrittenOver() {
        val root = vault("A.md" to "# A\n".encodeToByteArray())
        val io = DirectoryVault(root)
        val theirs = newMarkdownFanote("A", "theirs\n".encodeToByteArray(), FanoteTestVault.generator, "2026-01-01T00:00:00.000Z")
        var arrived = false
        io.afterTempWrite = { temp -> if (!arrived && temp.parent == root) { arrived = true; put(root, "A.fanote", theirs) } }
        migration(io).run()
        assertTrue(arrived)
        migration(io).run()
        assertContentEquals(theirs, Files.readAllBytes(root.resolve("A.fanote")))
        assertEquals("# A\n", openFanote(Files.readAllBytes(root.resolve("A (2).fanote"))).readText(ENTRY_NOTE_MD))
    }

    @Test
    fun aFileWithoutATimeWaitsOnce() {
        fun looksBeforeTheArchive(noTime: Boolean): Int {
            val root = vault("A.md" to "# A\n".encodeToByteArray())
            if (noTime) Files.setLastModifiedTime(root.resolve("A.md"), FileTime.fromMillis(0))
            var passes = 0
            var before = 0
            val report = migration(DirectoryVault(root), quiet = 15_000, inUse = { if (it == "A.fanote") passes += 1; false }, at = { if (it.state == MigrationItemState.WRITTEN) before = passes }).run()
            assertTrue(report.finished)
            return before
        }
        // Asked once in every pass, and once more right before the archive is put in place.
        assertEquals(1 + 1, looksBeforeTheArchive(noTime = false))
        assertEquals(2 + 1, looksBeforeTheArchive(noTime = true))
    }

    @Test
    fun aNoteSavedAtEveryStepIsNoFailure() {
        val root = vault("0.md" to "# 0\n".encodeToByteArray(), "A.md" to "# A\n".encodeToByteArray(), "A.famd" to famd("# A\n"))
        var saves = 0
        // First while the note before it is converted, then between the look at the note and its backup, which then does
        // not read back as planned.
        fun save() = put(root, "A.famd", famd("# A\n", "tag" to jsonString("s".repeat(++saves))))
        val report = migration(DirectoryVault(root), at = { if (saves < 3 && (it.main == "A.md" || it.state == MigrationItemState.VERIFIED)) save() }).run()
        assertEquals(emptyList(), report.failed, "a note somebody works on is not reported as failed")
        assertEquals(3, saves)
        assertTrue(report.finished)
        val last = famd("# A\n", "tag" to jsonString("sss"))
        assertContentEquals(last, openFanote(Files.readAllBytes(root.resolve("A.fanote"))).read(ENTRY_NOTE_FAMD))
        assertEquals(sortedSetOf("0.fanote", "A.fanote"), names(root))
    }

    @Test
    fun thePictureFolderIsNotListedForEveryLookAtANote() {
        fun id(i: Int) = "%08x-1111-4222-8333-%012x".format(i, i)
        val notes = 20
        val root = Files.createTempDirectory("fanote-looks")
        for (i in 0 until notes) {
            put(root, "n$i.md", "# n$i\n\n<!-- fanotes-worksheet:${id(i)} -->\n".encodeToByteArray())
            put(root, "p$i.md", "# p$i\n".encodeToByteArray())
            put(root, ".fanotes/worksheets/${id(i)}.png", byteArrayOf(1, 2, 3))
        }
        var listings = 0
        val inner = DirectoryVault(root)
        val io = object : VaultIo by inner { override fun list(directory: String): List<VaultEntry> { if (directory.trim('/') == ".fanotes/worksheets") listings += 1; return inner.list(directory) } }
        assertTrue(migration(io).run().finished)
        assertTrue(listings in 1..notes + 1, "one listing for the plan and one per note with a picture, not $listings")
    }

    // --- Handwriting on a PDF that is not here (FANOTE_FORMAT.md 11.3, desktop `waitsForPdf`)

    @Test
    fun handwritingOfAPdfThatIsNotHereWaitsBesideTheText() {
        for (late in listOf(false, true)) {
            val ink = onPdf(picture)
            val root = vault("Kapitel.md" to "# Kapitel\n".encodeToByteArray(), ".fanotes/worksheets/$picture.png" to byteArrayOf(1, 2, 3))
            val io = DirectoryVault(root)
            if (late) assertFalse(migration(io, inUse = { true }).run().finished)
            put(root, "Kapitel.famd", ink)
            // Nothing is held up by it, and no later run makes a page of its own of it.
            repeat(3) { assertTrue(migration(io).run().finished, "late=$late") }
            assertEquals(sortedSetOf("Kapitel.famd", "Kapitel.fanote"), names(root), "late=$late")
            assertEquals(setOf(ENTRY_NOTE_MD), notes(root).getValue("Kapitel.fanote").keys)
            assertContentEquals(ink, Files.readAllBytes(root.resolve("Kapitel.famd")))
            assertTrue(io.exists(".fanotes/worksheets/$picture.png"), "its picture stays too")
            // The PDF comes: both become one note.
            put(root, "Kapitel.pdf", FanoteTestVault.pdfBytes)
            assertTrue(migration(io).run().finished)
            assertEquals(sortedSetOf("Kapitel (2).fanote", "Kapitel.fanote"), names(root))
            assertEquals(setOf(ENTRY_DOCUMENT_PDF, ENTRY_NOTE_FAMD, "pictures/$picture.png"), notes(root).getValue("Kapitel (2).fanote").keys)
        }
    }

    @Test
    fun handwritingThatIsTheTextsOrStandsAloneIsConvertedAsBefore() {
        // It repeats the text: a drawing of that note, whatever it says about a PDF.
        val mirrored = vault("A.md" to "# A\n".encodeToByteArray(), "A.famd" to famd("# A\n", "pdfFrame" to jsonNumber(2.0)))
        assertTrue(migration(DirectoryVault(mirrored)).run().finished)
        assertEquals(mapOf("A.fanote" to setOf(ENTRY_NOTE_MD, ENTRY_NOTE_FAMD)), notes(mirrored).mapValues { it.value.keys })
        // Without a frame it is the text's, also when the text was edited elsewhere since.
        val edited = vault("A.md" to "# A new\n".encodeToByteArray(), "A.famd" to famd("# A\n"))
        assertTrue(migration(DirectoryVault(edited)).run().finished)
        assertEquals(mapOf("A.fanote" to setOf(ENTRY_NOTE_MD, ENTRY_NOTE_FAMD)), notes(edited).mapValues { it.value.keys })
        // No text beside it.
        val alone = vault("A.famd" to onPdf())
        assertTrue(migration(DirectoryVault(alone)).run().finished)
        assertEquals(mapOf("A.fanote" to setOf(ENTRY_NOTE_FAMD)), notes(alone).mapValues { it.value.keys })
        assertNotNull(notes(alone)["A.fanote"])
    }
}

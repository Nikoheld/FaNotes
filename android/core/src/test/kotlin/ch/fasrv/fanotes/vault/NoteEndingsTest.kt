package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.desk.breadcrumbsFor
import ch.fasrv.fanotes.desk.linkedNotePreferredName
import ch.fasrv.fanotes.desk.noteStemName
import ch.fasrv.fanotes.desk.overviewRecentTitle
import ch.fasrv.fanotes.desk.backlinksFor
import ch.fasrv.fanotes.share.ShareLinkRecord
import ch.fasrv.fanotes.share.ShareMode
import ch.fasrv.fanotes.share.liveSharesFor
import ch.fasrv.fanotes.share.shareNoteTitle
import java.io.File
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/** A note keeps its name and stays in every list, whichever form it is stored in. */
class NoteEndingsTest {
    @Test
    fun everyPlaceShowsTheNameWithoutTheEnding() {
        for (ending in NOTE_ENDINGS + listOf(".FANOTE", ".Md")) {
            val path = "Mathe/Kapitel 1.2$ending"
            assertEquals("Kapitel 1.2", titleOf(path))
            assertEquals("Kapitel 1.2", overviewRecentTitle(path))
            assertEquals("Kapitel 1.2", noteStemName(path))
            assertEquals("Kapitel 1.2 · Notiz", linkedNotePreferredName(path))
            assertEquals("Kapitel 1.2", shareNoteTitle(path, "kein Titel"))
            assertEquals("Kapitel 1.2", breadcrumbsFor(path).last().label)
            assertEquals("Kapitel 1.2 Kopie", duplicatePreferredStem("Kapitel 1.2$ending"))
            assertEquals("[[Kapitel 1.2]]", wikiLinkForNote(path))
        }
        assertEquals("", noteEndingOf("Mathe/Kapitel 1.2"))
        assertEquals("Bild.png", withoutNoteEnding("Bild.png"))
    }

    @Test
    fun convertedMarkdownNotesAreListedOnceUnderTheNameOfTheirText() {
        val root = FanoteTestVault.build()
        val before = markdownNoteFiles(DirectoryVault(root)).map { it.textPath }.sorted()
        assertTrue("Chemie/Säuren.md" in before, before.toString())
        check(FanoteMigration(DirectoryVault(root), Files.createTempDirectory("mig").toFile(), FanoteTestVault.generator, now = { 1_765_000_000_000L }).run().finished)
        val io = DirectoryVault(root)
        val after = markdownNoteFiles(io)
        // No note is lost; `Alt.fanote` was there already, so the converted `Alt.md` took a numbered name.
        val listed = after.map { withoutNoteEnding(it.textPath).removeSuffix(" (2)") }.toSet()
        assertTrue(before.all { withoutNoteEnding(it) in listed }, "$before -> $listed")
        assertTrue(after.map { it.textPath }.containsAll(listOf("Alt.md", "Alt (2).md", "Chemie/Basen.md")), after.toString())
        assertTrue(after.any { it.path == "Chemie/Säuren.fanote" && it.textPath == "Chemie/Säuren.md" })
        assertFalse(after.any { it.path == "Skript.fanote" }, "a PDF note is no Markdown note")
        assertEquals("Chemie/Säuren.md", notePathOutside(io, "Chemie/Säuren.fanote"))
        assertEquals("Skript.pdf", notePathOutside(io, "Skript.fanote"))
        assertEquals("Bio/Alt.md", notePathOutside(io, "Bio/Alt.md"))
        // An old file beside its converted note is not a second note.
        Files.writeString(root.resolve("Chemie/Säuren.md"), "# alt\n")
        assertEquals(listOf("Chemie/Säuren.fanote"), markdownNoteFiles(io).filter { it.textPath == "Chemie/Säuren.md" }.map { it.path })
        Files.move(root.resolve("Chemie/Säuren.md"), root.resolve("Chemie/Säuren.markdown"))
        assertEquals(listOf("Chemie/Säuren.fanote" to "Chemie/Säuren.md"), markdownNoteFiles(io).filter { it.path.startsWith("Chemie/Säuren") }.map { it.path to it.textPath })
        // Two old files that were never converted are two notes, as before.
        Files.writeString(root.resolve("Neu.md"), "a\n"); Files.writeString(root.resolve("Neu.markdown"), "b\n")
        assertEquals(setOf("Neu.md", "Neu.markdown"), markdownNoteFiles(io).map { it.textPath }.filter { it.startsWith("Neu.") }.toSet())
    }

    /** The texts for the backlinks come from [NoteStore.peekNote], as in the app: a link inside an archive counts. */
    @Test
    fun aLinkInsideAConvertedNoteIsABacklink() {
        val root = Files.createTempDirectory("links")
        fun put(path: String, text: String) {
            Files.createDirectories(root.resolve(path).parent)
            Files.write(root.resolve(path), newMarkdownFanote(titleOf(path), text.toByteArray(), FanoteTestVault.generator, "2026-12-02T10:00:00.000Z"))
        }
        put("Mathe/Algebra.fanote", "# Algebra\n")
        put("Physik/Aufgaben.fanote", "Siehe [[Algebra]] zuerst.\n")
        put("Physik/Alt.fanote", "Siehe [[Mathe/Algebra.md]].\n")
        val io = DirectoryVault(root)
        val workspace = FanoteWorkspace(io, Files.createTempDirectory("work").toFile(), FanoteWorkspaceOptions(generator = FanoteTestVault.generator, writable = { true }))
        val store = NoteStore(io, fanote = workspace)
        val notes = listOf("Mathe/Algebra.fanote", "Physik/Aufgaben.fanote", "Physik/Alt.fanote").map { it to store.peekNote(it).markdown }
        val found = backlinksFor("Mathe/Algebra.fanote", notes)
        assertEquals(listOf("Physik/Alt.fanote", "Physik/Aufgaben.fanote"), found.map { it.path }.sorted())
        assertEquals(setOf("Alt", "Aufgaben"), found.map { it.title }.toSet())
        assertTrue(found.all { "Siehe" in it.excerpt })
    }

    @Test
    fun aRememberedPathMeansTheConvertedNoteAlsoWhileTheOldFileIsStillThere() {
        val root = Files.createTempDirectory("remembered")
        fun archive(name: String) = Files.write(root.resolve("$name.fanote"), newMarkdownFanote(name, "neu\n".toByteArray(), FanoteTestVault.generator, "2026-12-02T10:00:00.000Z"))
        archive("Zelle"); archive("Text")
        for (old in listOf("Zelle.md", "Text.pdf", "Alt.md")) Files.writeString(root.resolve(old), "alt\n")
        val io = DirectoryVault(root)
        assertEquals("Zelle.fanote", noteFileOf(io, "Zelle.md"))
        assertEquals("Zelle.fanote", noteFileOf(io, "Zelle.fanote"))
        assertEquals("Text.pdf", noteFileOf(io, "Text.pdf"), "a PDF beside a converted text is another note")
        assertEquals("Alt.md", noteFileOf(io, "Alt.md"))
        assertEquals("Fehlt.md", noteFileOf(io, "Fehlt.md"))
        fun share(path: String, kind: String = "note") = ShareLinkRecord("id", "link", "T", path, ShareMode.LIVE, kind, "2026-12-02T10:00:00.000Z")
        fun follows(share: ShareLinkRecord, saved: String) = liveSharesFor(listOf(share), saved) { noteFileOf(io, it) }.isNotEmpty()
        assertTrue(follows(share("Zelle.md"), "Zelle.fanote"))
        assertTrue(follows(share("Zelle.fanote"), "Zelle.fanote"))
        assertTrue(follows(share("Bio", "folder"), "Bio/Zelle.fanote"))
        assertFalse(follows(share("Zelle.md"), "Zelle 2.fanote"))
        assertFalse(follows(share("Text.pdf"), "Text.fanote"))
        // `Mix.md` was converted under another name because `Mix.fanote` is the PDF: the alias decides, not the name.
        val mixed = FanoteTestVault.build()
        check(FanoteMigration(DirectoryVault(mixed), Files.createTempDirectory("mig").toFile(), FanoteTestVault.generator, now = { 1_765_000_000_000L }).run().finished)
        assertEquals("Mix (2).fanote", noteFileOf(DirectoryVault(mixed), "Mix.md"))
    }

    /** A list of note endings of its own is how converted notes were forgotten in eight places. */
    @Test
    fun noOtherFileKeepsItsOwnListOfNoteEndings() {
        var android: File? = File(System.getProperty("user.dir")).absoluteFile
        while (android != null && !File(android, "core/src/main/kotlin").isDirectory) android = android.parentFile
        val sources = listOf("core/src/main/kotlin", "app/src/main/java").flatMap { File(android!!, it).walk().filter { file -> file.extension == "kt" } }
        assertTrue(sources.size > 100)
        // What these two do is about other things: the companion file of an old note, and a typed ending when renaming.
        val allowed = setOf("FamdCodec.kt", "NoteStore.kt", "NoteEndings.kt")
        val own = sources.filter { it.name !in allowed }.flatMap { file ->
            file.readLines().filter { line -> Regex("""\bmd\|markdown""").containsMatchIn(line) && "png" !in line }.map { "${file.name}: ${it.trim()}" }
        }
        assertEquals(emptyList(), own, "use withoutNoteEnding / noteEndingOf from NoteEndings.kt")
    }
}

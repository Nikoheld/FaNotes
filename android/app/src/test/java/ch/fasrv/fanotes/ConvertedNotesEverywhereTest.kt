package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.vault.newMarkdownFanote
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** What worked with `.md` notes works with the same notes after their conversion: links, cards, shared folders, linked notes of a story. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class ConvertedNotesEverywhereTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph
    private val generator = FanoteGenerator("FaNotes", "2026.12.3", "linux")

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < end) {
            shadowOf(Looper.getMainLooper()).idle()
            if (runCatching(until).getOrDefault(false)) return
            Thread.sleep(10)
        }
        assertTrue("timed out waiting for $what", until())
    }

    private fun converted(path: String, text: String) {
        val file = java.io.File(graph.defaultRoot, path)
        file.parentFile?.mkdirs()
        file.writeBytes(newMarkdownFanote(path.substringAfterLast('/').removeSuffix(".fanote"), text.toByteArray(), generator, "2026-12-01T08:00:00.000Z"))
    }

    private fun pdfArchive(title: String): ByteArray = ch.fasrv.fanotes.fanote.writeFanote(
        ch.fasrv.fanotes.fanote.FanoteWriteInput(
            "pdf", title, "2026-12-01T08:00:00.000Z", "2026-12-01T08:00:00.000Z", generator,
            listOf(ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF, ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF).associateWith { ch.fasrv.fanotes.vault.placeholderPreviewPdf() } + ("note.famd" to ByteArray(0)),
            ch.fasrv.fanotes.fanote.FanotePreviewInput.Source(ch.fasrv.fanotes.vault.UNRENDERED_PREVIEW_SOURCE),
        ),
    ).bytes

    private fun started(): FaNotesViewModel {
        graph.writeDesk(graph.readDesk() + ("fanote-format" to "on"))
        converted("Mathe/Algebra.fanote", "# Algebra\n\nx + 1\n")
        converted("Mathe/Aufgaben.fanote", "# Aufgaben\n\nSiehe [[Algebra]] und [[Mathe/Algebra.md]].\n\n## Lernfragen\n<details><summary>2 + 2?</summary>4</details>\n")
        return FaNotesViewModel(app).also { model -> settle("tree") { model.tree.value.isNotEmpty() } }
    }

    @Test
    fun aLinkOpensTheConvertedNoteAndTheNoteShowsItsBacklink() {
        val model = started()
        for (target in listOf("Algebra", "Algebra.md", "Mathe/Algebra.famd", "Algebra.fanote")) {
            model.openPath("Mathe/Aufgaben.fanote")
            settle("the note with the link") { model.open.value?.path == "Mathe/Aufgaben.fanote" }
            model.openWikiTarget(target)
            settle("[[$target]]") { model.open.value?.path == "Mathe/Algebra.fanote" }
        }
        settle("the backlink, read out of the archive") { model.backlinks.value.map { it.title } == listOf("Aufgaben") }
    }

    @Test
    fun theCardsOfAConvertedNoteAreInTheQueue() {
        val model = started()
        model.loadDeck()
        settle("cards") { model.deck.value.loaded }
        assertEquals(listOf("Mathe/Aufgaben.fanote"), model.deck.value.cards.map { it.path })
    }

    @Test
    fun aSharedFolderHoldsItsConvertedNotesAsText() {
        started()
        java.io.File(graph.defaultRoot, "Mathe/Alt.md").writeText("# Alt\n")
        java.io.File(graph.defaultRoot, "Mathe/Algebra.md").writeText("# ein alter Stand\n")
        val notes = shareNotesOf(graph.vault, graph.store, "Mathe", isFolder = true)
        // The old file beside the archive can be another note: both are in the share, each with its own text.
        assertEquals(listOf("Mathe/Algebra.fanote", "Mathe/Algebra.md", "Mathe/Alt.md", "Mathe/Aufgaben.md"), notes.map { it.path })
        assertEquals(listOf("# Algebra\n\nx + 1\n", "# ein alter Stand\n"), notes.take(2).map { it.content })
        // A live link whose note is gone sends nothing, not an empty note, also when a PDF note has the name now.
        java.io.File(graph.defaultRoot, "Mathe/Blatt.fanote").writeBytes(pdfArchive("Blatt"))
        for (gone in listOf("Mathe/Weg.md", "Mathe/Blatt.md")) assertEquals(gone, emptyList<ch.fasrv.fanotes.share.ShareNote>(), shareNotesOf(graph.vault, graph.store, gone, isFolder = false))
    }

    @Test
    fun theWritingModeListsAndReadsConvertedNotes() {
        started()
        val bridge = StoryBridge(graph.vault, onSaved = {}, onClose = {})
        val listed = JSONObject(bridge.listNotes()).getJSONArray("value")
        assertEquals(setOf("Mathe/Algebra.md" to "Algebra", "Mathe/Aufgaben.md" to "Aufgaben"),
            (0 until listed.length()).map { listed.getJSONObject(it).getString("path") to listed.getJSONObject(it).getString("name") }.filter { it.first.startsWith("Mathe/") }.toSet())
        assertEquals("# Algebra\n\nx + 1\n", JSONObject(bridge.readFile("Mathe/Algebra.md")).getString("value"))
        // An old file of that name is there again: its path means that file, and the converted note is listed under its own.
        val old = java.io.File(graph.defaultRoot, "Mathe/Algebra.md").apply { writeText("# ein alter Stand\n") }
        assertEquals("# ein alter Stand\n", JSONObject(bridge.readFile("Mathe/Algebra.md")).getString("value"))
        assertEquals("# Algebra\n\nx + 1\n", JSONObject(bridge.readFile("Mathe/Algebra.fanote")).getString("value"))
        assertTrue(bridge.listNotes().replace("\\/", "/").let { "\"Mathe/Algebra.fanote\"" in it && "\"Mathe/Algebra.md\"" in it })
        // What the list leaves out cannot be read by its path either.
        for (hidden in listOf(".fanotes/trash/Alt.md", "Mathe/.versteckt/Alt.md", "Roman.story/Kapitel/Eins.md", ".fanotes/trash/Alt.fanote")) {
            java.io.File(graph.defaultRoot, hidden).apply { parentFile?.mkdirs(); writeText("geheim\n") }
            val answer = JSONObject(bridge.readFile(hidden))
            assertTrue("$hidden: $answer", !answer.getBoolean("ok") && "geheim" !in answer.toString())
        }
        assertTrue(old.isFile)
    }

    @Test
    fun aPdfLinkOpensTheArchiveThatHoldsThePdf() {
        val model = started()
        converted("Mathe/Skript.fanote", "# Skript\n")
        java.io.File(graph.defaultRoot, "Bio").mkdirs()
        java.io.File(graph.defaultRoot, "Bio/Skript.fanote").writeBytes(pdfArchive("Skript"))
        model.refreshTree()
        settle("both notes") { model.flatNotes().count { it.path.endsWith("/Skript.fanote") } == 2 }
        for ((target, note) in listOf("Skript.pdf" to "Bio/Skript.fanote", "Skript.md" to "Mathe/Skript.fanote")) {
            model.openPath("Mathe/Aufgaben.fanote")
            settle("the note with the link") { model.open.value?.path == "Mathe/Aufgaben.fanote" }
            model.openWikiTarget(target)
            settle("[[$target]]") { model.open.value?.path == note }
        }
    }

    /** A text and a PDF of one name, converted by the app: each link opens its own note, or says that there is none. */
    @Test
    fun aPdfLinkNeverOpensTheTextOfTheSameName() {
        java.io.File(graph.defaultRoot, "Mathe").mkdirs()
        java.io.File(graph.defaultRoot, "Mathe/Skript.md").writeText("# Text\n")
        java.io.File(graph.defaultRoot, "Mathe/Skript.pdf").writeBytes(ch.fasrv.fanotes.vault.placeholderPreviewPdf())
        java.io.File(graph.defaultRoot, "Mathe/Nur Text.md").writeText("# Nur Text\n")
        val report = ch.fasrv.fanotes.vault.FanoteMigration(graph.vault, java.nio.file.Files.createTempDirectory("mig").toFile(), generator).run()
        assertEquals(mapOf("Mathe/Skript.pdf" to "Mathe/Skript (2).fanote"), report.aliases)
        val model = started()
        for ((target, note) in listOf("Skript.pdf" to "Mathe/Skript (2).fanote", "Mathe/Skript.pdf#page=1" to "Mathe/Skript (2).fanote", "Skript.md" to "Mathe/Skript.fanote", "Skript" to "Mathe/Skript.fanote", "Nur Text.pdf" to null)) {
            model.openPath("Mathe/Aufgaben.fanote")
            settle("the note with the link") { model.open.value?.path == "Mathe/Aufgaben.fanote" }
            model.message.value = null
            model.openWikiTarget(target)
            if (note != null) settle("[[$target]]") { model.open.value?.path == note }
            else {
                settle("[[$target]]") { model.message.value == "Keine Notiz für [[$target]]." }
                assertEquals("Mathe/Aufgaben.fanote", model.open.value?.path)
            }
        }
    }

    /** A link placed on the page: set in a converted note, kept after a reopening, and it opens the new note. */
    @Test
    fun aPlacedLinkWorksInAConvertedNote() {
        val model = started()
        fun openSource() {
            model.openPath("Mathe/Algebra.fanote")
            settle("the source") { model.open.value?.path == "Mathe/Algebra.fanote" }
        }
        openSource()
        model.placeNoteLink(1, 0.4, 0.3, "symbol-text")
        settle("the placed link") { model.noteLinks.value.size == 1 }
        val target = model.noteLinks.value.single().targetPath
        assertEquals("the name the desktop uses too", "Mathe/Algebra · Notiz.md", target)
        assertTrue(java.io.File(graph.defaultRoot, "Mathe/Algebra · Notiz.fanote").isFile)
        fun follow(what: String) {
            model.openPlacedNoteLink(target)
            settle(what) { model.open.value?.path == "Mathe/Algebra · Notiz.fanote" }
            openSource()
            // From the note itself: the list on the screen follows a moment later.
            assertEquals(what, listOf(target), ch.fasrv.fanotes.desk.parseNoteLinkMarks(model.open.value?.payload).map { it.targetPath })
        }
        follow("the new note")
    }

    /** What the server would get; every request succeeds and nothing leaves the test. */
    private class Sent : ch.fasrv.fanotes.share.ShareTransport {
        val uploads = java.util.Collections.synchronizedList(ArrayList<JSONObject>())
        override fun exchange(request: ch.fasrv.fanotes.share.ShareHttpRequest): ch.fasrv.fanotes.share.ShareHttpResponse {
            if (request.method == "PUT") uploads += JSONObject(request.body)
            return ch.fasrv.fanotes.share.ShareHttpResponse(200, "{}")
        }
    }

    private fun JSONObject.only() = getJSONArray("notes").let { assertEquals(1, it.length()); it.getJSONObject(0) }

    /** `X.md` beside `X.fanote` can be two notes: each is shared with its own text, at once and on every later update. */
    @Test
    fun aSharedNoteSendsItsOwnTextWhileAFileOfTheSameNameLiesBesideIt() {
        val model = started()
        val old = java.io.File(graph.defaultRoot, "Mathe/Algebra.md").apply { writeText("# ein alter Stand\n") }
        // The app's own service reads the stored list once: before this test's links are in it, so it never uploads them.
        assertTrue(graph.shares.shares.value.isEmpty())
        val sent = Sent()
        val service = ShareService(app, graph, sent, liveDelayMs = 50)
        for (mode in listOf(ch.fasrv.fanotes.share.ShareMode.COPY, ch.fasrv.fanotes.share.ShareMode.LIVE)) {
            val before = sent.uploads.size
            service.openDialog("Mathe/Algebra.fanote")
            service.publish(mode)
            settle("a new $mode") { service.dialog.value?.created != null }
            val upload = sent.uploads.drop(before).single()
            assertEquals("Mathe/Algebra.md", upload.only().getString("path"))
            assertEquals("Mathe/Algebra.md", upload.getString("rootPath"))
            assertEquals("note", upload.getString("kind"))
            assertEquals("# Algebra\n\nx + 1\n", upload.only().getString("content"))
            assertEquals("the record keeps the real file", "Mathe/Algebra.fanote", service.shares.value.first { it.mode == mode }.rootPath)
        }
        // The open `Algebra.md` is shared: a friend gets that note, not its neighbour, also after the next save.
        var count = sent.uploads.size
        service.openDialog("Mathe/Algebra.md")
        service.publish(ch.fasrv.fanotes.share.ShareMode.LIVE)
        settle("the other note's link") { service.dialog.value?.created != null }
        assertEquals("# ein alter Stand\n", sent.uploads.drop(count).single().only().getString("content"))
        count = sent.uploads.size
        old.writeText("# ein neuer Stand\n")
        service.noteSaved("Mathe/Algebra.md")
        settle("its update") { sent.uploads.size == count + 1 }
        assertEquals("# ein neuer Stand\n", sent.uploads.last().only().getString("content"))
        service.shares.value = service.shares.value.filter { it.rootPath != "Mathe/Algebra.md" }
        assertTrue(old.delete())
        // A link from before the conversion knows only the old name; the conversion wrote down which archive it became.
        java.io.File(graph.defaultRoot, ".fanotes").mkdirs()
        java.io.File(graph.defaultRoot, ".fanotes/fanote-aliases.json").writeText("""{"v":1,"aliases":{"Mathe/Algebra.md":"Mathe/Algebra.fanote"}}""")
        val live = service.shares.value.first { it.mode == ch.fasrv.fanotes.share.ShareMode.LIVE }
        service.shares.value = service.shares.value + live.copy(id = ch.fasrv.fanotes.share.createShareId(), rootPath = "Mathe/Algebra.md")
        // The note is open and its edit is saved, but only in the working copy: the archive still holds the text before it.
        val note = graph.store.readNote("Mathe/Algebra.fanote")
        graph.store.save(note, note.document, "# Algebra\n\nx + 2\n")
        val archived = ch.fasrv.fanotes.fanote.openFanote(java.io.File(graph.defaultRoot, "Mathe/Algebra.fanote").readBytes()).readText(ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD)
        assertTrue("not packed yet", archived.contains("x + 1"))
        val before = sent.uploads.size
        service.noteSaved("Mathe/Algebra.fanote")
        settle("both live links") { sent.uploads.size == before + 2 }
        for (upload in sent.uploads.drop(before)) {
            assertEquals("Mathe/Algebra.md", upload.only().getString("path"))
            assertEquals("note", upload.getString("kind"))
            assertEquals("# Algebra\n\nx + 2\n", upload.only().getString("content"))
        }
        assertTrue(model.tree.value.isNotEmpty())
    }
}

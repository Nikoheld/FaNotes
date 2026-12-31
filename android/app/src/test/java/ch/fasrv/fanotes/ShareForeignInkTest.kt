package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.share.SHARE_FOLDER_INK_LEFT_OUT
import ch.fasrv.fanotes.share.SHARE_INK_LEFT_OUT
import ch.fasrv.fanotes.share.ShareHttpRequest
import ch.fasrv.fanotes.share.ShareHttpResponse
import ch.fasrv.fanotes.share.ShareMode
import ch.fasrv.fanotes.share.ShareTransport
import ch.fasrv.fanotes.share.parseShareDirectory
import ch.fasrv.fanotes.share.serializeShareDirectory
import ch.fasrv.fanotes.share.shareCutMessages
import ch.fasrv.fanotes.vault.NoteStore
import ch.fasrv.fanotes.vault.VaultIo
import ch.fasrv.fanotes.vault.shareFilesOf
import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertFalse
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** `X.md` and `X.pdf` share the name `X.famd`: a link never shows the handwriting of the other one. Made-up notes. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class ShareForeignInkTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph

    /** Every upload as `path=text [strokes, text boxes]`. */
    private class Server : ShareTransport {
        val uploads: MutableList<String> = java.util.Collections.synchronizedList(ArrayList<String>())
        override fun exchange(request: ShareHttpRequest): ShareHttpResponse {
            if (request.method == "PUT") {
                val notes = JSONObject(request.body).getJSONArray("notes")
                uploads += (0 until notes.length()).joinToString("; ") { at ->
                    notes.getJSONObject(at).let { "${it.getString("path")}=${it.optString("content").trim()} [${it.optJSONObject("ink")?.optJSONArray("strokes")?.length() ?: 0}, ${it.optJSONArray("textFields")?.length() ?: 0}]" }
                }
            }
            return ShareHttpResponse(200, "{}")
        }
    }

    private val server = Server()
    private val service by lazy { ShareService(app, graph, server, liveDelayMs = 20) }

    private fun file(path: String) = File(graph.defaultRoot, path).also { it.parentFile?.mkdirs() }

    /** A sidecar with one stroke and one text box, which mirrors [text]. [onPdf]: it records the page layout of the PDF it was drawn on. */
    private fun ink(path: String, text: String, payload: String = "", id: String = "", onPdf: Boolean = false) {
        val layout = if (onPdf) "\"pdfLayout\":{\"column\":700,\"top\":24,\"gap\":18,\"border\":1}," else ""
        val line = if (id.isEmpty()) "" else "<!-- fanotes-ink:$id -->\n"
        val json = """{"schema":"fanotes-famd-v1","updatedAt":"2026-12-01T10:00:00.000Z",$payload"ink":{$layout"schemaVersion":1,"title":"H","paperStyle":"lines","sourceWidth":900,"sourceHeight":1273,"createdAt":"2026-12-01T10:00:00.000Z","updatedAt":"2026-12-01T10:00:00.000Z","strokes":[{"baseWidth":4,"color":"#112233","pressureEnabled":true,"points":[{"x":0.2,"y":0.2,"t":1,"pressure":0.5},{"x":0.3,"y":0.2,"t":2,"pressure":0.5}]}]},"worksheets":[],"textFields":[{"id":"feld","page":1,"x":0.2,"y":0.3,"width":0.3,"fontSize":16,"text":"Feld"}]}"""
        file(path).writeText("$line$text\n<!-- fanotes-famd:v1 chars=${json.length} -->\n$json")
    }
    private fun pdf(path: String) = file(path).writeText("%PDF-1.4 made up")

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < end) { shadowOf(Looper.getMainLooper()).idle(); if (until()) return; Thread.sleep(10) }
        assertEquals("timed out: $what", true, until())
    }

    private fun share(path: String, folder: Boolean = false): String {
        val before = server.uploads.size
        service.openDialog(path, folder)
        service.publish(ShareMode.LIVE)
        settle("the link") { service.dialog.value?.created != null || service.dialog.value?.error != null }
        assertEquals(null, service.dialog.value?.error)
        service.closeDialog()
        return server.uploads.toList().drop(before).single()
    }
    private fun messages(root: String) = shareCutMessages(service.shares.value.first { it.rootPath == root })

    @Test
    fun eachOfTwoNotesOfOneNameShowsItsOwnHandwritingOnly() {
        // Made on the PDF.
        file("A/Skript.md").writeText("Getippt\n"); pdf("A/Skript.pdf"); ink("A/Skript.famd", "", onPdf = true)
        assertEquals("A/Skript.md=Getippt [0, 0]", share("A/Skript.md"))
        assertEquals("the PDF keeps it", "A/Skript.pdf= [1, 1]", share("A/Skript.pdf"))
        // Made in the note.
        file("B/Skript.md").writeText("Getippt\n"); pdf("B/Skript.pdf"); ink("B/Skript.famd", "Getippt")
        assertEquals("B/Skript.md=Getippt [1, 1]", share("B/Skript.md"))
        assertEquals("the note keeps it", "B/Skript.pdf= [0, 0]", share("B/Skript.pdf"))
        // In a folder link too.
        assertEquals("A/Skript.md=Getippt [0, 0]", share("A", folder = true))
        assertEquals("B/Skript.md=Getippt [1, 1]", share("B", folder = true))
        // The owner is told where the PDF's stays out.
        assertEquals(listOf(SHARE_INK_LEFT_OUT), messages("A/Skript.md"))
        assertEquals(listOf(SHARE_FOLDER_INK_LEFT_OUT), messages("A"))
        assertEquals(listOf(ch.fasrv.fanotes.vault.SHARE_PDF_ALONE), messages("B/Skript.pdf"))
        for (root in listOf("A/Skript.pdf", "B/Skript.md", "B")) assertEquals("$root is certain", emptyList<String>(), messages(root))
    }

    @Test
    fun inDoubtOnlyTheNoteTakesTheHandwriting() {
        // Nothing says whose it is: the note shows it and its link does; the PDF shows none, and its link says so.
        file("A/Skript.md").writeText("Getippt\n"); pdf("A/Skript.pdf"); ink("A/Skript.famd", "")
        assertEquals("A/Skript.md=Getippt [1, 1]", share("A/Skript.md"))
        assertEquals("A/Skript.pdf= [0, 0]", share("A/Skript.pdf"))
        assertEquals("A/Skript.md=Getippt [1, 1]", share("A", folder = true))
        for (root in listOf("A/Skript.md", "A")) assertEquals(root, emptyList<String>(), messages(root))
        assertEquals(listOf(ch.fasrv.fanotes.vault.SHARE_PDF_ALONE), messages("A/Skript.pdf"))
        // The ink line names the note, though its text has changed since.
        file("C/Skript.md").writeText("<!-- fanotes-ink:abc-1 -->\nNeuer Text\n"); pdf("C/Skript.pdf"); ink("C/Skript.famd", "Alter Text", id = "abc-1")
        assertEquals("C/Skript.md=Neuer Text [1, 1]", share("C/Skript.md"))
        assertEquals(emptyList<String>(), messages("C/Skript.md"))
    }

    @Test
    fun theHintStaysOverARestartAndGoesWhenTheHandwritingIsTheNotesAgain() {
        // Drawn on a PDF that is not here.
        file("B/Skript.md").writeText("Getippt\n"); ink("B/Skript.famd", "", payload = "\"pdfFrame\":2,")
        assertEquals("B/Skript.md=Getippt [0, 0]", share("B/Skript.md"))
        assertEquals("B/Skript.md=Getippt [0, 0]", share("B", folder = true))
        assertEquals(listOf(SHARE_INK_LEFT_OUT), messages("B/Skript.md"))
        assertEquals(listOf(SHARE_FOLDER_INK_LEFT_OUT), messages("B"))
        assertEquals("over a new start of the app", listOf(true, true), parseShareDirectory(serializeShareDirectory(service.shares.value)).map { it.inkLeftOut })
        file("B/Skript.famd").delete(); ink("B/Skript.famd", "Getippt")
        val before = server.uploads.size
        service.noteSaved("B/Skript.md")
        settle("both links") { server.uploads.size >= before + 2 }
        assertEquals(listOf("B/Skript.md=Getippt [1, 1]"), server.uploads.toList().drop(before).distinct())
        settle("no hint") { messages("B/Skript.md").isEmpty() && messages("B").isEmpty() }
    }

    /** A link that showed the wrong handwriting: made before the PDF came, or by an app version from before. */
    @Test
    fun theNextUpdateTakesForeignHandwritingOut() {
        // Nothing in it says that it was made on a PDF, until the PDF's own file arrives with it.
        file("A/Skript.md").writeText("Getippt\n"); ink("A/Skript.famd", "")
        assertEquals("alone, it is the note's", "A/Skript.md=Getippt [1, 1]", share("A/Skript.md"))
        pdf("A/Skript.pdf"); ink("A/Skript.famd", "", onPdf = true)
        // What an older version remembers of it: the text only, as its list of files said.
        val prefs = app.getSharedPreferences("fanotes-share", android.content.Context.MODE_PRIVATE)
        val source = shareContentOf(graph.vault, graph.store, "A/Skript.md", false).let { it.source to it.sourceStamp }
        prefs.edit().putString("directory", serializeShareDirectory(service.shares.value.map { it.copy(source = source.first, sourceStamp = source.second) })).commit()
        val later = ShareService(app, graph, server, liveDelayMs = 20)
        val before = server.uploads.size
        later.noteSaved("A/Skript.md")
        settle("the update") { server.uploads.size > before }
        assertEquals("A/Skript.md=Getippt [0, 0]", server.uploads.last())
        settle("the hint") { later.shares.value.single().let(::shareCutMessages) == listOf(SHARE_INK_LEFT_OUT) }
    }

    /** A link of a PDF that was sent with handwriting nobody can place any more: the next update drops it, the link and the files stay. */
    @Test
    fun theNextUpdateOfAPdfDropsUnclearHandwriting() {
        pdf("A/Skript.pdf"); ink("A/Skript.famd", "")
        assertEquals("alone, it is the PDF's", "A/Skript.pdf= [1, 1]", share("A/Skript.pdf"))
        val bytes = file("A/Skript.famd").readBytes()
        file("A/Skript.md").writeText("Getippt\n")
        val before = server.uploads.size
        service.noteSaved("A/Skript.pdf")
        settle("the update") { server.uploads.size > before }
        assertEquals("A/Skript.pdf= [0, 0]", server.uploads.last())
        settle("the hint") { messages("A/Skript.pdf") == listOf(ch.fasrv.fanotes.vault.SHARE_PDF_ALONE) }
        assertFalse(service.shares.value.single().stopped)
        assertArrayEquals(bytes, file("A/Skript.famd").readBytes())
    }

    /** Handwriting made on a PDF arrived before it: it is not the note's, also while nothing tells of the PDF (11.3 step 9). */
    @Test
    fun handwritingThatArrivedBeforeItsPdfIsNotSentWithTheNote() {
        file("A/Skript.md").writeText("Getippt\n"); ink("A/Skript.famd", "", onPdf = true)
        assertEquals("A/Skript.md=Getippt [0, 0]", share("A/Skript.md"))
    }

    /** The proof and the upload ask the same function, and the note is read from no file it does not name. */
    @Test
    fun theUploadReadsExactlyTheFilesTheListNames() {
        file("A/Skript.md").writeText("Getippt\n"); pdf("A/Skript.pdf"); ink("A/Skript.famd", "", onPdf = true)
        file("B/Skript.md").writeText("Getippt\n"); ink("B/Skript.famd", "Getippt")
        val folder = graph.vault
        for (main in listOf("A/Skript.md", "A/Skript.pdf", "B/Skript.md")) {
            val read = java.util.concurrent.ConcurrentSkipListSet<String>()
            // Only the reader of the note: whose the handwriting is, is asked before.
            val watched = object : VaultIo by folder {
                override fun read(path: String): ByteArray? { read += path; return folder.read(path) }
            }
            val note = shareNotesOf(folder, NoteStore(watched), main, false).single()
            val named = shareFilesOf(folder, main).files.values
            assertEquals(main, named.any { it.endsWith(".famd") }, note.ink != null)
            assertEquals(main, named.filter { !it.endsWith(".pdf") }.toSet(), read.filter { it.startsWith(main.substringBeforeLast('.')) && !it.endsWith(".pdf") }.toSet())
        }
    }

    private fun nothingSent(what: String, vault: VaultIo, reader: VaultIo, main: String) =
        assertEquals(what, null, runCatching { shareNotesOf(vault, NoteStore(reader), main, false) }.getOrNull())

    /** The handwriting changes hands while the upload reads it: nothing goes out, the server keeps the last version. */
    @Test
    fun handwritingThatChangesHandsWhileItIsReadIsNotSent() {
        val folder = graph.vault
        file("A/Skript.md").writeText("Getippt\n"); pdf("A/Skript.pdf"); ink("A/Skript.famd", "Getippt")
        nothingSent("another one's", folder, object : VaultIo by folder {
            override fun read(path: String): ByteArray? {
                if (path == "A/Skript.famd") ink("A/Skript.famd", "", onPdf = true)
                return folder.read(path)
            }
        }, "A/Skript.md")
        // The PDF's handwriting comes only while the text, which has none, is read.
        file("B/Skript.md").writeText("Getippt\n"); pdf("B/Skript.pdf")
        nothingSent("it came meanwhile", folder, object : VaultIo by folder {
            override fun size(path: String): Long {
                if (path == "B/Skript.famd") ink("B/Skript.famd", "", onPdf = true)
                return folder.size(path)
            }
        }, "B/Skript.md")
        assertTrue("it came", file("B/Skript.famd").exists())
        // The PDF itself comes meanwhile.
        file("C/Skript.md").writeText("Getippt\n"); ink("C/Skript.famd", "")
        nothingSent("the PDF came", folder, object : VaultIo by folder {
            override fun read(path: String): ByteArray? { if (path == "C/Skript.famd") pdf("C/Skript.pdf"); return folder.read(path) }
        }, "C/Skript.md")
    }

    /** What cannot be read decides nothing: neither of the two is sent, the server keeps the last version. */
    @Test
    fun nothingIsSentWhileAFileOfTheNameCannotBeRead() {
        val folder = graph.vault
        file("A/Skript.md").writeText("Getippt\n"); pdf("A/Skript.pdf"); ink("A/Skript.famd", "Getippt")
        val noInk = object : VaultIo by folder { override fun read(path: String) = if (path == "A/Skript.famd") null else folder.read(path) }
        val noList = object : VaultIo by folder { override fun list(directory: String) = throw java.io.IOException("gone") }
        for (io in listOf(noInk, noList)) {
            nothingSent("the note", io, folder, "A/Skript.md")
            nothingSent("the PDF", io, folder, "A/Skript.pdf")
            assertEquals("in a folder", null, runCatching { shareNotesOf(io, NoteStore(folder), "A", true) }.getOrNull())
        }
        assertEquals("else it goes", 1, shareNotesOf(folder, NoteStore(folder), "A", true).size)
    }

    /** `X.pdf` became an archive and `X.md` is still loose: the drawing of the PDF that lies loose stays out of the note's links. */
    @Test
    fun theDrawingOfAConvertedPdfStaysOutOfTheNotesLink() {
        file("A/Skript.md").writeText("Getippt\n"); ink("A/Skript.famd", "")
        file("A/Skript (PDF).fanote").writeBytes(ch.fasrv.fanotes.vault.newPdfFanote("Skript", "%PDF-1.4 made up".toByteArray(), ch.fasrv.fanotes.fanote.FanoteGenerator("Test", "1", "android"), "2026-01-01T00:00:00.000Z"))
        assertEquals("A/Skript.md=Getippt [0, 0]", share("A/Skript.md"))
        assertEquals(listOf(SHARE_INK_LEFT_OUT), messages("A/Skript.md"))
    }

    @Test
    fun anArchiveIsSharedWithoutALooseFamdOfItsName() {
        for (withPdf in listOf(false, true)) {
            val at = if (withPdf) "A" else "B"
            file("$at/Skript.fanote").writeBytes(ch.fasrv.fanotes.vault.newMarkdownFanote("Skript", "Getippt\n".toByteArray(), ch.fasrv.fanotes.fanote.FanoteGenerator("Test", "1", "android"), "2026-01-01T00:00:00.000Z"))
            if (withPdf) pdf("$at/Skript.pdf")
            ink("$at/Skript.famd", "")
            assertEquals("$at/Skript.md=Getippt [0, 0]", share("$at/Skript.fanote"))
        }
    }

    /** Damaged handwriting: the link keeps the last good version, and the owner hears why nothing goes out. */
    @Test
    fun damagedHandwritingKeepsTheLastGoodVersion() {
        file("A/Skript.md").writeText("Getippt\n"); pdf("A/Skript.pdf"); ink("A/Skript.famd", "", onPdf = true)
        pdf("B/Allein.pdf"); ink("B/Allein.famd", "", onPdf = true)
        val roots = listOf("A/Skript.md", "A/Skript.pdf", "B/Allein.pdf")
        for (root in roots) share(root)
        val good = server.uploads.size
        for (path in listOf("A/Skript.famd", "B/Allein.famd")) file(path).let { it.writeText(it.readText().dropLast(40)) }
        for (root in roots) service.noteSaved(root)
        settle("each link says that it is not updated") { service.shares.value.all { it.notUpdated } }
        assertEquals("nothing went out", good, server.uploads.size)
        for (root in roots) {
            service.openDialog(root, false)
            service.publish(ShareMode.LIVE)
            settle("the reason") { service.dialog.value?.error != null }
            assertEquals("„${root.substringAfterLast('/')}“ konnte nicht gelesen werden. Es wurde nichts gesendet.", service.dialog.value?.error)
            service.closeDialog()
        }
        assertEquals("nothing went out", good, server.uploads.size)
    }

    /** What the sync has announced and not written yet, as the engine keeps it. */
    private fun announce(vararg paths: String) {
        @Suppress("UNCHECKED_CAST")
        val waiting = ch.fasrv.fanotes.sync.SyncEngine::class.java.getDeclaredField("waitingPaths").apply { isAccessible = true }.get(graph.engine) as MutableMap<String, String>
        waiting.clear()
        paths.forEachIndexed { at, path -> waiting["id-$at"] = path }
    }

    /** A PDF the sync has only announced counts: a note that claims handwriting made on it does not send it (11.3 step 3). */
    @Test
    fun handwritingOfAnAnnouncedPdfIsNotSentWithTheNoteThatClaimsIt() {
        file("A/Skript.md").writeText("<!-- fanotes-ink:abc-1 -->\nGetippt\n"); ink("A/Skript.famd", "Getippt", id = "abc-1", onPdf = true)
        assertEquals("no PDF: it is the note's", "A/Skript.md=Getippt [1, 1]", share("A/Skript.md"))
        announce("A/Skript.pdf")
        val good = server.uploads.size
        service.noteSaved("A/Skript.md")
        settle("the link says that it is not updated") { service.shares.value.all { it.notUpdated } }
        service.openDialog("A", true)
        service.publish(ShareMode.LIVE)
        settle("nor in a folder") { service.dialog.value?.error != null }
        service.closeDialog()
        assertEquals("nothing went out", good, server.uploads.size)
        announce()
        file("A/Skript.md").appendText("Mehr\n")
        service.noteSaved("A/Skript.md")
        settle("the update") { server.uploads.size > good }
        assertEquals("A/Skript.md=Getippt\nMehr [1, 1]", server.uploads.last())
    }

    /** The store and the conversion of the tablet know it as well. */
    @Test
    fun aRenameBeforeTheAnnouncedPdfIsHereKeepsACopyOfTheHandwriting() {
        for (coming in listOf(false, true)) {
            val at = if (coming) "A" else "B"
            file("$at/Skript.md").writeText("Getippt\n"); ink("$at/Skript.famd", "")
            if (coming) announce("$at/Skript.pdf")
            graph.store.rename("$at/Skript.md", "Anders")
            assertEquals("the note takes it: $at", true, file("$at/Anders.famd").exists())
            assertEquals("a copy for the PDF: $at", if (coming) 1 else 0, File(graph.defaultRoot, at).list()!!.count { "(Konflikt " in it })
        }
    }
}

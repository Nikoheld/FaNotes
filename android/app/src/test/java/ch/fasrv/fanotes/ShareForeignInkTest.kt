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

    /** A sidecar with one stroke and one text box, which mirrors [text]. */
    private fun ink(path: String, text: String, payload: String = "", id: String = "") {
        val line = if (id.isEmpty()) "" else "<!-- fanotes-ink:$id -->\n"
        val json = """{"schema":"fanotes-famd-v1","updatedAt":"2026-12-01T10:00:00.000Z",$payload"ink":{"schemaVersion":1,"title":"H","paperStyle":"lines","sourceWidth":900,"sourceHeight":1273,"createdAt":"2026-12-01T10:00:00.000Z","updatedAt":"2026-12-01T10:00:00.000Z","strokes":[{"baseWidth":4,"color":"#112233","pressureEnabled":true,"points":[{"x":0.2,"y":0.2,"t":1,"pressure":0.5},{"x":0.3,"y":0.2,"t":2,"pressure":0.5}]}]},"worksheets":[],"textFields":[{"id":"feld","page":1,"x":0.2,"y":0.3,"width":0.3,"fontSize":16,"text":"Feld"}]}"""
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
        file("A/Skript.md").writeText("Getippt\n"); pdf("A/Skript.pdf"); ink("A/Skript.famd", "")
        assertEquals("A/Skript.md=Getippt [0, 0]", share("A/Skript.md"))
        assertEquals("the PDF keeps it", "A/Skript.pdf= [1, 1]", share("A/Skript.pdf"))
        // Made in the note.
        file("B/Skript.md").writeText("Getippt\n"); pdf("B/Skript.pdf"); ink("B/Skript.famd", "Getippt")
        assertEquals("B/Skript.md=Getippt [1, 1]", share("B/Skript.md"))
        assertEquals("the note keeps it", "B/Skript.pdf= [0, 0]", share("B/Skript.pdf"))
        for (root in listOf("A/Skript.md", "A/Skript.pdf", "B/Skript.md", "B/Skript.pdf")) assertEquals("$root is certain", emptyList<String>(), messages(root))
        // In a folder link too.
        assertEquals("A/Skript.md=Getippt [0, 0]", share("A", folder = true))
    }

    @Test
    fun handwritingThatMayBeAnotherNotesStaysOutAndTheOwnerIsTold() {
        // The ink line names it, the text has changed since.
        file("A/Skript.md").writeText("<!-- fanotes-ink:abc-1 -->\nNeuer Text\n"); pdf("A/Skript.pdf"); ink("A/Skript.famd", "Alter Text", id = "abc-1")
        assertEquals("A/Skript.md=Neuer Text [0, 0]", share("A/Skript.md"))
        assertEquals("A/Skript.pdf= [0, 0]", share("A/Skript.pdf"))
        // Drawn on a PDF that is not here.
        file("B/Skript.md").writeText("Getippt\n"); ink("B/Skript.famd", "", payload = "\"pdfFrame\":2,")
        assertEquals("B/Skript.md=Getippt [0, 0]", share("B/Skript.md"))
        for (root in listOf("A/Skript.md", "A/Skript.pdf", "B/Skript.md")) assertEquals(root, listOf(SHARE_INK_LEFT_OUT), messages(root))
        assertEquals("B/Skript.md=Getippt [0, 0]", share("B", folder = true))
        assertEquals(listOf(SHARE_FOLDER_INK_LEFT_OUT), messages("B"))
        assertEquals("over a new start of the app", service.shares.value.map { it.inkLeftOut }, parseShareDirectory(serializeShareDirectory(service.shares.value)).map { it.inkLeftOut })
        // Certain again: the next update shows it, and the hint goes.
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
        file("A/Skript.md").writeText("Getippt\n"); ink("A/Skript.famd", "")
        assertEquals("alone, it is the note's", "A/Skript.md=Getippt [1, 1]", share("A/Skript.md"))
        pdf("A/Skript.pdf")
        // What an older version remembers of it: the text only, as its list of files said.
        val prefs = app.getSharedPreferences("fanotes-share", android.content.Context.MODE_PRIVATE)
        val source = shareContentOf(graph.vault, graph.store, "A/Skript.md", false).let { it.source to it.sourceStamp }
        prefs.edit().putString("directory", serializeShareDirectory(service.shares.value.map { it.copy(source = source.first, sourceStamp = source.second) })).commit()
        val later = ShareService(app, graph, server, liveDelayMs = 20)
        val before = server.uploads.size
        later.noteSaved("A/Skript.md")
        settle("the update") { server.uploads.size > before }
        assertEquals("A/Skript.md=Getippt [0, 0]", server.uploads.last())
    }

    /** The proof and the upload ask the same function, and no file it does not name is read for the note. */
    @Test
    fun theUploadReadsExactlyTheFilesTheListNames() {
        file("A/Skript.md").writeText("Getippt\n"); pdf("A/Skript.pdf"); ink("A/Skript.famd", "")
        file("B/Skript.md").writeText("Getippt\n"); ink("B/Skript.famd", "Getippt")
        for (main in listOf("A/Skript.md", "A/Skript.pdf", "B/Skript.md")) {
            val read = java.util.concurrent.ConcurrentSkipListSet<String>()
            val folder = graph.vault
            val watched = object : VaultIo by folder {
                override fun read(path: String): ByteArray? { read += path; return folder.read(path) }
            }
            val note = shareNotesOf(watched, NoteStore(watched), main, false).single()
            val named = shareFilesOf(folder, main)
            assertEquals(main, named.withInk, note.ink != null)
            assertEquals(main, named.files.values.filter { !it.endsWith(".pdf") }.toSet(), read.filter { it.startsWith(main.substringBeforeLast('.')) && !it.endsWith(".pdf") }.toSet())
        }
    }

    /** The handwriting changes hands while the upload reads it: nothing goes out, the server keeps the last version. */
    @Test
    fun handwritingThatChangesHandsWhileItIsReadIsNotSent() {
        file("A/Skript.md").writeText("Getippt\n"); pdf("A/Skript.pdf"); ink("A/Skript.famd", "Getippt")
        val folder = graph.vault
        val swapped = object : VaultIo by folder {
            override fun read(path: String): ByteArray? {
                if (path == "A/Skript.famd") ink("A/Skript.famd", "")
                return folder.read(path)
            }
        }
        assertEquals(emptyList<Any>(), runCatching { shareNotesOf(swapped, NoteStore(swapped), "A/Skript.md", false) }.getOrDefault(emptyList()))
        // The PDF's handwriting comes only while the text, which has none, is read.
        file("B/Skript.md").writeText("Getippt\n"); pdf("B/Skript.pdf")
        val arriving = object : VaultIo by folder {
            override fun size(path: String): Long {
                if (path == "B/Skript.famd") ink("B/Skript.famd", "")
                return folder.size(path)
            }
        }
        assertEquals(emptyList<Any>(), runCatching { shareNotesOf(arriving, NoteStore(arriving), "B/Skript.md", false) }.getOrDefault(emptyList()))
        assertTrue("it came", file("B/Skript.famd").exists())
    }

    /** What cannot be read decides nothing: neither a text beside the PDF nor the folder. */
    @Test
    fun whatCannotBeReadKeepsTheHandwritingOut() {
        file("A/Skript.md").writeText("Getippt\n"); pdf("A/Skript.pdf"); ink("A/Skript.famd", "")
        val folder = graph.vault
        val noText = object : VaultIo by folder {
            override fun readHead(path: String, maxBytes: Int) = if (path == "A/Skript.md") null else folder.readHead(path, maxBytes)
        }
        val noList = object : VaultIo by folder { override fun list(directory: String) = throw java.io.IOException("gone") }
        for (io in listOf(noText, noList)) shareFilesOf(io, "A/Skript.pdf").let { assertEquals(false to true, it.withInk to it.inkLeftOut) }
        shareFilesOf(folder, "A/Skript.pdf").let { assertEquals(true to false, it.withInk to it.inkLeftOut) }
    }
}

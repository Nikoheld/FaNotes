package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.share.ShareHttpRequest
import ch.fasrv.fanotes.share.ShareHttpResponse
import ch.fasrv.fanotes.share.ShareLinkRecord
import ch.fasrv.fanotes.share.ShareMode
import ch.fasrv.fanotes.share.ShareTransport
import ch.fasrv.fanotes.share.serializeShareDirectory
import ch.fasrv.fanotes.vault.FANOTE_ALIASES_PATH
import ch.fasrv.fanotes.vault.NoteStore
import ch.fasrv.fanotes.vault.VaultIo
import ch.fasrv.fanotes.vault.newMarkdownFanote
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File

/**
 * Links that cannot name their note by identity: a link made on an archive before identities, and a folder, which is a
 * path. Both go on only while what is here is what the link's page shows.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class ShareBetaTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph
    private val generator = FanoteGenerator("FaNotes", "2026.12.3", "linux")

    private class Server : ShareTransport {
        val uploads: MutableList<String> = java.util.Collections.synchronizedList(ArrayList<String>())
        @Volatile var down = false
        private val pages = java.util.concurrent.ConcurrentHashMap<String, String>()

        override fun exchange(request: ShareHttpRequest): ShareHttpResponse {
            if (down) return ShareHttpResponse(503, "")
            if (request.method == "GET") return pages[request.url]?.let { ShareHttpResponse(200, it) } ?: ShareHttpResponse(404, "")
            if (request.method != "PUT") return ShareHttpResponse(200, "{}")
            pages[request.url] = request.body
            val notes = JSONObject(request.body).getJSONArray("notes")
            uploads += (0 until notes.length()).joinToString("; ") { at ->
                notes.getJSONObject(at).let { it.getString("path") + "=" + it.optString("content").trim().replace("\n", "/") }
            }
            return ShareHttpResponse(200, "{}")
        }
    }

    private val server = Server()
    private var made: ShareService? = null
    private val service: ShareService get() = made ?: ShareService(app, graph, server, liveDelayMs = 20).also { made = it }
    private val record get() = service.shares.value.single()

    @Before
    fun archives() {
        graph.writeDesk(graph.readDesk() + ("fanote-format" to "on"))
        graph.newNotesAsArchives = { true }
        check(graph.shares.shares.value.isEmpty())
    }

    private fun file(path: String) = File(graph.defaultRoot, path).also { it.parentFile?.mkdirs() }

    private fun converted(path: String, text: String, created: String = "2020-01-01T08:00:00.000Z") =
        file(path).writeBytes(newMarkdownFanote("t", "$text\n".toByteArray(), generator, created))

    private fun settle(until: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < end && !until()) {
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
        assertTrue(until())
    }

    private fun shareLive(path: String, folder: Boolean = false) {
        service.openDialog(path, folder)
        service.publish(ShareMode.LIVE)
        settle { service.dialog.value?.created != null || service.dialog.value?.error != null }
        assertEquals(null, service.dialog.value?.error)
        service.closeDialog()
    }

    private fun saved(path: String): List<String> {
        val before = server.uploads.size
        service.noteSaved(path)
        Thread.sleep(700)
        shadowOf(Looper.getMainLooper()).idle()
        return server.uploads.toList().drop(before)
    }

    private fun nothingFrom(path: String) {
        assertEquals(path, emptyList<String>(), saved(path))
        settle { record.notUpdated }
    }

    /** The app starts again with the stored records as [change] makes them; [before]: as a version before wrote them. */
    private fun restart(before: Boolean = true, change: (ShareLinkRecord) -> ShareLinkRecord = { it }) {
        val directory = JSONObject(serializeShareDirectory(service.shares.value.map(change)))
        val stored = directory.getJSONArray("shares")
        if (before) for (at in 0 until stored.length()) stored.getJSONObject(at).apply { listOf("held", "lostAt", "lostLeft", "gone", "shrunk", "candidate", "unrecognised").forEach(::remove) }
        app.getSharedPreferences("fanotes-share", android.content.Context.MODE_PRIVATE).edit().putString("directory", directory.toString()).commit()
        made = null
        service
        Thread.sleep(500)
        shadowOf(Looper.getMainLooper()).idle()
    }

    /** A link a released version made on the archive itself: it has no identity. */
    private fun fromRelease(record: ShareLinkRecord) = record.copy(identity = "", vault = "")

    private fun sharedArchive(text: String = "SHARED") {
        converted("Q/Plan.fanote", text)
        shareLive("Q/Plan.fanote")
    }

    private fun another(text: String, created: String = "2024-01-01T08:00:00.000Z") {
        assertTrue(file("Q/Plan.fanote").renameTo(file("Q/Mein Plan.fanote")))
        converted("Q/Tagebuch.fanote", text, created)
        assertTrue(file("Q/Tagebuch.fanote").renameTo(file("Q/Plan.fanote")))
    }

    // ---- a link made on an archive, without an identity ----

    @Test
    fun anOlderNoteRenamedToThePathOfALinkWithoutIdentityNeverGoesOut() {
        sharedArchive()
        another("PRIVATE OLDER NOTE")
        restart(change = ::fromRelease)
        nothingFrom("Q/Plan.fanote")
        assertEquals("", record.identity)
    }

    @Test
    fun aBlankOrTitleOnlyPageIsNoProofForALinkWithoutIdentity() {
        sharedArchive("# Plan")
        another("# Plan")
        restart(change = ::fromRelease)
        nothingFrom("Q/Plan.fanote")
        assertEquals("", record.identity)
    }

    @Test
    fun aLinkWithoutIdentityTakesItsOwnNoteAndKeepsIt() {
        sharedArchive("SHARED\nmore")
        restart(change = ::fromRelease)
        service.checkLinks()
        settle { record.identity == "2020-01-01T08:00:00.000Z" }
        converted("Q/Plan.fanote", "SHARED, edited")
        assertEquals(listOf("Q/Plan.md=SHARED, edited"), saved("Q/Plan.fanote"))
    }

    @Test
    fun whileThePageCannotBeReadNothingGoesOutAndItIsTriedAgain() {
        sharedArchive()
        server.down = true
        restart(change = ::fromRelease)
        nothingFrom("Q/Plan.fanote")
        assertEquals("", record.identity)
        server.down = false
        assertEquals(listOf("Q/Plan.md=SHARED"), saved("Q/Plan.fanote"))
        settle { !record.notUpdated && record.identity == "2020-01-01T08:00:00.000Z" }
    }

    @Test
    fun anEditMadeWhileThePageCouldNotBeReadStillGoesOut() {
        sharedArchive()
        server.down = true
        restart(change = ::fromRelease)
        nothingFrom("Q/Plan.fanote")
        converted("Q/Plan.fanote", "SHARED, edited offline")
        server.down = false
        assertEquals(listOf("Q/Plan.md=SHARED, edited offline"), saved("Q/Plan.fanote"))
    }

    @Test
    fun theOwnersYesTakesTheNoteThatIsThereNow() {
        sharedArchive()
        another("PRIVATE")
        nothingFrom("Q/Plan.fanote")
        settle { record.unrecognised }
        restart(before = false)
        assertTrue(record.unrecognised)
        assertEquals(ShareResume.Sent, resumed())
        assertEquals("Q/Plan.md=PRIVATE", server.uploads.last())
        assertEquals("2024-01-01T08:00:00.000Z", record.identity)
        assertTrue(!record.unrecognised && !record.notUpdated)
        converted("Q/Plan.fanote", "PRIVATE, more", created = "2024-01-01T08:00:00.000Z")
        assertEquals(listOf("Q/Plan.md=PRIVATE, more"), saved("Q/Plan.fanote"))
    }

    /** A link on a file whose note now lives in another one: the question names that file, not the path of the link. */
    @Test
    fun theQuestionNamesTheFileThatWouldGoOutAndAYesSendsOnlyThat() {
        file("P/Plan.md").writeText("SHARED\n")
        converted("P/Plan.fanote", "ANOTHER NOTE", created = "2023-01-01T08:00:00.000Z")
        shareLive("P/Plan.md")
        assertTrue(file("P/Plan.md").delete())
        converted("P/Plan (2).fanote", "SHARED")
        file(FANOTE_ALIASES_PATH).writeText("""{"v":1,"aliases":{"P/Plan.md":"P/Plan (2).fanote"}}""")
        assertEquals(listOf("P/Plan.md=SHARED"), saved("P/Plan (2).fanote"))
        converted("P/Plan (2).fanote", "# Tagebuch\nPRIVATE", created = "2024-01-01T08:00:00.000Z")
        nothingFrom("P/Plan (2).fanote")
        settle { record.unrecognised }
        val offer = (offered() as ShareResume.Ask).offer
        assertEquals("P/Plan (2).fanote", offer.path)
        assertEquals("Tagebuch", offer.firstLine)
        // Another note takes that file while the question is open, one that starts the same way.
        converted("P/Plan (2).fanote", "# Tagebuch\nALSO PRIVATE", created = "2025-01-01T08:00:00.000Z")
        val sent = server.uploads.size
        val again = answer { service.resume(offer, it) } as ShareResume.Ask
        assertTrue(again.changed)
        assertEquals(sent, server.uploads.size)
        assertEquals(ShareResume.Sent, answer { service.resume(again.offer, it) })
        assertEquals("P/Plan.md=# Tagebuch/ALSO PRIVATE", server.uploads.last())
    }

    private fun answer(ask: ((ShareResume) -> Unit) -> Unit): ShareResume {
        var result: ShareResume? = null
        ask { result = it }
        settle { result != null }
        return result!!
    }

    private fun offered() = answer { service.offer(record.id, it) }

    /** Asks and says yes; or what the asking said instead. */
    private fun resumed(): ShareResume = offered().let { found ->
        if (found is ShareResume.Ask) answer { service.resume(found.offer, it) } else found
    }

    // ---- one opened archive ----

    @Test
    fun anArchiveSwappedWhileItIsReadNeverMixesTextAndProof() {
        file("Q5/Plan.md").writeText("SHARED\n")
        shareLive("Q5/Plan.md")
        val shared = record
        file("Q5/Plan.md").delete()
        converted("Q5/Echt.fanote", "SHARED")
        converted("Q5/Plan.fanote", "PRIVATE", created = "2024-01-01T08:00:00.000Z")
        file(FANOTE_ALIASES_PATH).writeText("""{"v":1,"aliases":{"Q5/Plan.md":"Q5/Plan.fanote"}}""")
        val records = listOf(
            "proof" to shared.copy(identity = "", archive = "", otherArchive = ""),
            "identity" to shared.copy(identity = "2020-01-01T08:00:00.000Z", archive = "Q5/Plan.fanote", otherArchive = "", source = ""),
        )
        val base = graph.vault
        for ((kind, held) in records) {
            for (first in 0..7) {
                var opens = 0
                // The path gives the other note for the first opens and the shared one after that.
                val swapping = object : VaultIo by base {
                    override fun openSource(path: String) =
                        base.openSource(if (path == "Q5/Plan.fanote" && ++opens > first) "Q5/Echt.fanote" else path)
                }
                val content = runCatching { shareContentOf(swapping, NoteStore(swapping), "Q5/Plan.md", false, held) }.getOrNull()
                val sent = content?.notes.orEmpty().map { it.content.trim() }
                assertTrue("$kind, other note for $first opens: $sent", "PRIVATE" !in sent)
            }
        }
    }

    // ---- folder links ----

    private fun folderNote(path: String, text: String, created: String) {
        if (path.endsWith(".fanote")) converted(path, text, created) else file(path).writeText("$text\n")
    }

    private fun sharedFolder() {
        folderNote("Bio/Eins.fanote", "# Eins\nZelle", "2020-01-01T08:00:00.000Z")
        folderNote("Bio/Zwei.md", "# Zwei\nKern", "")
        folderNote("Bio/Drei.fanote", "# Drei\nWand", "2020-01-03T08:00:00.000Z")
        shareLive("Bio", folder = true)
    }

    private fun anotherFolderTakesTheName() {
        assertTrue(file("Bio").renameTo(file("Bio 2025")))
        folderNote("Bio/Tagebuch.md", "PRIVATE", "")
        folderNote("Bio/Eins.fanote", "PRIVATE TOO", "2024-01-01T08:00:00.000Z")
    }

    @Test
    fun aNewFolderUnderTheOldNameNeverGoesOut() {
        sharedFolder()
        anotherFolderTakesTheName()
        nothingFrom("Bio/Tagebuch.md")
        restart(before = false)
        nothingFrom("Bio/Eins.fanote")
        // And the folder it was, back under its name, goes on.
        assertTrue(file("Bio").deleteRecursively() && file("Bio 2025").renameTo(file("Bio")))
        assertEquals(1, saved("Bio/Zwei.md").size)
        settle { !record.notUpdated }
    }

    /** A link from before remembers nothing: its folder is taken as it is, unless it was seen to be gone. */
    @Test
    fun aLinkFromBeforeWhoseFolderWasGoneNeedsItsPageForTheNextOne() {
        sharedFolder()
        assertTrue(file("Bio").renameTo(file("Bio 2025")))
        restart()
        service.checkLinks()
        settle { record.folder.gone }
        folderNote("Bio/Tagebuch.md", "PRIVATE", "")
        nothingFrom("Bio/Tagebuch.md")
    }
}

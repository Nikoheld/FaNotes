package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.share.ShareHttpRequest
import ch.fasrv.fanotes.share.ShareHttpResponse
import ch.fasrv.fanotes.share.ShareMode
import ch.fasrv.fanotes.share.ShareTransport
import ch.fasrv.fanotes.share.serializeShareDirectory
import ch.fasrv.fanotes.vault.FANOTE_ALIASES_PATH
import ch.fasrv.fanotes.vault.FanoteMigration
import ch.fasrv.fanotes.vault.MigrationKilled
import ch.fasrv.fanotes.vault.MigrationSyncHooks
import ch.fasrv.fanotes.vault.newMarkdownFanote
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.nio.file.Files

/** A live link means one note, not a path: whatever takes the path later never goes out. And a note goes out whole. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class ShareIdentityTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph
    private val generator = FanoteGenerator("FaNotes", "2026.12.3", "linux")

    private class Server : ShareTransport {
        val uploads: MutableList<String> = java.util.Collections.synchronizedList(ArrayList<String>())
        @Volatile var down = false
        val bodies: MutableList<String> = java.util.Collections.synchronizedList(ArrayList<String>())
        private val pages = java.util.concurrent.ConcurrentHashMap<String, String>()

        private fun page(url: String): ShareHttpResponse =
            if (down) ShareHttpResponse(503, "") else pages[url]?.let { ShareHttpResponse(200, it) } ?: ShareHttpResponse(404, "")

        override fun exchange(request: ShareHttpRequest): ShareHttpResponse {
            // As the server does: a link's page is what was last sent to it.
            if (request.method == "GET") return page(request.url)
            if (request.method != "PUT") return ShareHttpResponse(200, "{}")
            if (down) return ShareHttpResponse(503, "")
            pages[request.url] = request.body
            bodies += request.body
            val notes = JSONObject(request.body).getJSONArray("notes")
            uploads += (0 until notes.length()).joinToString("; ") { at ->
                notes.getJSONObject(at).let { it.getString("path") + "=" + it.optString("content").trim() }
            }
            return ShareHttpResponse(200, "{}")
        }
    }

    private val server = Server()
    private val service by lazy { ShareService(app, graph, server, liveDelayMs = 20) }
    private val record get() = service.shares.value.single()

    @Before
    fun archives() {
        graph.writeDesk(graph.readDesk() + ("fanote-format" to "on"))
        graph.newNotesAsArchives = { true }
        // The app's own share service (real transport) is made while there is no link: saves here never reach it.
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

    private fun publish(path: String, folder: Boolean = false) {
        service.openDialog(path, folder)
        service.publish(ShareMode.LIVE)
        settle { service.dialog.value?.created != null || service.dialog.value?.error != null }
    }

    private fun shareLive(path: String, folder: Boolean = false) {
        publish(path, folder)
        assertEquals(null, service.dialog.value?.error)
        service.closeDialog()
    }

    /** What a save of [path] uploads. */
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

    private fun write(path: String, text: String) {
        val note = graph.store.readNote(path)
        graph.store.save(note, note.document, "$text\n")
        graph.fanoteWorkspace.close(note.path)
    }

    private fun newNote(folder: String, title: String, text: String): String = graph.store.createMarkdown(folder, title).also { write(it, text) }

    private fun migration(hooks: MigrationSyncHooks = object : MigrationSyncHooks {}) = FanoteMigration(
        graph.vault, Files.createTempDirectory("identity-work").toFile(), generator,
        hooks = service.rememberingConversion(graph.vaultId, graph.vault, hooks),
    )

    private fun convert(hooks: MigrationSyncHooks = object : MigrationSyncHooks {}) = assertTrue(migration(hooks).run().finished)

    /** `S/Plan.md`, shared live, then converted here. */
    private fun sharedAndConverted() {
        file("S/Plan.md").writeText("SHARED\n")
        shareLive("S/Plan.md")
        convert()
        assertEquals("S/Plan.fanote", record.archive)
        assertTrue(record.identity.isNotEmpty())
    }

    @Test
    fun aNewNoteUnderTheOldNameAfterARenameNeverGoesOut() {
        sharedAndConverted()
        val moved = graph.store.rename("S/Plan.fanote", "Mein Plan")
        nothingFrom(moved)
        newNote("S", "Plan", "PRIVATE NEW NOTE")
        assertTrue(file("S/Plan.fanote").exists())
        nothingFrom("S/Plan.fanote")
        // The shared note gets its name back, after an edit and two renames it is still the one.
        graph.store.trashEntry("S/Plan.fanote", "identity-1", "2026-12-22T00:00:00.000Z")
        write(moved, "SHARED, edited")
        val back = graph.store.rename(moved, "Plan")
        assertEquals(listOf("S/Plan.md=SHARED, edited"), saved(back))
        settle { !record.notUpdated }
    }

    @Test
    fun aNewNoteUnderTheOldNameAfterADeletionNeverGoesOut() {
        sharedAndConverted()
        graph.store.trashEntry("S/Plan.fanote", "identity-2", "2026-12-22T00:00:00.000Z")
        newNote("S", "Plan", "PRIVATE NEW NOTE")
        nothingFrom("S/Plan.fanote")
    }

    @Test
    fun aLinkMadeOnTheArchiveItselfStaysWithThatNote() {
        converted("S/Plan.fanote", "SHARED")
        shareLive("S/Plan.fanote")
        assertEquals("2020-01-01T08:00:00.000Z", record.identity)
        write("S/Plan.fanote", "SHARED, edited")
        assertEquals(listOf("S/Plan.md=SHARED, edited"), saved("S/Plan.fanote"))
        graph.store.trashEntry("S/Plan.fanote", "identity-3", "2026-12-22T00:00:00.000Z")
        newNote("S", "Plan", "PRIVATE NEW NOTE")
        nothingFrom("S/Plan.fanote")
    }

    @Test
    fun aDuplicateThatTakesTheNameIsAnotherNote() {
        converted("S/Plan.fanote", "SHARED")
        shareLive("S/Plan.fanote")
        val copy = graph.store.duplicateNote("S/Plan.fanote")
        graph.store.rename("S/Plan.fanote", "Alt")
        assertEquals("S/Plan.fanote", graph.store.rename(copy, "Plan"))
        write("S/Plan.fanote", "PRIVATE COPY")
        nothingFrom("S/Plan.fanote")
    }

    @Test
    fun anImportedCopyThatTakesTheNameIsAnotherNote() {
        converted("S/Plan.fanote", "SHARED")
        shareLive("S/Plan.fanote")
        val exported = file("S/Plan.fanote").readBytes()
        graph.store.trashEntry("S/Plan.fanote", "identity-4", "2026-12-22T00:00:00.000Z")
        assertEquals("S/Plan.fanote", graph.store.importFanote("S", "Plan.fanote", exported, asArchive = true))
        nothingFrom("S/Plan.fanote")
    }

    /** Records as the version before wrote them: no identity. */
    @Test
    fun aLinkFromBeforeTakesOnlyANoteThatWasThereWhenItWasMade() {
        converted("S/Plan.fanote", "SHARED")
        shareLive("S/Plan.fanote")
        val old = record.copy(identity = "")
        service.shares.value = listOf(old)
        converted("S/Plan.fanote", "A NOTE MADE LATER", created = "2099-01-01T08:00:00.000Z")
        nothingFrom("S/Plan.fanote")
        assertEquals("", record.identity)
        converted("S/Plan.fanote", "SHARED")
        assertEquals(listOf("S/Plan.md=SHARED"), saved("S/Plan.fanote"))
        settle { record.identity == "2020-01-01T08:00:00.000Z" }
    }

    @Test
    fun aLinkFromBeforeLearnsItsNoteAsSoonAsTheAppStarts() {
        converted("S/Plan.fanote", "SHARED")
        shareLive("S/Plan.fanote")
        val prefs = app.getSharedPreferences("fanotes-share", android.content.Context.MODE_PRIVATE)
        prefs.edit().putString("directory", serializeShareDirectory(listOf(record.copy(identity = "")))).commit()
        val restarted = ShareService(app, graph, server, liveDelayMs = 20)
        settle { restarted.shares.value.single().identity == "2020-01-01T08:00:00.000Z" }
    }

    @Test
    fun aLooseFileUnderTheOldNameBesideTheFollowedArchiveSendsNeither() {
        sharedAndConverted()
        file("S/Plan.md").writeText("SOMETHING ELSE\n")
        nothingFrom("S/Plan.md")
        nothingFrom("S/Plan.fanote")
        convert()
        assertEquals("S/Plan.fanote", record.archive)
        // The other file is a note of its own now: the link finds its note again, and the label goes.
        assertEquals(emptyList<String>(), saved("S/Plan (2).fanote"))
        settle { !record.notUpdated }
        assertEquals(listOf("S/Plan.md=SHARED"), saved("S/Plan.fanote"))
    }

    /** Stopped between the alias and the removal, edited, converted again: the older text never comes back. */
    @Test
    fun aKillBeforeTheRemovalNeverBringsTheOlderTextBack() {
        file("S/Plan.md").writeText("VERSION 1\n")
        shareLive("S/Plan.md")
        val kill = object : MigrationSyncHooks {
            override fun legacyRemoved(legacy: String, archive: String) = throw MigrationKilled()
        }
        assertTrue(runCatching { migration(kill).run() }.exceptionOrNull() is MigrationKilled)
        assertTrue(file("S/Plan.md").exists() && file("S/Plan.fanote").exists())
        assertEquals("", record.archive)
        file("S/Plan.md").writeText("VERSION 2\n")
        server.down = true
        assertEquals(emptyList<String>(), saved("S/Plan.md"))
        server.down = false
        convert()
        convert()
        // The archive of the killed run is known as its own and takes the new text: the older one is in no note any more.
        assertTrue(!file("S/Plan.md").exists() && !file("S/Plan (2).fanote").exists())
        assertEquals("S/Plan.fanote", record.archive)
        assertEquals(listOf("S/Plan.md=VERSION 2"), saved("S/Plan.fanote"))
    }

    @Test
    fun anUploadWhileTheOldFileIsStillThereDoesNotCutTheLinkOff() {
        file("S/Plan.md").writeText("SHARED\n")
        shareLive("S/Plan.md")
        val kill = object : MigrationSyncHooks {
            override fun legacyRemoved(legacy: String, archive: String) = throw MigrationKilled()
        }
        runCatching { migration(kill).run() }
        assertEquals(listOf("S/Plan.md=SHARED"), saved("S/Plan.md"))
        convert()
        assertEquals(listOf("S/Plan.md=SHARED"), saved("S/Plan.fanote"))
    }

    @Test
    fun anArchiveFoundThroughTheAliasIsKeptFromThenOn() {
        file("S/Plan.md").writeText("SHARED\n")
        shareLive("S/Plan.md")
        file("S/Plan.md").delete()
        converted("S/Plan (2).fanote", "SHARED")
        converted("S/Plan (3).fanote", "OTHER", created = "2021-01-01T08:00:00.000Z")
        file(FANOTE_ALIASES_PATH).writeText("""{"v":1,"aliases":{"S/Plan.md":"S/Plan (2).fanote"}}""")
        // Only looked at, nothing uploaded.
        service.checkLinks()
        settle { record.archive == "S/Plan (2).fanote" && record.identity == "2020-01-01T08:00:00.000Z" }
        file(FANOTE_ALIASES_PATH).writeText("""{"v":1,"aliases":{"S/Plan.md":"S/Plan (3).fanote"}}""")
        assertEquals(emptyList<String>(), saved("S/Plan (3).fanote"))
        assertEquals(listOf("S/Plan.md=SHARED"), saved("S/Plan (2).fanote"))
    }

    @Test
    fun aConversionTakenBackGivesTheLinkItsFileAgain() {
        sharedAndConverted()
        migration().revert()
        assertTrue(file("S/Plan.md").exists() && !file("S/Plan.fanote").exists())
        assertEquals("" to "", record.archive to record.identity)
        assertEquals(listOf("S/Plan.md=SHARED"), saved("S/Plan.md"))
    }

    /** `S/Ink.md` with handwriting in its sidecar. */
    private fun inkNote() {
        graph.newNotesAsArchives = { false }
        file("S/Ink.md").writeText("# Ink\n")
        val opened = graph.store.readNote("S/Ink.md")
        val stroke = InkStroke((0 until 20).map { StrokePoint(it / 30.0, it / 40.0, it * 8.0, 0.5, 0.0, 0.0, "pen") }, 2.0, true, "#111111")
        graph.store.save(opened, opened.document.copy(strokes = listOf(stroke)), "# Ink\n")
    }

    @Test
    fun handwritingThatIsNotHereIsNeverSentAsANoteWithoutIt() {
        inkNote()
        file("T/Eins.md").writeText("EINS\n")
        shareLive("S/Ink.md")
        val famd = file("S/Ink.famd").readBytes()
        file("S/Ink.famd").delete()
        nothingFrom("S/Ink.md")
        file("S/Ink.famd").writeText("damaged")
        nothingFrom("S/Ink.md")
        publish("S/Ink.md")
        assertEquals("„Ink.md“ konnte nicht gelesen werden. Es wurde nichts gesendet.", service.dialog.value?.error)
        // A folder link holds all of its notes, so it keeps its last version as a whole.
        publish("S", folder = true)
        assertNotNull(service.dialog.value?.error)
        file("S/Ink.famd").writeBytes(famd)
        assertEquals(listOf("S/Ink.md=# Ink"), saved("S/Ink.md"))
    }

    /** What another device does and sync brings: converted, with the alias, and no link of this device hears of it. */
    private fun convertElsewhere() = assertTrue(FanoteMigration(graph.vault, Files.createTempDirectory("elsewhere").toFile(), generator).run().finished)

    private fun alias(old: String, to: String) = file(FANOTE_ALIASES_PATH).writeText("""{"v":1,"aliases":{"$old":"$to"}}""")

    /** The record as the version before wrote it. */
    private fun fromBefore() {
        service.shares.value = listOf(record.copy(identity = "", source = "", sourceStamp = ""))
    }

    /** `S/Plan.md` shared live; another device converts it, renames it and makes a new "Plan" before one sync. */
    private fun sharedThenRenamedElsewhere(text: String = "SHARED") {
        file("S/Plan.md").writeText("$text\n")
        shareLive("S/Plan.md")
        file("S/Plan.md").delete()
        converted("S/Mein Plan.fanote", text)
    }

    private fun takeTheName(text: String) {
        newNote("S", "Plan", text)
        alias("S/Plan.md", "S/Plan.fanote")
    }

    @Test
    fun aNewNoteThatArrivesUnderTheAliasNeverGoesOut() {
        sharedThenRenamedElsewhere()
        takeTheName("PRIVATE NEW NOTE")
        nothingFrom("S/Plan.fanote")
        assertEquals("", record.archive)
    }

    @Test
    fun aLinkFromBeforeAdoptsNothingByItsName() {
        sharedThenRenamedElsewhere()
        takeTheName("PRIVATE NEW NOTE")
        fromBefore()
        nothingFrom("S/Plan.fanote")
        assertEquals("", record.archive)
    }

    @Test
    fun anOlderNoteRenamedToTheNameNeverGoesOut() {
        sharedThenRenamedElsewhere()
        converted("S/Tagebuch.fanote", "PRIVATE OLDER NOTE", created = "2024-01-01T08:00:00.000Z")
        graph.store.rename("S/Tagebuch.fanote", "Plan")
        alias("S/Plan.md", "S/Plan.fanote")
        nothingFrom("S/Plan.fanote")
    }

    @Test
    fun theFirstOfTwoNotesWithOneNameNeverGoesOut() {
        converted("S/Plan (2).fanote", "FIRST NOTE")
        alias("S/Plan.md", "S/Plan (2).fanote")
        file("S/Plan.md").writeText("SECOND, SHARED\n")
        shareLive("S/Plan.md")
        // From before: no archive of the old name was noted, and the app looks while the file is there.
        service.shares.value = listOf(record.copy(otherArchive = "", source = "", sourceStamp = ""))
        service.checkLinks()
        Thread.sleep(700)
        file("S/Plan.md").delete()
        nothingFrom("S/Plan (2).fanote")
    }

    /** The case a date cannot decide: the archive is as old as the last edit, long after the link was made. */
    @Test
    fun aNoteEditedLaterAndConvertedElsewhereKeepsItsLink() {
        file("S/Plan.md").writeText("SHARED\n")
        shareLive("S/Plan.md")
        file("S/Plan.md").writeText("EDITED AN HOUR LATER\n")
        file("S/Plan.md").setLastModified(System.currentTimeMillis() + 3_600_000)
        assertEquals(listOf("S/Plan.md=EDITED AN HOUR LATER"), saved("S/Plan.md"))
        assertTrue(record.source.isNotEmpty())
        convertElsewhere()
        assertEquals(listOf("S/Plan.md=EDITED AN HOUR LATER"), saved("S/Plan.fanote"))
        assertEquals("S/Plan.fanote", record.archive)
        // From then on it is the identity: the note may change.
        write("S/Plan.fanote", "AND ONCE MORE")
        assertEquals(listOf("S/Plan.md=AND ONCE MORE"), saved("S/Plan.fanote"))
        assertTrue(server.bodies.none { record.source in it || "sourceStamp" in it })
    }

    @Test
    fun convertedWhileTheAppWasClosed() {
        file("S/Plan.md").writeText("SHARED\n")
        shareLive("S/Plan.md")
        file("T/Zettel.md").writeText("SHARED TOO\n")
        shareLive("T/Zettel.md")
        // Closed: nothing of this service looks. The second file changes on the way, so its bytes prove nothing.
        file("T/Zettel.md").writeText("CHANGED ELSEWHERE, NEVER SEEN HERE\n")
        convertElsewhere()
        val restarted = ShareService(app, graph, server, liveDelayMs = 20)
        fun of(root: String) = restarted.shares.value.single { it.rootPath == root }
        settle { of("S/Plan.md").identity.isNotEmpty() && of("T/Zettel.md").notUpdated }
        assertEquals("S/Plan.fanote", of("S/Plan.md").archive)
        assertEquals("", of("T/Zettel.md").archive)
    }

    @Test
    fun aBlankOrTitleOnlyNoteProvesNothing() {
        sharedThenRenamedElsewhere("# Plan")
        assertEquals("", record.source)
        // The new "Plan" begins with the very same bytes.
        converted("S/Plan.fanote", "# Plan")
        alias("S/Plan.md", "S/Plan.fanote")
        nothingFrom("S/Plan.fanote")
    }

    /** Stopped after the old file is gone, before the links hear of it. */
    private fun killedAfterTheDelete() {
        val base = graph.vault
        val killing = object : ch.fasrv.fanotes.vault.VaultIo by base {
            override fun delete(path: String) {
                base.delete(path)
                if (path == "S/Plan.md") throw MigrationKilled()
            }
        }
        val run = FanoteMigration(
            killing, Files.createTempDirectory("identity-work").toFile(), generator,
            hooks = service.rememberingConversion(graph.vaultId, graph.vault, object : MigrationSyncHooks {}),
        )
        assertTrue(runCatching { run.run() }.exceptionOrNull() is MigrationKilled)
        assertEquals("", record.archive)
    }

    @Test
    fun aKillAfterTheRemovalStillFindsTheNote() {
        file("S/Plan.md").writeText("SHARED\n")
        shareLive("S/Plan.md")
        killedAfterTheDelete()
        assertEquals(listOf("S/Plan.md=SHARED"), saved("S/Plan.fanote"))
        assertEquals("S/Plan.fanote", record.archive)
    }

    @Test
    fun aKillAfterTheRemovalAndThenANewNoteOfTheNameSendsNothing() {
        file("S/Plan.md").writeText("SHARED\n")
        shareLive("S/Plan.md")
        killedAfterTheDelete()
        convert()
        graph.store.rename("S/Plan.fanote", "Mein Plan")
        newNote("S", "Plan", "PRIVATE NEW NOTE")
        nothingFrom("S/Plan.fanote")
    }

    @Test
    fun aNoteThatDoesNotAnswerForAWhileKeepsItsProof() {
        file("S/Plan.md").writeText("SHARED\n")
        shareLive("S/Plan.md")
        val proof = record.source
        assertTrue(proof.isNotEmpty())
        // A drive that is there but does not give the file's bytes.
        assertTrue(file("S/Plan.md").setLastModified(file("S/Plan.md").lastModified() + 3_600_000))
        assertTrue(file("S/Plan.md").setReadable(false))
        service.checkLinks()
        Thread.sleep(700)
        assertTrue(file("S/Plan.md").setReadable(true))
        assertEquals(proof, record.source)
        convertElsewhere()
        assertEquals(listOf("S/Plan.md=SHARED"), saved("S/Plan.fanote"))
    }

    @Test
    fun theLabelGoesAwayWhenTheNoteIsFoundAgain() {
        file("S/Plan.md").writeText("SHARED\n")
        shareLive("S/Plan.md")
        converted("S/Eins.fanote", "EINS")
        shareLive("S/Eins.fanote")
        val here = File(graph.defaultRoot, "S")
        val away = File(graph.defaultRoot, "weg")
        assertTrue(here.renameTo(away))
        service.checkLinks()
        settle { service.shares.value.all { it.notUpdated } }
        assertTrue(away.renameTo(here))
        service.checkLinks()
        settle { service.shares.value.none { it.notUpdated } }
        // An upload that failed is another matter: finding the note does not make the link current.
        server.down = true
        service.noteSaved("S/Plan.md")
        settle { service.shares.value.single { it.rootPath == "S/Plan.md" }.notUpdated }
        service.checkLinks()
        Thread.sleep(700)
        assertTrue(service.shares.value.single { it.rootPath == "S/Plan.md" }.notUpdated)
    }

    @Test
    fun filesThatArriveBySyncRenewWhatTheLinkKnows() {
        file("S/Plan.md").writeText("SHARED\n")
        shareLive("S/Plan.md")
        // The app's service gets the record; only its look at files runs here, which sends nothing.
        graph.shares.shares.value = service.shares.value
        fun known() = graph.shares.shares.value.single().source
        val first = known()
        assertTrue(first.isNotEmpty())
        file("S/Plan.md").writeText("EDITED ON ANOTHER DEVICE\n")
        graph.remoteApplied(listOf("S/Plan.md"), emptyList())
        settle { known() != first && known().isNotEmpty() }
    }

    @Test
    fun aNoteThatIsTooLargeIsNeverSentInPart() {
        graph.newNotesAsArchives = { false }
        file("S/Ink.md").writeText("# Ink\n")
        fun draw(strokes: Int) {
            val opened = graph.store.readNote("S/Ink.md")
            val all = (0 until strokes).map { n -> InkStroke((0 until 2).map { StrokePoint(it / 600.0, n / 30_000.0, it * 8.0, 0.5, 0.0, 0.0, "pen") }, 2.0, true, "#111111") }
            graph.store.save(opened, opened.document.copy(strokes = all), "# Ink\n")
        }
        draw(20_001)
        service.openDialog("S/Ink.md")
        service.publish(ShareMode.LIVE)
        settle { service.dialog.value?.error != null }
        assertEquals("„Ink“ ist für einen Link zu gross.", service.dialog.value?.error)
        assertTrue(service.shares.value.isEmpty())
        draw(2)
        publish("S/Ink.md")
        // It grows: the page keeps its last version, and the link says why.
        draw(20_001)
        service.noteSaved("S/Ink.md")
        settle { record.tooLarge }
        assertTrue(record.notUpdated && !record.unrecognised)
        draw(2)
        assertEquals(listOf("S/Ink.md=# Ink"), saved("S/Ink.md"))
        assertTrue(!record.tooLarge && !record.notUpdated)
    }

    @Test
    fun anEarlierConversionOfThePathNeverCountsForALaterFile() {
        for (second in listOf("SECOND, SHARED", "FIRST NOTE")) {
            file("S/Plan.fanote").delete()
            file("S/Plan.md").writeText("FIRST NOTE\n")
            convert()
            file("S/Plan.md").writeText("$second\n")
            shareLive("S/Plan.md")
            // The later file goes without a conversion of its own; the list still names the earlier one's archive.
            file("S/Plan.md").delete()
            nothingFrom("S/Plan.fanote")
            if (second != "FIRST NOTE") {
                // From before: the record does not say that the archive was there already.
                service.shares.value = listOf(record.copy(otherArchive = ""))
                nothingFrom("S/Plan.fanote")
            }
            service.forget(record.id)
        }
    }

    /** Stopped just before the removal; the archive is renamed and another note takes its place; then it goes on. */
    @Test
    fun aConversionResumedOntoAnotherNoteLeadsTheLinkToItsOwnTextOnly() {
        file("S/Plan.md").writeText("SHARED\n")
        shareLive("S/Plan.md")
        // The list of old names cannot be written (a full storage): the note stays verified, the file stays.
        val base = graph.vault
        val full = object : ch.fasrv.fanotes.vault.VaultIo by base {
            override fun write(path: String, bytes: ByteArray) {
                if (path == FANOTE_ALIASES_PATH) throw java.io.IOException("full")
                base.write(path, bytes)
            }
        }
        val stopped = FanoteMigration(
            full, Files.createTempDirectory("identity-work").toFile(), generator,
            hooks = service.rememberingConversion(graph.vaultId, graph.vault, object : MigrationSyncHooks {}),
        ).run()
        assertTrue(!stopped.finished && file("S/Plan.md").exists())
        assertTrue(file("S/Plan.fanote").renameTo(file("S/Mein Plan.fanote")))
        converted("S/Plan.fanote", "PRIVATE NOTE")
        convert()
        // No archive at its place holds the text, so it is written again, and the link goes there.
        assertTrue(!file("S/Plan.md").exists())
        assertEquals("S/Plan (2).fanote", record.archive)
        assertEquals(emptyList<String>(), saved("S/Plan.fanote"))
        assertEquals(listOf("S/Plan.md=SHARED"), saved("S/Plan (2).fanote"))
    }

    /** `[path]` as a file of its own with [text] and, beside it, a stroke at [height] or a text box saying [box]. */
    private fun marked(path: String, text: String, height: Double? = null, box: String? = null) {
        graph.newNotesAsArchives = { false }
        file(path).writeText(text)
        val opened = graph.store.readNote(path)
        val strokes = listOfNotNull(height?.let { y -> InkStroke((0 until 20).map { StrokePoint(it / 30.0, y + it / 400.0, it * 8.0, 0.5, 0.0, 0.0, "pen") }, 2.0, true, "#111111") })
        if (box != null) {
            opened.payload.put("textFields", ch.fasrv.fanotes.json.parseJson("""[{"id":"box-1","page":1,"x":0.5,"y":0.5,"width":0.3,"fontSize":16,"text":"$box"}]"""))
        }
        graph.store.save(opened, opened.document.copy(strokes = strokes), text)
    }

    @Test
    fun aMatchingTitleOrTextUnderOtherHandwritingOrBoxesIsNoProof() {
        val words = "# Plan\nsame words\n"
        val form = "# Form\n" + (1..40).joinToString("") { "field $it\n" }
        val cases = listOf<Pair<(String) -> Unit, (String) -> Unit>>(
            { p: String -> marked(p, "# Plan\nmy words\n") } to { p: String -> marked(p, "# Plan\nother words\n") },
            { p: String -> marked(p, words, height = 0.1) } to { p: String -> marked(p, words, height = 0.6) },
            { p: String -> marked(p, words, box = "MY BOX") } to { p: String -> marked(p, words, box = "PRIVATE BOX") },
            { p: String -> marked(p, words) } to { p: String -> marked(p, words, height = 0.6) },
            // The same form filled in twice: nearly every line is equal, and that is not the same note.
            { p: String -> marked(p, form) } to { p: String -> marked(p, form + "private 1\nprivate 2\nprivate 3\n") },
        )
        cases.forEachIndexed { at, (shared, other) ->
            val path = "S$at/Plan.md"
            file(path)
            shared(path)
            shareLive(path)
            file(path).delete()
            file("S$at/Plan.famd").delete()
            // Another note of this title is converted elsewhere and takes the name.
            file("T$at/Plan.md")
            other("T$at/Plan.md")
            convertElsewhere()
            assertTrue(file("T$at/Plan.fanote").renameTo(file("S$at/Plan.fanote")))
            alias(path, "S$at/Plan.fanote")
            nothingFrom("S$at/Plan.fanote")
            assertEquals("", record.archive)
            service.forget(record.id)
        }
        assertTrue(server.bodies.any { "MY BOX" in it })
        assertTrue(server.bodies.none { "PRIVATE BOX" in it || "private 1" in it })
    }
}

package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.fanote.FanotePreviewInput
import ch.fasrv.fanotes.fanote.FanoteWriteInput
import ch.fasrv.fanotes.fanote.writeFanote
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.share.ShareHttpRequest
import ch.fasrv.fanotes.share.ShareHttpResponse
import ch.fasrv.fanotes.share.ShareMode
import ch.fasrv.fanotes.share.ShareTransport
import ch.fasrv.fanotes.vault.FanoteMigration
import ch.fasrv.fanotes.vault.FanoteOverlayIo
import ch.fasrv.fanotes.vault.FanoteWorkspace
import ch.fasrv.fanotes.vault.FanoteWorkspaceOptions
import ch.fasrv.fanotes.vault.MigrationSyncHooks
import ch.fasrv.fanotes.vault.NoteStore
import ch.fasrv.fanotes.vault.UNRENDERED_PREVIEW_SOURCE
import ch.fasrv.fanotes.vault.VaultIo
import ch.fasrv.fanotes.vault.newMarkdownFanote
import ch.fasrv.fanotes.vault.placeholderPreviewPdf
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.nio.file.Files

/** A shared folder under the desktop's rule. Unless [Server.pages], there is no page to ask. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class ShareFolderTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph
    private val generator = FanoteGenerator("FaNotes", "2026.12.3", "linux")

    private class Server : ShareTransport {
        val uploads: MutableList<String> = java.util.Collections.synchronizedList(ArrayList<String>())

        @Volatile var pages = false
        @Volatile var refusing = false
        @Volatile var beforeUpload: () -> Unit = {}
        @Volatile private var page: String? = null

        override fun exchange(request: ShareHttpRequest): ShareHttpResponse {
            if (request.method == "GET") return page?.takeIf { pages }?.let { ShareHttpResponse(200, it) } ?: ShareHttpResponse(503, "")
            if (request.method == "PUT") {
                beforeUpload()
                if (refusing) return ShareHttpResponse(503, "")
                page = request.body
                uploads += request.body
            }
            return ShareHttpResponse(200, "{}")
        }
    }

    private val server = Server()
    @Volatile private var later = 0L
    private fun newService() = ShareService(app, graph, server, liveDelayMs = 20, clock = { System.currentTimeMillis() + later })
    private var started: ShareService? = null
    private val service get() = started ?: newService().also { started = it }

    /** The service of a new process: it knows what is stored, no more. */
    private fun restartService() { started = newService() }
    private val record get() = service.shares.value.single()
    private val store by lazy { NoteStore(graph.vault, fanote = graph.fanoteWorkspace, changes = service.noteChanges) }

    @Before
    fun loose() {
        graph.writeDesk(graph.readDesk() + ("fanote-format" to "on"))
        graph.newNotesAsArchives = { false }
        check(graph.shares.shares.value.isEmpty())
    }

    private fun file(path: String) = File(graph.defaultRoot, path).also { it.parentFile?.mkdirs() }

    private fun settle(until: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < end && !until()) {
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
        assertTrue(until())
    }

    private fun sharedFolder(vararg names: String) {
        for (name in names) file("Bio/$name.md").writeText("# $name\nText $name\n")
        service.openDialog("Bio", true)
        service.publish(ShareMode.LIVE)
        settle { service.dialog.value?.created != null || service.dialog.value?.error != null }
        assertEquals(null, service.dialog.value?.error)
        service.closeDialog()
        assertEquals(names.size, record.folder.held.size)
    }

    private fun sends(path: String): Int {
        val before = server.uploads.size
        service.noteSaved(path)
        Thread.sleep(700)
        shadowOf(Looper.getMainLooper()).idle()
        return server.uploads.size - before
    }

    @Test
    fun notesInTheOldFormatEditedElsewhereKeepTheFolder() {
        sharedFolder("Eins", "Zwei", "Drei", "Vier", "Fuenf")
        for (name in listOf("Eins", "Zwei", "Drei")) file("Bio/$name.md").writeText("ganz anderer Text $name\n")
        assertEquals(1, sends("Bio/Eins.md"))
    }

    @Test
    fun notesThatWentAwayElsewhereAreWaitedForAndStillCount() {
        sharedFolder("Eins", "Zwei", "Drei")
        val held = record.folder.held
        assertTrue(file("Bio/Drei.md").delete())
        file("Bio/Neu.md").writeText("neu\n")
        assertEquals(0, sends("Bio/Neu.md"))
        assertFalse(record.notUpdated)
        later = 60_000
        assertEquals(1, sends("Bio/Neu.md"))
        assertEquals(held, record.folder.held)
        // The next one goes too: of the three that were shared one is left, and there is no page to say more.
        assertTrue(file("Bio/Zwei.md").delete())
        file("Bio/Privat.md").writeText("privat\n")
        later = 120_000
        assertEquals(0, sends("Bio/Privat.md"))
        settle { record.notUpdated }
    }

    @Test
    fun renamingMovingAndDeletingHereIsTakenAlongAtOnce() {
        sharedFolder("Eins", "Zwei", "Drei", "Vier")
        file("Anderswo").mkdirs()
        store.rename("Bio/Eins.md", "Anders")
        store.moveEntry("Bio/Zwei.md", "Anderswo")
        store.trashEntry("Bio/Drei.md", "folder-1", "2026-12-22T00:00:00.000Z")
        assertEquals(1, sends("Bio/Vier.md"))
        store.delete("Bio/Vier.md")
        assertEquals(1, sends("Bio/Anders.md"))
    }

    @Test
    fun convertingHereIsTakenAlongAtOnce() {
        sharedFolder("Eins", "Zwei", "Drei")
        val hooks = service.rememberingConversion(graph.vaultId, graph.vault, object : MigrationSyncHooks {})
        assertTrue(FanoteMigration(graph.vault, Files.createTempDirectory("folder-work").toFile(), generator, hooks = hooks).run().finished)
        assertEquals(1, sends("Bio/Eins.fanote"))
        assertTrue(record.folder.held.all { '.' in it })
    }

    private fun archive(path: String, created: String, text: String = "# $path\nText $path\n") =
        file(path).writeBytes(newMarkdownFanote("t", text.toByteArray(), generator, created))

    private fun day(day: Int) = "2020-01-0${day}T08:00:00.000Z"

    private fun sharedArchives(vararg names: String, created: (Int) -> String = { day(it + 1) }) {
        names.forEachIndexed { at, name -> archive("Bio/$name.fanote", created(at)) }
        publishFolder()
    }

    private fun publishFolder() {
        service.openDialog("Bio", true)
        service.publish(ShareMode.LIVE)
        settle { service.dialog.value?.created != null || service.dialog.value?.error != null }
        assertEquals(null, service.dialog.value?.error)
        service.closeDialog()
    }

    /** A link is not made at all while an archive cannot say what it holds, so none is left without a memory. */
    @Test
    fun aFolderWithADamagedArchiveIsNotShared() {
        archive("Bio/Eins.fanote", day(1))
        val whole = newMarkdownFanote("t", "# Zwei\nText\n".toByteArray(), generator, day(2))
        for (damaged in listOf(ByteArray(50_000) { 7 }, whole.copyOf(whole.size / 2))) {
            file("Bio/Kaputt.fanote").writeBytes(damaged)
            service.openDialog("Bio", true)
            service.publish(ShareMode.LIVE)
            settle { service.dialog.value?.error != null }
            service.closeDialog()
            assertTrue(service.shares.value.isEmpty() && server.uploads.isEmpty())
        }
    }

    @Test
    fun anArchiveDamagedLaterOnlyStandsTheLinkStill() {
        sharedArchives("Eins", "Zwei")
        val held = record.folder.held
        val whole = file("Bio/Zwei.fanote").readBytes()
        file("Bio/Zwei.fanote").writeBytes(whole.copyOf(whole.size / 2))
        assertEquals(0, sends("Bio/Eins.fanote"))
        settle { record.notUpdated }
        assertEquals(held, record.folder.held)
        file("Bio/Zwei.fanote").writeBytes(whole)
        assertEquals(1, sends("Bio/Eins.fanote"))
        settle { !record.notUpdated }
    }

    /** Converted, copied and unpacked notes can share their date: it alone does not tell a folder. */
    @Test
    fun anotherFolderWhoseArchivesShareTheDateNeverGoesOut() {
        sharedArchives("Eins", "Zwei", "Drei") { day(1) }
        assertTrue(file("Bio").renameTo(file("Bio 2025")))
        archive("Bio/Tagebuch.fanote", day(1), "PRIVATE\n")
        archive("Bio/Brief.fanote", day(1), "PRIVATE TOO\n")
        assertEquals(0, sends("Bio/Tagebuch.fanote"))
        later = 2 * 60 * 60_000
        assertEquals(0, sends("Bio/Brief.fanote"))
    }

    @Test
    fun twoOfThreeArchivesDeletedElsewhereTheOneLeftGoesOnAndNothingNewWithIt() {
        server.pages = true
        sharedArchives("Eins", "Zwei", "Drei")
        val held = record.folder.held
        assertTrue(file("Bio/Zwei.fanote").delete() && file("Bio/Drei.fanote").delete())
        archive("Bio/Eins.fanote", day(1), "# Eins\nWeiter geschrieben\n")
        assertEquals(0, sends("Bio/Eins.fanote"))
        later = 60_000
        assertEquals(1, sends("Bio/Eins.fanote"))
        assertFalse(record.notUpdated)
        assertEquals(held, record.folder.held)
        // The page now shows one note only; that one must not vouch for a new one beside it.
        archive("Bio/Privat.fanote", day(4), "PRIVATE\n")
        later = 2 * 60 * 60_000
        assertEquals(0, sends("Bio/Privat.fanote"))
        settle { record.notUpdated }
    }

    @Test
    fun oneOfTwoLooseNotesDeletedElsewhereTheUntouchedOneGoesOnAndNothingNewWithIt() {
        server.pages = true
        sharedFolder("Eins", "Zwei")
        assertTrue(file("Bio/Zwei.md").delete())
        assertEquals(0, sends("Bio/Eins.md"))
        later = 60_000
        assertEquals(1, sends("Bio/Eins.md"))
        file("Bio/Privat.md").writeText("privat\n")
        later = 120_000
        assertEquals(0, sends("Bio/Privat.md"))
    }

    /** A note in the old format that was edited since has nothing to know it by. */
    @Test
    fun oneOfTwoLooseNotesDeletedElsewhereTheEditedOneStandsStill() {
        server.pages = true
        sharedFolder("Eins", "Zwei")
        assertTrue(file("Bio/Zwei.md").delete())
        file("Bio/Eins.md").writeText("# Eins\nWeiter geschrieben\n")
        later = 60_000
        assertEquals(0, sends("Bio/Eins.md"))
        settle { record.notUpdated }
    }

    @Test
    fun onePrivateNoteWithOneOfTheDatesInTheFolderOfFiveNeverGoesOut() {
        server.pages = true
        sharedArchives("Eins", "Zwei", "Drei", "Vier", "Fuenf")
        assertTrue(file("Bio").renameTo(file("Bio 2025")))
        archive("Bio/Tagebuch.fanote", day(1), "PRIVATE\n")
        assertEquals(0, sends("Bio/Tagebuch.fanote"))
        later = 2 * 60 * 60_000
        assertEquals(0, sends("Bio/Tagebuch.fanote"))
        settle { record.notUpdated }
    }

    /** A folder of one or two notes: a single remembered date in another folder of the name is half of it at most. */
    private fun aPrivateNoteWithTheOnlyDate(vararg names: String) {
        server.pages = true
        sharedArchives(*names)
        assertTrue(file("Bio").renameTo(file("Bio 2025")))
        archive("Bio/Tagebuch.fanote", day(1), "PRIVATE\n")
        assertEquals(0, sends("Bio/Tagebuch.fanote"))
        later = 2 * 60 * 60_000
        assertEquals(0, sends("Bio/Tagebuch.fanote"))
        settle { record.notUpdated && record.unrecognised }
    }

    @Test
    fun onePrivateNoteWithTheDateOfTheOnlyNoteNeverGoesOut() = aPrivateNoteWithTheOnlyDate("Eins")

    @Test
    fun onePrivateNoteWithOneOfTheDatesInTheFolderOfTwoNeverGoesOut() = aPrivateNoteWithTheOnlyDate("Eins", "Zwei")

    /** Typed into, and not packed yet: the working copy holds more than the file. */
    private fun unsaved(vararg names: String, into: NoteStore = store) {
        for (name in names) {
            val note = into.readNote("Bio/$name.fanote")
            into.save(note, note.document, note.markdown + "\nungespeichert $name\n", guardDisk = true)
        }
    }

    private fun anotherFolderWithOnlyAPrivateNote() {
        assertTrue(file("Bio").renameTo(file("Bio 2025")))
        archive("Bio/Privat.fanote", day(7), "PRIVATE\n")
    }

    private fun nothingGoesOut(path: String = "Bio/Privat.fanote") {
        for (wait in listOf(0L, 60_000L, 2 * 60 * 60_000L)) {
            later = wait
            assertEquals(0, sends(path))
        }
    }

    private fun conflictCopies() = file("Bio").list().orEmpty().count { "(Konflikt " in it }

    /** A pack that finds its note gone keeps the edits beside it, with the note's date: two of those are no folder. */
    @Test
    fun conflictCopiesOfUnsavedNotesDoNotProveAnotherFolder() {
        server.pages = true
        sharedArchives("Eins", "Zwei")
        unsaved("Eins", "Zwei")
        anotherFolderWithOnlyAPrivateNote()
        graph.fanoteWorkspace.packAll()
        assertEquals(2, conflictCopies())
        nothingGoesOut()
        settle { record.notUpdated && record.unrecognised }
    }

    /** The note's own name stays free: the app never writes the archive back into the folder that took its place. */
    @Test
    fun anUnsavedNoteIsNotWrittenBackUnderItsNameIntoAnotherFolder() {
        server.pages = true
        sharedArchives("Eins")
        unsaved("Eins")
        anotherFolderWithOnlyAPrivateNote()
        graph.fanoteWorkspace.packAll()
        assertFalse(file("Bio/Eins.fanote").exists())
        assertEquals(1, conflictCopies())
        nothingGoesOut()
    }

    @Test
    fun anUnsavedNoteOfAKilledAppDoesNotProveAnotherFolderAfterTheRestart() {
        server.pages = true
        sharedArchives("Eins", "Zwei")
        val work = Files.createTempDirectory("folder-killed").toFile()
        fun run() = FanoteWorkspace(graph.vault, work, FanoteWorkspaceOptions(generator = generator, deviceName = { "Tablet" }, writable = { true }))
        unsaved("Eins", "Zwei", into = NoteStore(graph.vault, deviceName = { "Tablet" }, fanote = run()))
        anotherFolderWithOnlyAPrivateNote()
        assertEquals(2, run().recover().size)
        assertFalse(file("Bio/Eins.fanote").exists() || file("Bio/Zwei.fanote").exists())
        assertEquals(2, conflictCopies())
        nothingGoesOut()
    }

    /** Only the side page is unsaved. The PDF that took the name is another note: the two are not merged, and neither the folder nor the copy goes out. */
    @Test
    fun anUnsavedSidePageDoesNotMakeAnotherPdfTheSharedOne() {
        server.pages = true
        fun pdf(mark: String, created: String) = file("Bio/Skript.fanote").writeBytes(
            writeFanote(
                FanoteWriteInput(
                    kind = FanoteKind.PDF.id, title = "Skript", created = created, modified = created, generator = generator,
                    entries = mapOf(ENTRY_DOCUMENT_PDF to (placeholderPreviewPdf() + "\n%$mark\n".toByteArray()), ENTRY_PREVIEW_PDF to placeholderPreviewPdf()),
                    preview = FanotePreviewInput.Source(UNRENDERED_PREVIEW_SOURCE),
                ),
            ).bytes,
        )
        pdf("shared", day(1))
        archive("Bio/Zwei.fanote", day(2))
        publishFolder()
        store.readNote("Bio/Skript.fanote")
        FanoteOverlayIo(graph.vault) { graph.fanoteWorkspace }.write(".fanotes/pdf-side/Bio/Skript.fanote.famd", "synthetic side page\n".toByteArray())
        assertTrue(file("Bio").renameTo(file("Bio 2025")))
        pdf("PRIVATE", day(6))
        val private = file("Bio/Skript.fanote").readBytes()
        archive("Bio/Privat.fanote", day(7), "PRIVATE\n")
        graph.fanoteWorkspace.packAll()
        assertArrayEquals(private, file("Bio/Skript.fanote").readBytes())
        val copy = "Bio/" + file("Bio").list().orEmpty().single { "(Konflikt " in it }
        fun check() {
            nothingGoesOut()
            nothingGoesOut("Bio/Skript.fanote")
            nothingGoesOut(copy)
            settle { record.unrecognised }
        }
        check()
        // The app starts again: the copy says in itself what it is.
        graph.fanoteWorkspace.recover()
        restartService()
        check()
    }

    /** A conflict copy as the desktop writes it, or an archive it wrote back: the shared note's date and text, and the mark. */
    private fun writtenBack(path: String, created: String, text: String) = file(path).writeBytes(
        writeFanote(
            FanoteWriteInput(
                kind = FanoteKind.MARKDOWN.id, title = "t", created = created, modified = created, generator = generator,
                entries = mapOf(ENTRY_NOTE_MD to text.toByteArray(), ENTRY_PREVIEW_PDF to placeholderPreviewPdf()),
                preview = FanotePreviewInput.Source(UNRENDERED_PREVIEW_SOURCE),
                unknownKeys = mapOf("writtenBack" to jsonString("0123456789abcdef")),
            ),
        ).bytes,
    )

    /** The page holds the shared note, and the desktop wrote it back into the folder that took its place. */
    @Test
    fun aNoteTheDesktopWroteBackProvesNothingAboutItsFolder() {
        server.pages = true
        sharedArchives("Eins")
        anotherFolderWithOnlyAPrivateNote()
        writtenBack("Bio/Eins.fanote", day(1), "# Bio/Eins.fanote\nText Bio/Eins.fanote\n")
        nothingGoesOut()
        settle { record.unrecognised }
    }

    /** The desktop wrote the shared note back where it was; a rename here is still that note's. */
    @Test
    fun aNoteTheDesktopWroteBackIsStillFollowedWhenRenamed() {
        server.pages = true
        sharedArchives("Eins")
        writtenBack("Bio/Eins.fanote", day(1), "# Bio/Eins.fanote\nText Bio/Eins.fanote\n")
        store.rename("Bio/Eins.fanote", "Neu")
        assertEquals(0, sends("Bio/Neu.fanote"))
        later = 60_000
        assertEquals(1, sends("Bio/Neu.fanote"))
    }

    @Test
    fun renamingAWrittenBackNoteInAnotherFolderLetsNothingOfItOut() {
        server.pages = true
        sharedArchives("Eins")
        anotherFolderWithOnlyAPrivateNote()
        writtenBack("Bio/Eins.fanote", day(1), "# Bio/Eins.fanote\nText Bio/Eins.fanote\n")
        store.rename("Bio/Eins.fanote", "Neu")
        nothingGoesOut()
        store.delete("Bio/Neu.fanote")
        nothingGoesOut()
    }

    @Test
    fun convertingANoteTheLinkDoesNotRememberReadsNothingOfTheFolder() {
        sharedFolder("Eins", "Zwei")
        var reads = 0
        val vault = graph.vault
        val counted = object : VaultIo by vault {
            override fun list(directory: String) = vault.list(directory).also { reads++ }
            override fun openSource(path: String) = vault.openSource(path).also { reads++ }
        }
        val hooks = service.rememberingConversion(graph.vaultId, counted, object : MigrationSyncHooks {})
        fun convert(name: String) {
            assertTrue(file("Bio/$name.md").delete())
            archive("Bio/$name.fanote", day(1))
            hooks.legacyGone("Bio/$name.md", "Bio/$name.fanote")
        }
        file("Bio/Neu.md").writeText("neu\n")
        convert("Neu")
        assertEquals(0, reads)
        convert("Eins")
        assertTrue(reads > 0)
        assertTrue(record.folder.held.any { '.' in it })
    }

    private fun aFolderThatStandsStill(vararg names: String) {
        server.pages = true
        sharedArchives(*names)
        assertTrue(file("Bio").renameTo(file("Bio 2025")))
        for ((at, name) in names.withIndex()) archive("Bio/$name.fanote", day(at + 5), "PRIVATE $name\n")
        archive("Bio/Privat.fanote", day(9), "PRIVATE\n")
        assertEquals(0, sends("Bio/Privat.fanote"))
        settle { record.unrecognised }
    }

    @Test
    fun deletingOrRenamingInAFolderThatStandsStillChangesNothing() {
        aFolderThatStandsStill("Eins", "Zwei")
        val held = record.folder.held
        store.rename("Bio/Eins.fanote", "Anders")
        store.delete("Bio/Anders.fanote")
        store.trashEntry("Bio/Zwei.fanote", "stands-1", "2026-12-22T00:00:00.000Z")
        assertEquals(held, record.folder.held)
        nothingGoesOut()
    }

    /** Deleted before the link ever looked at the new folder: it is another note than the remembered one. */
    @Test
    fun deletingAnotherNoteAtASharedPlaceBeforeTheFirstLookChangesNothing() {
        server.pages = true
        sharedArchives("Eins")
        val held = record.folder.held
        anotherFolderWithOnlyAPrivateNote()
        archive("Bio/Eins.fanote", day(5), "PRIVATE TOO\n")
        store.delete("Bio/Eins.fanote")
        assertEquals(held, record.folder.held)
        nothingGoesOut()
    }

    /** An archive counts for more than a loose file: another folder's note does not become a remembered one. */
    @Test
    fun convertingAnotherFoldersNotesMakesNoneOfThemShared() {
        sharedFolder("Eins", "Zwei")
        val held = record.folder.held
        assertTrue(file("Bio").renameTo(file("Bio 2025")))
        file("Bio/Eins.md").writeText("privat\n")
        file("Bio/Privat.md").writeText("privat\n")
        val hooks = service.rememberingConversion(graph.vaultId, graph.vault, object : MigrationSyncHooks {})
        assertTrue(FanoteMigration(graph.vault, Files.createTempDirectory("folder-work").toFile(), generator, hooks = hooks).run().finished)
        assertEquals(held, record.folder.held)
        nothingGoesOut()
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

    private fun stored() = app.getSharedPreferences("fanotes-share", android.content.Context.MODE_PRIVATE).getString("directory", null)

    private fun anotherFolderTakesTheName() {
        assertTrue(file("Bio").renameTo(file("Bio 2025")))
        file("Bio/Tagebuch.md").writeText("ein anderer Ordner\n")
        assertEquals(0, sends("Bio/Tagebuch.md"))
        settle { record.notUpdated }
    }

    @Test
    fun theOwnersYesTakesTheFolderThatIsThereNow() {
        server.pages = true
        sharedFolder("Eins", "Zwei")
        assertEquals(ShareResume.NotOffered, resumed())
        anotherFolderTakesTheName()
        settle { record.unrecognised }
        assertEquals(1, server.uploads.size)
        assertEquals(ShareResume.Sent, resumed())
        assertEquals(2, server.uploads.size)
        assertTrue("ein anderer Ordner" in server.uploads.last())
        assertEquals(1, record.folder.held.size)
        assertTrue(!record.unrecognised && !record.notUpdated)
        assertEquals(1, sends("Bio/Tagebuch.md"))
    }

    @Test
    fun aYesCountsOnlyForWhatWasShown() {
        server.pages = true
        sharedFolder("Eins", "Zwei")
        anotherFolderTakesTheName()
        settle { record.unrecognised }
        val offer = (offered() as ShareResume.Ask).offer
        assertEquals("Bio", offer.path)
        assertEquals(1, offer.notes)
        file("Bio/Privat.md").writeText("privat\n")
        val again = answer { service.resume(offer, it) } as ShareResume.Ask
        assertTrue(again.changed)
        assertEquals(2, again.offer.notes)
        assertEquals(1, server.uploads.size)
        assertEquals(ShareResume.Sent, answer { service.resume(again.offer, it) })
        assertEquals(2, server.uploads.size)
    }

    /** Until the upload went through, what is stored is what was there: a kill in between changes nothing. */
    @Test
    fun nothingIsForgottenBeforeTheUploadWentThrough() {
        server.pages = true
        sharedFolder("Eins", "Zwei")
        anotherFolderTakesTheName()
        settle { record.unrecognised }
        val before = record
        val written = stored()
        var during: String? = null
        server.beforeUpload = { during = stored() }
        server.refusing = true
        assertTrue(resumed() is ShareResume.Failed)
        assertEquals(written, during)
        assertEquals(before, record)
        server.refusing = false
        assertEquals(ShareResume.Sent, resumed())
    }

    @Test
    fun theOwnersYesIsRefusedWhileTheFolderIsNotThereOrCannotBeRead() {
        server.pages = true
        sharedFolder("Eins", "Zwei")
        anotherFolderTakesTheName()
        settle { record.unrecognised }
        val before = record
        file("Bio/Kaputt.fanote").writeBytes(ByteArray(50_000) { 7 })
        assertTrue((resumed() as ShareResume.Failed).message.orEmpty().contains("Kaputt.fanote"))
        assertTrue(file("Bio").deleteRecursively())
        assertEquals(ShareResume.NotThere, resumed())
        assertEquals(before, record)
        assertEquals(1, server.uploads.size)
    }

    @Test
    fun aServerThatDoesNotAnswerIsNoReasonToAskTheOwner() {
        sharedFolder("Eins", "Zwei")
        // The upload fails.
        server.refusing = true
        file("Bio/Eins.md").writeText("neu\n")
        service.noteSaved("Bio/Eins.md")
        settle { record.notUpdated }
        assertFalse(record.unrecognised)
        // The page that would decide cannot be read.
        server.refusing = false
        anotherFolderTakesTheName()
        Thread.sleep(300)
        assertFalse(record.unrecognised)
        assertEquals(ShareResume.NotOffered, resumed())
    }

    @Test
    fun trashingAndRestoringHereKeepsTheFolderGoing() {
        sharedFolder("Eins", "Zwei", "Drei")
        store.trashEntry("Bio/Zwei.md", "folder-3", "2026-12-22T00:00:00.000Z")
        store.trashEntry("Bio/Drei.md", "folder-4", "2026-12-22T00:00:00.000Z")
        assertEquals(1, record.folder.held.size)
        file("Bio/Drei.md").writeText("eine andere\n")
        assertEquals("Bio/Zwei.md", store.restoreTrash("folder-3"))
        assertEquals("Bio/Drei 2.md", store.restoreTrash("folder-4"))
        assertEquals(1, sends("Bio/Eins.md"))
        assertEquals(4, record.folder.held.size)
    }

    /** The store the app really saves with tells the app's own share service. */
    @Test
    fun theAppsStoreTellsTheAppsShares() {
        sharedFolder("Eins", "Zwei", "Drei")
        graph.shares.shares.value = listOf(record)
        graph.store.trashEntry("Bio/Drei.md", "folder-2", "2026-12-22T00:00:00.000Z")
        assertEquals(2, graph.shares.shares.value.single().folder.held.size)
    }
}

package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.io.File
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

/**
 * A folder chosen through the picker had the raw tree address as id in the session that chose it and the fingerprint of
 * it after every restart, so what a session kept by id (working copies, sync state) had another name after the restart.
 */
class VaultIdsTest {
    private val uri = "content://com.android.externalstorage.documents/tree/primary%3ANotizen"

    private fun workspace(root: Path, work: File) = FanoteWorkspace(
        DirectoryVault(root), work,
        FanoteWorkspaceOptions(generator = FanoteTestVault.generator, deviceName = { "Tablet" }, writable = { true }),
    )

    private fun converted(): Path {
        val root = FanoteTestVault.build()
        val report = FanoteMigration(DirectoryVault(root), Files.createTempDirectory("mig").toFile(), FanoteTestVault.generator, now = { 1_765_000_000_000L }).run()
        check(report.finished)
        return root
    }

    private fun archiveText(root: Path, path: String) = openFanote(Files.readAllBytes(root.resolve(path))).readText(ENTRY_NOTE_MD)

    private fun archiveTextOrEmpty(root: Path, path: String) = runCatching { archiveText(root, path) }.getOrDefault("")

    @Test
    fun theSameFolderHasOneIdFromTheFirstMoment() {
        // The chosen folder's id is derived in one place; the working copies and the sync state of the first session and of
        // every later start are therefore found under the same names.
        val noBackup = Files.createTempDirectory("nobackup").toFile()
        val stateDir = Files.createTempDirectory("state").toFile()
        val id = safVaultId(uri)
        assertEquals(id, safVaultId(uri))
        assertNotEquals(id, uri)
        assertEquals(fanoteWorkRoot(noBackup, id), fanoteWorkRoot(noBackup, safVaultId(uri)))
        assertEquals(syncStateFile(stateDir, id), syncStateFile(stateDir, safVaultId(uri)))
        // What the old first session used is a different place.
        assertNotEquals(fanoteWorkRoot(noBackup, id), legacySafWorkRoot(noBackup, uri))
        assertNotEquals(syncStateFile(stateDir, id), legacySafSyncStateFile(stateDir, uri))
        assertNotEquals(safVaultId(uri), safVaultId("$uri/other"))
    }

    @Test
    fun anEditOfTheFirstSessionIsFoundAfterTheKillAndRestart() {
        val root = converted()
        val noBackup = Files.createTempDirectory("nobackup").toFile()
        // First session of an old version: the working copy lives under the name of the raw address. Killed, not packed.
        val legacy = legacySafWorkRoot(noBackup, uri)
        val first = workspace(root, legacy)
        val store = NoteStore(DirectoryVault(root), deviceName = { "Tablet" }, fanote = first)
        val note = store.readNote("Bio/Zelle.fanote")
        store.save(note, note.document, note.markdown + "\nNachtrag", guardDisk = true)
        // The restart looks under the right name: nothing there (this is what lost the edit).
        val right = workspace(root, fanoteWorkRoot(noBackup, safVaultId(uri)))
        assertTrue(right.recover().isEmpty())
        assertFalse(archiveText(root, "Bio/Zelle.fanote").contains("Nachtrag"))
        // The start also recovers the old name, like any leftover.
        val results = workspace(root, legacy).recover()
        assertIs<FanotePackResult.Written>(results["Bio/Zelle.fanote"])
        assertTrue(archiveText(root, "Bio/Zelle.fanote").contains("Nachtrag"))
        assertEquals(0, legacy.listFiles()!!.size)
    }

    @Test
    fun aLeftoverNeverOverwritesANewerArchive() {
        val root = converted()
        val noBackup = Files.createTempDirectory("nobackup").toFile()
        val legacy = legacySafWorkRoot(noBackup, uri)
        val first = workspace(root, legacy)
        val store = NoteStore(DirectoryVault(root), deviceName = { "Tablet" }, fanote = first)
        val note = store.readNote("Bio/Zelle.fanote")
        store.save(note, note.document, note.markdown + "\nNachtrag", guardDisk = true)
        // Another device changed the same note meanwhile (its archive reached the folder).
        val other = workspace(root, Files.createTempDirectory("other-work").toFile())
        val otherStore = NoteStore(DirectoryVault(root), deviceName = { "Anderes" }, fanote = other)
        val otherNote = otherStore.readNote("Bio/Zelle.fanote")
        otherStore.save(otherNote, otherNote.document, otherNote.markdown + "\nAnderswo", guardDisk = true)
        other.packAll()
        workspace(root, legacy).recover()
        val texts = Files.walk(root).use { walk -> walk.filter { it.toString().endsWith(".fanote") }.map { archiveTextOrEmpty(root, root.relativize(it).toString()) }.toList() }
        assertTrue(texts.any { it.contains("Anderswo") }, "the newer archive's change is kept")
        assertTrue(texts.any { it.contains("Nachtrag") }, "the leftover's edit is kept too (merged or as a conflict copy)")
    }

    private fun stateJson(pending: String = "\"x.md\"") =
        """{"version":1,"accountId":"acc-1","cursor":42,"lastSyncAt":"2026-12-01T00:00:00Z","files":{"a.md":{"sha256":"aa","revision":3}},"conflicts":[],"pendingDeletes":[$pending],"skipped":[{"id":"big.pdf"}],"uploads":{"x":{}}}"""

    @Test
    fun theSyncStateOfTheOldNameIsTakenOverWithoutAnythingThatDeletes() {
        val dir = Files.createTempDirectory("state").toFile()
        val old = legacySafSyncStateFile(dir, uri)
        val current = syncStateFile(dir, safVaultId(uri))
        old.writeText(stateJson())
        assertTrue(adoptLegacySyncState(old, current))
        val taken = parseJson(current.readText()) as JsonValue.Obj
        assertEquals("acc-1", taken.string("accountId"))
        assertEquals(0.0, taken.double("cursor"))
        assertTrue(taken.obj("files")!!.fields.containsKey("a.md"), "the base of the files is kept, so both sides merge")
        assertTrue(taken.array("pendingDeletes")!!.items.isEmpty(), "no delete of an old session is replayed")
        assertTrue(taken.array("skipped")!!.items.isEmpty())
        assertEquals(null, taken["uploads"])
    }

    @Test
    fun aStateUnderTheRightNameIsNeverReplacedAndADamagedOneIsLeftAlone() {
        val dir = Files.createTempDirectory("state").toFile()
        val old = legacySafSyncStateFile(dir, uri)
        val current = syncStateFile(dir, safVaultId(uri))
        old.writeText(stateJson())
        current.writeText("""{"version":1,"accountId":"acc-1","cursor":99,"files":{},"conflicts":[],"pendingDeletes":[]}""")
        assertFalse(adoptLegacySyncState(old, current))
        assertTrue(current.readText().contains("\"cursor\":99"))
        current.delete()
        old.writeText("{ not json")
        assertFalse(adoptLegacySyncState(old, current))
        assertFalse(current.exists())
        old.writeText("""{"version":2,"accountId":"a","files":{}}""")
        assertFalse(adoptLegacySyncState(old, current))
    }

    @Test
    fun conversionMarksAreTakenOnlyWhenTheirArchiveIsInTheVault() {
        val dir = Files.createTempDirectory("state").toFile()
        val old = legacySafSyncStateFile(dir, uri)
        val current = syncStateFile(dir, safVaultId(uri))
        old.writeText(
            """{"version":1,"accountId":"acc-1","cursor":7,"files":{"A.md":{"id":"1"},"B.md":{"id":"2"}},"conflicts":[{"path":"A.md","copyPath":"A Konflikt.md","at":"x"},{"path":"B.md","copyPath":"B Konflikt.md","at":"x"}],""" +
                """"conversionDeletes":{"A.md":"A.fanote","B.md":"B.fanote"},"metaBases":{"A.md":{"revision":1},"Z.md":{"revision":1}},"uploads":{"B.md":{}},"tooLarge":{"C.pdf":[1,2]},"excluded":["X"]}""",
        )
        val present = setOf("A.fanote", "A Konflikt.md")
        assertTrue(adoptLegacySyncState(old, current) { it in present })
        val taken = parseJson(current.readText()) as JsonValue.Obj
        assertEquals(setOf("A.md"), taken.obj("conversionDeletes")!!.fields.keys, "B.fanote is not in the vault: B.md comes back as today")
        assertEquals(listOf("A.md"), taken.array("conflicts")!!.items.map { (it as JsonValue.Obj).string("path") })
        assertEquals(setOf("A.md"), taken.obj("metaBases")!!.fields.keys, "only for tracked files")
        for (dropped in listOf("uploads", "tooLarge", "excluded")) assertEquals(null, taken[dropped], dropped)
    }

    @Test
    fun aStateHeldForAnotherAccountIsNeverTakenOver() {
        val dir = Files.createTempDirectory("state").toFile()
        val old = legacySafSyncStateFile(dir, uri)
        val current = syncStateFile(dir, safVaultId(uri))
        old.writeText("""{"version":1,"accountId":"acc-1","cursor":7,"files":{},"foreignVault":"Alt","foreignAccountId":"acc-9"}""")
        assertFalse(adoptLegacySyncState(old, current))
        assertFalse(current.exists())
    }

    @Test
    fun theSameNoteUnderBothNamesLosesNoEdit() {
        val root = converted()
        val noBackup = Files.createTempDirectory("nobackup").toFile()
        val right = fanoteWorkRoot(noBackup, safVaultId(uri))
        val legacy = legacySafWorkRoot(noBackup, uri)
        // Two working copies of the same note: one from the old first session, one from a session under the right name.
        val a = NoteStore(DirectoryVault(root), deviceName = { "Tablet" }, fanote = workspace(root, legacy))
        val noteA = a.readNote("Bio/Zelle.fanote")
        a.save(noteA, noteA.document, noteA.markdown + "\nAlt", guardDisk = true)
        val b = NoteStore(DirectoryVault(root), deviceName = { "Tablet" }, fanote = workspace(root, right))
        val noteB = b.readNote("Bio/Zelle.fanote")
        b.save(noteB, noteB.document, noteB.markdown + "\nNeu", guardDisk = true)
        // The start recovers the right name first, then the old one: the second finds the archive changed.
        workspace(root, right).recover()
        workspace(root, legacy).recover()
        val texts = Files.walk(root).use { walk -> walk.filter { it.toString().endsWith(".fanote") }.map { archiveTextOrEmpty(root, root.relativize(it).toString()) }.toList() }
        assertTrue(texts.any { it.contains("Neu") }, "the edit under the right name is kept")
        assertTrue(texts.any { it.contains("Alt") }, "the edit under the old name is kept (merged or as a conflict copy)")
        assertEquals(0, legacy.listFiles()!!.size)
    }
}

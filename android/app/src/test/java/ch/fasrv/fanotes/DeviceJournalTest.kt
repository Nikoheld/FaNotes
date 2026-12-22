package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.sync.SyncAccount
import ch.fasrv.fanotes.sync.SyncConflict
import ch.fasrv.fanotes.sync.SyncEvent
import ch.fasrv.fanotes.sync.SyncLogEntry
import ch.fasrv.fanotes.sync.SyncPublicState
import java.io.File
import java.util.zip.ZipInputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The journal of this tablet and the report made of it: what is in them, and above all what is not. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class DeviceJournalTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph
    private val folder get() = File(app.noBackupFilesDir, "audit/journal")
    private val names = listOf("Geheimplan", "ada@", "example.com", "Lovelace", "sk-planted")

    private fun written(): String {
        graph.deviceJournal.journal.flush()
        return folder.listFiles().orEmpty().filter { it.name.endsWith(".jsonl") }.joinToString("") { it.readText() }
    }

    private fun unzip(file: File) = ZipInputStream(file.inputStream()).use { zip ->
        generateSequence { zip.nextEntry }.associate { it.name to zip.readBytes().decodeToString() }
    }

    private fun noNames(text: String) = names.forEach { assertFalse("$it in $text", text.contains(it, ignoreCase = true)) }

    @Test
    fun theStartIsInTheJournalWhichNoBackupTakes() {
        assertTrue(written(), written().contains("\"a\":\"app\",\"e\":\"start\""))
        assertTrue(folder.path, folder.path.startsWith(app.noBackupFilesDir.path))
        assertFalse(folder.path.startsWith(graph.defaultRoot.path))
    }

    @Test
    fun whatHappensToANoteIsWrittenWithoutItsNameAndText() {
        val device = graph.deviceJournal
        val note = "Schule/Geheimplan von Lovelace.fanote"
        device.opened(note, 12)
        device.openFailed(note, java.io.FileNotFoundException("$note (No such file)"))
        device.saved(note, 20)
        device.saved(note, 4_000)
        device.saveFailed(note, java.io.IOException("write failed: /storage/emulated/0/$note"))
        device.savedAside(note)
        device.sync(SyncEvent("warn", "conflict", note, "http-409", null, mapOf("doubled" to 2)))
        device.setting("ai-openai-key", "sk-planted-0123456789abcdef")
        device.setting("profile-name", "Ada Lovelace")
        device.setting("sync-history", "on")
        val text = written()
        noNames(text)
        for (word in listOf("\"open\",\"e\":\"note\"", "\"open\",\"e\":\"failed\"", "\"save\",\"e\":\"slow\"", "\"save\",\"e\":\"failed\"", "changed-elsewhere", "\"conflict\",\"e\":\"conflict\"", "http-409", "sync-history")) assertTrue("$word in $text", text.contains(word))
        assertEquals("an ordinary save is no news", 1, Regex("\"e\":\"slow\"").findAll(text).count())
        assertEquals("only a switch is shown with its value", 1, Regex("\"value\":").findAll(text).count())
    }

    @Test
    fun aCrashIsWrittenBeforeTheAppEnds() {
        graph.deviceJournal.crashed(IllegalStateException("Geheimplan of ada@example.com"))
        val text = folder.listFiles().orEmpty().joinToString("") { it.readText() }
        assertTrue(text, text.contains("\"e\":\"crash\"") && text.contains("ILLEGAL_STATE") && text.contains("DeviceJournalTest:"))
        noNames(text)
    }

    @Test
    fun theReportSaysHowTheAppStandsAndNothingOfTheNotes() {
        File(graph.defaultRoot, "Geheimplan.md").writeText("Text of Lovelace\n")
        graph.writeDesk(mapOf("theme" to "Lovelace", "sync-history" to "on", "ai-openai-key" to "sk-planted-0123456789abcdef", "editor-font-size" to "17", "device-user" to "Ada Lovelace"))
        graph.deviceJournal.opened("Geheimplan.md", 5)
        val file = makeAuditReport(app, graph)
        assertEquals(File(app.cacheDir, AUDIT_REPORT_FOLDER), file.parentFile)
        val parts = unzip(file)
        assertTrue(parts.keys.toString(), parts.keys.containsAll(listOf("bundle.json", "ends.json", "sync.json", "conversion.json", "storage.json", "settings.json")))
        assertTrue(parts.keys.any { it.startsWith("journal/") })
        for ((name, text) in parts) { assertFalse("$name: $text", text.contains("\"failed\":\"")); noNames(text) }
        val settings = parts.getValue("settings.json")
        assertTrue(settings, settings.contains("\"sync-history\":\"on\"") && settings.contains("\"editor-font-size\":\"17\"") && settings.contains("\"theme\":{\"set\":true}"))
        // The next report takes the place of this one.
        File(file.parentFile, "older.zip").writeText("x")
        makeAuditReport(app, graph)
        assertEquals(listOf(file.name), file.parentFile!!.list()!!.toList())
    }

    @Test
    fun theStateOfTheSyncHoldsNumbersOnly() {
        val part = DeviceJournal.syncPart(
            SyncPublicState(
                account = SyncAccount("ada@example.com", "account-1", "device-1"), error = "„Geheimplan“ could not be read",
                conflicts = listOf(SyncConflict("Geheimplan.md", "Geheimplan (Konflikt).md", "2026-12-22")),
                log = listOf(SyncLogEntry("2026-12-22", "warn", "Conflict in “Geheimplan”.")), foreignVault = "ada@example.com",
            ),
            automatic = true,
        )
        val text = part.stringify()
        noNames(text)
        assertFalse(text, text.contains("account-1") || text.contains("device-1"))
        assertEquals(true, part.bool("signedIn"))
        assertEquals(true, part.bool("hasError"))
        assertEquals(true, part.bool("otherAccountsNotes"))
        assertNotNull(part.fields["conflicts"])
    }

    @Test
    fun ofAHangOnlyThePlacesOfTheMainThreadAreTaken() {
        val trace = """
            Subject: Input dispatching timed out (Geheimplan)
            "Signal Catcher" daemon prio=10 tid=6 Runnable
              at java.lang.Other.run(Other.java:1)
            "main" prio=5 tid=1 Native
              | sysTid=1 cmdline=ch.fasrv.fanotes /storage/emulated/0/Geheimplan
              native: #00 pc 0001 /system/lib64/libc.so (read+4)
              at android.os.MessageQueue.nativePollOnce(Native method)
              at ch.fasrv.fanotes.vault.NoteStore.save(NoteStore.kt:120)
              - waiting on <0x01> (a java.lang.Object)
              at ch.fasrv.fanotes.MainActivity${'$'}onCreate${'$'}1.invoke(MainActivity.kt:400)

            "worker" prio=5 tid=2 Waiting
              at java.lang.Later.run(Later.java:1)
        """.trimIndent()
        assertEquals(
            listOf("android.os.MessageQueue.nativePollOnce", "ch.fasrv.fanotes.vault.NoteStore.save", "ch.fasrv.fanotes.MainActivity\$onCreate\$1.invoke"),
            DeviceJournal.mainThreadFrames(trace.lineSequence()),
        )
    }

    @Test
    fun offIsTheOwnersChoiceAndNoSettingChangesIt() {
        val journal = graph.deviceJournal.journal
        journal.setOn(false)
        val before = written()
        graph.writeDesk(graph.readDesk() + mapOf("audit" to "on", "audit-journal" to "on"))
        graph.deviceJournal.opened("Geheimplan.md", 1)
        assertEquals(before, written())
        assertFalse(DeviceJournal(app) { emptyList() }.journal.status().on)
        journal.setOn(true)
        assertTrue(DeviceJournal(app) { emptyList() }.journal.status().on)
    }

    @Test
    fun theMainThreadNeverWaitsForTheDisk() {
        // The hooks run on the main thread: they may only put the event in the list. A journal thread that is held shows it.
        val held = java.util.concurrent.CountDownLatch(1)
        val journal = graph.deviceJournal.journal
        val holder = Thread { journal.onOwnThread { held.await() } }.apply { start() }
        try {
            assertEquals(Looper.getMainLooper(), Looper.myLooper())
            val began = System.nanoTime()
            repeat(50) { graph.deviceJournal.opened("Note $it.md", 1); graph.deviceJournal.shown(it % 2 == 0) }
            shadowOf(Looper.getMainLooper()).idle()
            assertTrue("took ${(System.nanoTime() - began) / 1_000_000} ms", System.nanoTime() - began < 1_000_000_000)
        } finally {
            held.countDown()
            holder.join(5_000)
        }
        assertTrue(written().contains("\"e\":\"hidden\""))
    }
}

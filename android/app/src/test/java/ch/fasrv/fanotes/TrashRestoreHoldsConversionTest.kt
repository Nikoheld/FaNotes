package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.vault.NoteGate
import ch.fasrv.fanotes.vault.NoteStore
import ch.fasrv.fanotes.vault.VaultIo
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** While a note comes back from the trash, the `.fanote` conversion may take none of its files. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class TrashRestoreHoldsConversionTest {
    private val graph get() = ApplicationProvider.getApplicationContext<FaNotesApplication>().graph

    /** What the conversion asks before it takes a note (internal to core). True: it may take the note. */
    private fun conversionMayTake(gate: NoteGate, path: String): Boolean {
        val ask = NoteGate::class.java.methods.single { it.name.startsWith("convert$") }
        val nobody: (String) -> Boolean = { false }
        val taken = ask.invoke(gate, setOf(path), nobody) as Boolean
        if (taken) NoteGate::class.java.methods.single { it.name.startsWith("converted$") }.invoke(gate)
        return taken
    }

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (!until() && System.currentTimeMillis() < end) {
            shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(20))
            Thread.sleep(5)
        }
        assertTrue("timed out waiting for $what", until())
    }

    @Test
    fun noNoteIsConvertedWhileOneComesBack() {
        graph.defaultRoot.mkdirs()
        File(graph.defaultRoot, "A.md").writeText("# A\n")
        File(graph.defaultRoot, "B.md").writeText("# B\n")
        graph.writeDesk(graph.readDesk() + mapOf("last-open" to "A.md", "fanote-format" to "off"))
        val gate = graph.noteGate
        val answers = CopyOnWriteArrayList<Boolean>()
        val io = graph.vault
        graph.store = NoteStore(object : VaultIo by io {
            private fun ask(path: String) { if (watching && ("B." in path || "bundle-1" in path)) answers += conversionMayTake(gate, "B.md") }
            override fun write(path: String, bytes: ByteArray) { ask(path); io.write(path, bytes) }
            override fun move(from: String, to: String) { ask(from); io.move(from, to); ask(to) }
            override fun delete(path: String) { ask(path); io.delete(path) }
        })
        val item = graph.store.trashEntry("B.md", "bundle-1", "2026-12-24T00:00:00.000Z")
        val model = FaNotesViewModel(ApplicationProvider.getApplicationContext())
        settle("the start") { model.startupFinished && model.open.value?.path == "A.md" }
        assertTrue("free before", conversionMayTake(gate, "B.md"))
        watching = true
        model.restoreTrash(item.id, item)
        settle("the note") { model.open.value?.path == "B.md" }
        watching = false
        assertTrue("the restore was seen", answers.isNotEmpty())
        assertEquals(emptyList<Boolean>(), answers.filter { it })
        assertEquals("# B\n", File(graph.defaultRoot, "B.md").readText())
        settle("the gate to open again") { conversionMayTake(gate, "Z.md") }
    }

    @Volatile private var watching = false
}

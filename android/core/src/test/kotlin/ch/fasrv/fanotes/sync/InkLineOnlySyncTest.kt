package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.vault.NoteChanges
import ch.fasrv.fanotes.vault.NoteStore
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.TestInstance
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * A PDF drawn on in the web app: `X.famd` holds only the line that names the drawing, the strokes are in
 * `.fanotes/assets/<id>.json`. Beside a typed note of the name it is unclear whose it is, so whatever is done with one of
 * the two leaves a copy that shows the strokes, on both devices. With the real server. Made-up data.
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class InkLineOnlySyncTest {
    private var driver: DesktopDriver? = null
    private lateinit var temp: Path
    private val opened = mutableListOf<AutoCloseable>()
    private val counter = AtomicInteger()
    private val password = "korrektes Pferd Batterie Äpfel"
    private val now = "2026-12-28T08:00:00.000Z"
    private val pdf = "%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n".toByteArray()
    private val record = """{"version":1,"title":"t","paperStyle":"blank","sourceWidth":1114,"sourceHeight":1200,"createdAt":"$now","updatedAt":"$now",
        "strokes":[{"id":"p1","tool":"pen","color":"#111111","size":3,"createdAt":"$now","points":[{"x":0.2,"y":0.2,"t":0,"p":0.5}]}]}"""

    @BeforeAll
    fun startDriver() {
        val missing = DesktopDriver.unavailableReason()
        if (missing != null && System.getenv("FANOTES_CROSS_SYNC") == "required") throw AssertionError("cannot run: $missing")
        assumeTrue(missing == null, "skipped: $missing")
        temp = Files.createTempDirectory("fanotes-ink-line-only-")
        driver = DesktopDriver.start()
    }

    @AfterAll
    fun stopDriver() {
        opened.asReversed().forEach { runCatching { it.close() } }
        driver?.close()
        if (::temp.isInitialized) temp.toFile().deleteRecursively()
    }

    private fun unique(prefix: String) = "$prefix${counter.incrementAndGet()}${System.nanoTime() % 100_000}"

    /** The strokes each document in the folders of the person shows. */
    private fun shown(device: AndroidDevice): Map<String, Int> =
        device.vault.walkFiles().map { it.path }.filter { !it.startsWith(".fanotes/") && !it.endsWith(".keep") && !it.endsWith(".pdf") }
            .associateWith { NoteStore(device.vault).readNote(it).document.strokes.size }

    private fun leavesACopy(act: (NoteStore) -> Unit) {
        val user = unique("ada.")
        Desktop(driver!!, unique("Laptop"), "linux").also { it.createAccount(user, password); it.setVaultSync(true) }
        fun device(name: String) = AndroidDevice(driver!!.origin, unique(name), "android", temp.resolve(unique("d")), mergeBases = true).also { opened += it; it.login(user, password) }
        val a = device("A")
        val b = device("B")
        fun settle() = repeat(3) { a.engine.notifyLocalChange(); a.sync(); b.engine.notifyLocalChange(); b.sync() }
        a.vault.mkdir(".fanotes/assets")
        a.vault.write(".fanotes/assets/ink-p.json", record.toByteArray())
        a.vault.write("X.pdf", pdf)
        a.vault.write("X.famd", serializeFamd("<!-- fanotes-ink:ink-p -->\n", emptyFamdPayload(now)).encodeToByteArray())
        a.vault.write("X.md", "# Made-up text\n".toByteArray())
        settle()
        act(NoteStore(a.vault, changes = object : NoteChanges {
            override fun going(paths: List<String>) { a.engine.goingFrom(paths) }
            override fun gone(paths: List<String>) { a.engine.goneHere(paths) }
            override fun stayed(paths: List<String>) { a.engine.stayedHere(paths) }
        }))
        settle()
        for ((name, device) in listOf("A" to a, "B" to b)) {
            val copies = shown(device).filterKeys { it.startsWith("X (Konflikt ") && it.endsWith(".famd") }
            assertEquals(listOf(1), copies.values.toList(), "device $name shows ${shown(device)}")
        }
    }

    @Test fun theNoteGoesToTheTrash() = leavesACopy { it.trashEntry("X.md", "t", now) }
    @Test fun theNoteIsDeleted() = leavesACopy { it.delete("X.md") }
    @Test fun theNoteIsRenamed() = leavesACopy { it.rename("X.md", "Y") }
    @Test fun theNoteIsMoved() = leavesACopy { it.createFolder("", "F"); it.moveEntry("X.md", "F") }
    @Test fun thePdfIsRenamed() = leavesACopy { it.rename("X.pdf", "Y") }
    @Test fun thePdfIsMoved() = leavesACopy { it.createFolder("", "F"); it.moveEntry("X.pdf", "F") }
}

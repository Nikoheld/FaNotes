package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.vault.newMarkdownFanote
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * The app starts with working copies left on disk. What the start does is what `startFanoteUpkeep` does: recover, then
 * pack what is due. No edit may be lost or end up only out of sight, a note that was not edited stays byte for byte, a
 * clean copy makes no conflict copy and no recovery copy, and a second start does nothing more. Work of a copy whose
 * session.json was cut off is in the list of recovery copies, once. Rows go to `build/leftover.tsv`.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class LeftoverWorkingCopyTest {
    private val generator = LeftoverSupport.generator
    private val created = "2026-12-10T08:00:00.000Z"
    private val vault get() = File(LeftoverSupport.app.filesDir, "vault")
    private val kept get() = File(LeftoverSupport.app.filesDir, "note-recovery")
    private val sessions get() = File(LeftoverSupport.app.noBackupFilesDir, "fanote-work")

    private enum class Edit { NONE, SAVED }
    private enum class Elsewhere { NOTHING, SAME_NOTE, LATER_NOTE, EARLIER_NOTE }
    private enum class Damage { NONE, OLD_VERSION, CUT_OFF, NOTE_FOLDER, NOTE_FOLDER_EDITED }

    private fun archive(text: String, at: String) = newMarkdownFanote("Zelle", text.toByteArray(), generator, at)

    private fun start(): CompanionGraph {
        val graph = ReaderFixture(LeftoverSupport.app).model().graph
        LeftoverSupport.await("start") { graph.fanoteWorkspace.recover(); graph.packDueFanotes() }
        return graph
    }

    /** Every file of the vault and of the working copies, by content: a second start must leave all of it as it is. */
    private fun snapshot(): Map<String, String> = listOf("vault" to vault, "work" to sessions, "kept" to kept).flatMap { (label, root) ->
        root.walkTopDown().filter { it.isFile }.map { "$label/${it.relativeTo(root).path}" to LeftoverSupport.sha(it.readBytes()) }.toList()
    }.toMap()

    private fun texts(folder: File) = folder.walkTopDown().filter { it.isFile && it.name.endsWith(".fanote") }
        .associate { it.relativeTo(folder).path to it.readBytes() }

    private fun run(index: Int, edit: Edit, elsewhere: Elsewhere, damage: Damage): Pair<String, String> {
        vault.deleteRecursively(); sessions.deleteRecursively(); kept.deleteRecursively(); vault.mkdirs()
        val path = "r$index/Zelle.fanote"
        val file = File(vault, path).also { it.parentFile.mkdirs() }
        file.writeBytes(archive("# Zelle\n\nVorlage\n", created))
        val graph = ReaderFixture(LeftoverSupport.app).model().graph
        val note = LeftoverSupport.await("open") { graph.store.readNote(path) }
        val mine = ArrayList<String>()
        if (edit == Edit.SAVED) {
            LeftoverSupport.await("save") { graph.store.save(note, note.document, note.markdown + "MINE-SAVED\n", guardDisk = true) }
            mine += "MINE-SAVED"
        }
        val other = when (elsewhere) {
            Elsewhere.NOTHING -> null
            Elsewhere.SAME_NOTE -> archive("# Zelle\n\nVorlage\nTHEIRS\n", created)
            Elsewhere.LATER_NOTE -> archive("# Zelle\n\nTHEIRS\n", "2026-12-20T08:00:00.000Z")
            Elsewhere.EARLIER_NOTE -> archive("# Zelle\n\nTHEIRS\n", "2026-12-01T08:00:00.000Z")
        }
        if (damage == Damage.NOTE_FOLDER || damage == Damage.NOTE_FOLDER_EDITED) {
            // The running app sees the later note at its next pack: the old working copy moves to its own folder.
            file.writeBytes(other!!)
            LeftoverSupport.await("pack") { graph.fanoteWorkspace.pack(path, force = true) }
            val aside = sessions.listFiles()!!.single { "-note-" in it.name }
            if (damage == Damage.NOTE_FOLDER_EDITED) {
                // Killed between the editor's last save into the old copy and the conflict copy of it.
                val tree = aside.resolve("tree").walkTopDown().single { it.name == "Zelle.md" }
                tree.writeText(tree.readText() + "MINE-LATE\n")
                val meta = aside.resolve("session.json")
                meta.writeText(meta.readText().replace("\"dirty\":false", "\"dirty\":true").replace("\"dirty\": false", "\"dirty\": true"))
                check("true" in meta.readText())
                mine += "MINE-LATE"
            }
        } else {
            if (other != null) file.writeBytes(other)
            val meta = sessions.walkTopDown().single { it.name == "session.json" }
            if (damage == Damage.OLD_VERSION) {
                val text = meta.readText()
                val stripped = text.replace(Regex("\"archiveSeenAt\"\\s*:\\s*-?\\d+\\s*,?"), "")
                check(stripped != text || "archiveSeenAt" !in text)
                meta.writeText(stripped)
            }
            if (damage == Damage.CUT_OFF) meta.writeText(meta.readText().let { it.substring(0, it.length / 2) })
        }
        val before = texts(file.parentFile)
        val untouched = before["Zelle.fanote"]!!

        start()
        val after = texts(file.parentFile)
        val once = snapshot()
        val second = start()
        val twice = snapshot()
        // Then the user opens the note, as they would.
        val shown = runCatching { LeftoverSupport.await("open again") { second.store.readNote(path) }.markdown }.getOrElse { "cannot open: ${it.javaClass.simpleName}" }
        LeftoverSupport.await("pack") { second.packFanotes() }

        val held = texts(file.parentFile).mapValues { LeftoverSupport.read(it.value).markdown }
        val listed = second.noteRecovery.list().map { copy -> second.noteRecovery.read(copy).markdown }
        val problems = ArrayList<String>()
        for (mark in mine) {
            val visible = held.values.count { mark in it } + listed.count { mark in it }
            if (visible == 0) {
                val inWork = sessions.walkTopDown().any { it.isFile && it.name == "Zelle.md" && mark in it.readText() }
                problems += if (inWork) "ONLY-IN-WORK-FOLDER $mark" else "LOST $mark"
            }
            if (listed.count { mark in it } > 1) problems += "LISTED-TWICE $mark"
            if (held.values.any { it.split(mark).size > 2 }) problems += "TWICE $mark"
        }
        if (other != null && held.values.none { "THEIRS" in it }) problems += "OTHER-VERSION-GONE"
        val copies = after.keys - "Zelle.fanote"
        val dirty = mine.isNotEmpty()
        if (!dirty && copies.any { it !in before }) problems += "COPY-FOR-A-CLEAN-ONE ${copies.size}"
        if (!dirty && listed.isNotEmpty()) problems += "RECOVERY-COPY-FOR-A-CLEAN-ONE"
        if (!dirty && !after["Zelle.fanote"].contentEquals(untouched)) problems += "UNEDITED-NOTE-CHANGED"
        if ((elsewhere == Elsewhere.LATER_NOTE || elsewhere == Elsewhere.EARLIER_NOTE)) {
            if (after["Zelle.fanote"] == null || !after["Zelle.fanote"].contentEquals(untouched)) problems += "OTHER-NOTE-CHANGED"
        }
        if (once != twice) {
            val diff = (once.keys + twice.keys).filter { once[it] != twice[it] }
            problems += "SECOND-START-CHANGED ${diff.take(4)}"
        }
        val detail = "after start: " + held.entries.sortedBy { it.key }.joinToString(" ") { (name, text) ->
            "[${if (name == "Zelle.fanote") "note" else "copy"}: ${text.lines().filter { it.startsWith("MINE") || it.startsWith("THEIRS") || it.startsWith("Vorlage") }}]"
        } + " work=${sessions.listFiles()?.map { it.name.substringAfter('-', "live").substringBefore("-1") }}" + " shown=${shown.lines().filter { it.isNotBlank() }.drop(1)}"
        return (if (problems.isEmpty()) "OK" else problems.joinToString("; ")) to detail
    }

    @Test
    fun leftoverWorkingCopiesAtAppStart() {
        LeftoverSupport.setUp()
        val cases = ArrayList<Triple<Edit, Elsewhere, Damage>>()
        for (damage in listOf(Damage.NONE, Damage.OLD_VERSION, Damage.CUT_OFF)) for (edit in Edit.entries) for (elsewhere in Elsewhere.entries) {
            cases += Triple(edit, elsewhere, damage)
        }
        cases += Triple(Edit.NONE, Elsewhere.LATER_NOTE, Damage.NOTE_FOLDER)
        cases += Triple(Edit.SAVED, Elsewhere.LATER_NOTE, Damage.NOTE_FOLDER)
        cases += Triple(Edit.NONE, Elsewhere.LATER_NOTE, Damage.NOTE_FOLDER_EDITED)
        cases += Triple(Edit.SAVED, Elsewhere.LATER_NOTE, Damage.NOTE_FOLDER_EDITED)
        val rows = StringBuilder()
        val red = ArrayList<String>()
        cases.forEachIndexed { index, (edit, elsewhere, damage) ->
            val name = "$edit $elsewhere $damage"
            val (verdict, detail) = runCatching { run(index, edit, elsewhere, damage) }.getOrElse { "SETUP ${it.javaClass.simpleName}: ${it.message?.take(160)}" to "" }
            rows.append("$name\t$verdict\t$detail\n")
            File("build/leftover.tsv").also { it.parentFile.mkdirs() }.writeText(rows.toString())
            if (verdict != "OK") red += "$name: $verdict"
        }
        assertEquals(red.joinToString("\n"), 0, red.size)
    }
}

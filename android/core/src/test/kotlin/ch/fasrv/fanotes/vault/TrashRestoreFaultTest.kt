package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.noteInkId
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import java.io.IOException
import java.nio.file.Files
import java.security.MessageDigest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

private const val NOW = "2026-12-21T10:00:00.000Z"
private const val SIDE = ".fanotes/pdf-side/Math/Doc.pdf.famd"

/** A process that is killed: nothing after it runs, not even the clean-up. */
private class Killed : Error("killed")

private enum class Fault { FAIL_BEFORE, FAIL_AFTER, KILL_BEFORE, KILL_AFTER, FAIL_FROM }

/** Lets one storage operation go wrong: the [at]th, or with FAIL_FROM every move and write from there on. */
private class Faulty(private val inner: VaultIo, private val fault: Fault, private val at: Int) : VaultIo by inner {
    private var count = 0
    private var dead = false
    var fired = false
        private set

    private fun <T> op(changes: Boolean, run: () -> T): T {
        if (dead) throw Killed()
        count++
        if (fault == Fault.FAIL_FROM) {
            if (count >= at && changes) {
                fired = true
                throw IOException("Test: fails from $at")
            }
            return run()
        }
        if (count != at) return run()
        fired = true
        if (fault == Fault.KILL_BEFORE) dead = true
        if (fault == Fault.KILL_BEFORE || fault == Fault.FAIL_BEFORE) throw IOException("Test: before $at")
        val result = run()
        if (fault == Fault.KILL_AFTER) dead = true
        throw IOException("Test: after $result")
    }

    override fun read(path: String) = op(false) { inner.read(path) }
    override fun openInput(path: String) = op(false) { inner.openInput(path) }
    override fun write(path: String, bytes: ByteArray) = op(true) { inner.write(path, bytes) }
    override fun delete(path: String) = op(false) { inner.delete(path) }
    override fun move(from: String, to: String) = op(true) { inner.move(from, to) }
    override fun exists(path: String) = op(false) { inner.exists(path) }
    override fun list(directory: String) = op(false) { inner.list(directory) }
    override fun list(directory: VaultEntry) = list(directory.path)
    override fun walkFiles() = op(false) { inner.walkFiles() }
    override fun mkdir(path: String) = op(false) { inner.mkdir(path) }
}

/** What is trashed. */
private enum class Kind(val target: String) {
    NOTE("Math/Algebra.md"),
    PDF("Math/Doc.pdf"),
    HANDWRITING("Math/Frei.famd"),
    ARCHIVE("Math/Conv.fanote"),
    FOLDER("Math"),
}

/** The new note of the old name that appears between a failed restore and the next one. */
private enum class Between { NONE, TEXT, HANDWRITTEN, PDF, BLANK }

/**
 * A fault at every operation of a restore (and of a trash), then a new note of the old name, then restore again. The
 * old files must all be there, each note's files under one name, and nothing of the new note may change or be joined.
 */
class TrashRestoreFaultTest {
    private fun sha(bytes: ByteArray) = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

    private fun draw(store: NoteStore, path: String, text: String, color: String) {
        val note = store.readNote(path)
        val session = InkSession(note.document)
        session.beginStroke()
        session.addSample(StrokePoint(0.2, 0.3, 1.0, 0.8, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = color), NOW)
        store.save(note, session.document, text)
    }

    private fun build(): DirectoryVault {
        val vault = DirectoryVault(Files.createTempDirectory("fanotes-trash-fault"))
        val store = NoteStore(vault)
        draw(store, store.createMarkdown("Math", "Algebra"), "Alt\n", "#111111")
        draw(store, store.createMarkdown("Math/Sub", "Tief"), "Tief\n", "#222222")
        vault.write("Math/Doc.pdf", "%PDF-1.4 old".encodeToByteArray())
        vault.write("Math/Doc.famd", "<!-- fanotes-ink:old-pdf -->\n".encodeToByteArray())
        vault.write(SIDE, "old side pages".encodeToByteArray())
        draw(store, store.createMarkdown("Math", "Frei"), "Frei\n", "#333333")
        vault.delete("Math/Frei.md")
        vault.write("Math/Conv.fanote", "PK-old-archive".encodeToByteArray())
        return vault
    }

    private fun files(vault: DirectoryVault) = vault.walkFiles().map { it.path }.filter { !it.contains("history") }

    /** `Math/Doc 2.pdf`, its side pages and its `.famd` belong to the name `Math/Doc 2`. */
    private fun stem(path: String): String {
        val plain = path.removePrefix(".fanotes/pdf-side/").removeSuffix(".famd").let { if (path.startsWith(".fanotes/pdf-side/")) it.removeSuffix(".pdf") else path }
        return plain.substringBeforeLast('.')
    }

    private fun isNoteFile(path: String) = !path.startsWith(".fanotes/") || path.startsWith(".fanotes/pdf-side/")

    /** A new note of the trashed name, made in the app where it lets one, otherwise (as a sync would) into free places. */
    private fun newNote(vault: DirectoryVault, kind: Kind, between: Between): Map<String, String> {
        val before = files(vault).toSet()
        val store = NoteStore(vault)
        val leaf = if (kind == Kind.FOLDER) "Algebra" else kind.target.substringAfterLast('/').substringBeforeLast('.')
        val stem = "Math/$leaf"
        fun arrive(path: String, text: String) {
            if (!vault.exists(path)) vault.write(path, text.encodeToByteArray())
        }
        val made = runCatching {
            when (between) {
                Between.NONE -> {}
                Between.TEXT -> store.createMarkdown("Math", leaf).let { path -> store.readNote(path).let { store.save(it, it.document, "Ganz neu\n") } }
                Between.HANDWRITTEN -> draw(store, store.createMarkdown("Math", leaf), "Neu\n", "#999999")
                Between.BLANK -> store.createMarkdown("Math", leaf)
                Between.PDF -> {
                    check(listOf(".md", ".famd", ".pdf", ".fanote").none { vault.exists(stem + it) })
                    arrive("$stem.pdf", "%PDF-1.4 NEW")
                    arrive("$stem.famd", "<!-- fanotes-ink:new-pdf -->\n")
                }
            }
        }
        if (made.isFailure) when (between) {
            Between.TEXT -> arrive("$stem.md", "Ganz neu, ohne Marke\n")
            Between.HANDWRITTEN -> {
                arrive("$stem.md", "Neu\n\n<!-- fanotes-ink:new-hand -->\n")
                arrive("$stem.famd", "new strokes\n<!-- fanotes-ink:new-hand -->\n")
            }
            Between.PDF -> {
                arrive("$stem.pdf", "%PDF-1.4 NEW")
                arrive("$stem.famd", "<!-- fanotes-ink:new-pdf -->\n")
            }
            Between.BLANK -> arrive("$stem.md", "")
            Between.NONE -> {}
        }
        return files(vault).filter { it !in before && isNoteFile(it) }.associateWith { sha(vault.read(it)!!) }
    }

    /** Runs one fault point; false when the operation count is past the end. */
    private fun run(phase: String, kind: Kind, fault: Fault, at: Int, between: Between, problems: MutableList<String>): Boolean {
        val vault = build()
        // The text, side pages and ink of every old file, by where they were.
        val old = files(vault).filter { isNoteFile(it) }.associateWith { sha(vault.read(it)!!) }
        val faulty: Faulty
        if (phase == "trash") {
            faulty = Faulty(vault, fault, at)
            runCatching { NoteStore(faulty).trashEntry(kind.target, "t1", NOW) }
        } else {
            NoteStore(vault).trashEntry(kind.target, "t1", NOW)
            faulty = Faulty(vault, fault, at)
            runCatching { NoteStore(faulty).restoreTrash("t1") }
        }
        if (!faulty.fired) return false
        val store = NoteStore(vault)
        // A note with nothing left in the bundle is back (or never left): what arrives beside it then is not the restore's concern.
        val unfinished = if (store.listTrash().isEmpty()) emptySet() else files(vault).filter { it.startsWith(".fanotes/trash/t1/") }
            .map { stem(it.removePrefix(".fanotes/trash/t1/")) }.toSet()
        val new = newNote(vault, kind, between)
        repeat(2) { for (item in store.listTrash()) runCatching { store.restoreTrash(item.id) }.onFailure { problems += "$phase $kind $fault#$at $between: restore threw $it" } }

        val tag = "$phase $kind $fault#$at $between"
        for ((path, hash) in new) if (!vault.exists(path) || sha(vault.read(path)!!) != hash) problems += "$tag: the new note's $path changed"
        val present = files(vault).filter { isNoteFile(it) || it.startsWith(".fanotes/trash/") }
            .filter { it !in new }.associateWith { sha(vault.read(it)!!) }
        for ((path, hash) in old) if (hash !in present.values) problems += "$tag: $path is gone"
        // Every old note's files are under one name, and no name holds old and new files.
        val placed = present.filterKeys { !it.startsWith(".fanotes/trash/") }
        for ((name, parts) in old.entries.groupBy { stem(it.key) }) {
            val now = parts.mapNotNull { part -> placed.entries.firstOrNull { it.value == part.value }?.key?.let(::stem) }.distinct()
            if (now.size > 1) problems += "$tag: $name is split over $now"
        }
        val newStems = new.keys.map(::stem).toSet()
        for ((path, hash) in placed) if (stem(path) in newStems && old.entries.any { it.value == hash && stem(it.key) in unfinished }) {
            problems += "$tag: $path joined the new note"
        }
        if (store.listTrash().isNotEmpty()) problems += "$tag: still listed, ${files(vault).filter { it.startsWith(".fanotes/trash/t1") }}"
        return true
    }

    private fun sweep(phase: String, kind: Kind) {
        val problems = ArrayList<String>()
        for (fault in Fault.entries) for (between in Between.entries) {
            var at = 1
            while (at < 300 && run(phase, kind, fault, at, between, problems)) at++
            assertTrue(at > 1 && at < 300, "$phase $kind $fault ran ${at - 1} fault points")
        }
        assertTrue(problems.isEmpty(), "${problems.size} problems\n" + problems.take(25).joinToString("\n"))
    }

    @Test fun restoreOfANoteSurvivesEveryFault() = sweep("restore", Kind.NOTE)
    @Test fun restoreOfAPdfNoteSurvivesEveryFault() = sweep("restore", Kind.PDF)
    @Test fun restoreOfAHandwritingOnlyNoteSurvivesEveryFault() = sweep("restore", Kind.HANDWRITING)
    @Test fun restoreOfAFanoteSurvivesEveryFault() = sweep("restore", Kind.ARCHIVE)
    @Test fun restoreOfAFolderSurvivesEveryFault() = sweep("restore", Kind.FOLDER)
    @Test fun aNoteWhoseTrashFailedSurvivesEveryFault() = sweep("trash", Kind.NOTE)
    @Test fun aPdfNoteWhoseTrashFailedSurvivesEveryFault() = sweep("trash", Kind.PDF)
    @Test fun aHandwritingOnlyNoteWhoseTrashFailedSurvivesEveryFault() = sweep("trash", Kind.HANDWRITING)
    @Test fun aFanoteWhoseTrashFailedSurvivesEveryFault() = sweep("trash", Kind.ARCHIVE)
    @Test fun aFolderWhoseTrashFailedSurvivesEveryFault() = sweep("trash", Kind.FOLDER)

    /** The reviewer's case: the restore dies before the `.famd`, a plain note takes the name, drawing in it follows. */
    @Test
    fun aPlainNoteMadeAfterAFailedRestoreNeverGetsTheOldStrokes() {
        var at = 1
        while (at < 300) {
            val vault = build()
            val store = NoteStore(vault)
            store.trashEntry("Math/Algebra.md", "t1", NOW)
            val faulty = Faulty(vault, Fault.KILL_BEFORE, at)
            runCatching { NoteStore(faulty).restoreTrash("t1") }
            if (!faulty.fired) break
            val new = runCatching { store.createMarkdown("Math", "Algebra") }.getOrNull()
            if (new != null) {
                store.readNote(new).let { store.save(it, it.document, "Ganz neue Notiz\n") }
                val restored = store.restoreTrash("t1")
                assertEquals(emptyList(), store.readNote(new).document.strokes.map { it.color }, "kill before $at")
                assertEquals(listOf("#111111"), store.readNote(restored).document.strokes.map { it.color }, "kill before $at")
                draw(store, new, "Ganz neue Notiz\n", "#999999")
                assertEquals(listOf("#111111"), store.readNote(restored).document.strokes.map { it.color }, "kill before $at")
                assertTrue(noteInkId(vault.read(restored)!!.decodeToString()) != noteInkId(vault.read(new)!!.decodeToString()))
            }
            at++
        }
        assertTrue(at > 5)
    }

    @Test
    fun aPdfWhoseTrashWasKilledBeforeItsHandwritingMovedComesBackBesideIt() {
        val vault = build()
        var moves = 0
        val dying = object : VaultIo by vault {
            override fun move(from: String, to: String) {
                if (moves++ >= 1) throw IOException("Test: killed")
                vault.move(from, to)
            }
        }
        assertFailsWith<IOException> { NoteStore(dying).trashEntry("Math/Doc.pdf", "t1", NOW) }
        assertEquals("Math/Doc.pdf", NoteStore(vault).restoreTrash("t1"))
        assertTrue(vault.exists("Math/Doc.famd") && vault.exists(SIDE))
        assertFalse(files(vault).any { it.startsWith("Math/Doc 2") })
    }

    /** Folder links follow the app's own changes: a trash that was put back is none, a part that changes its name is one. */
    @Test
    fun trashAndRestoreTellWhatMovedAmongTheUsersFiles() {
        val vault = build()
        val told = ArrayList<Pair<String, String?>>()
        val changes = object : NoteChanges {
            override fun moving(from: String, to: String?, move: () -> Unit) {
                move()
                told += from to to
            }
        }
        val full = object : VaultIo by vault {
            override fun write(path: String, bytes: ByteArray) {
                if (path == ".fanotes/trash/index.json") throw IOException("Test: disk full")
                vault.write(path, bytes)
            }
        }
        assertFailsWith<IOException> { NoteStore(full, changes = changes).trashEntry("Math/Algebra.md", "t0", NOW) }
        assertTrue(vault.exists("Math/Algebra.md") && vault.exists("Math/Algebra.famd"))
        assertEquals(emptyList(), told)

        NoteStore(vault, changes = changes).trashEntry("Math/Algebra.md", "t1", NOW)
        assertEquals(listOf<Pair<String, String?>>("Math/Algebra.md" to null), told)
        told.clear()

        var out = 0
        val dying = object : VaultIo by vault {
            override fun move(from: String, to: String) {
                if (!to.startsWith(".fanotes/") && out++ >= 1) throw IOException("Test: killed")
                vault.move(from, to)
            }
        }
        assertFailsWith<IOException> { NoteStore(dying, changes = changes).restoreTrash("t1") }
        val back = listOf("famd", "md").single { vault.exists("Math/Algebra.$it") }
        val other = if (back == "famd") "md" else "famd"
        vault.write("Math/Algebra.$other", "fremd\n".encodeToByteArray())
        assertEquals("Math/Algebra 2.md", NoteStore(vault, changes = changes).restoreTrash("t1"))
        assertEquals(listOf<Pair<String, String?>>("Math/Algebra.$back" to "Math/Algebra 2.$back"), told)
    }

    @Test
    fun anEntryWithNothingLeftIsDroppedFromTheList() {
        for (kind in listOf(Kind.NOTE, Kind.FOLDER)) {
            val vault = build()
            NoteStore(vault).trashEntry(kind.target, "t1", NOW)
            // Everything moves back, then the bundle cannot be deleted.
            val stuck = object : VaultIo by vault {
                override fun delete(path: String) = throw IOException("Test: busy")
            }
            assertFailsWith<IOException> { NoteStore(stuck).restoreTrash("t1") }
            assertTrue(vault.exists(kind.target))
            assertEquals(emptyList(), NoteStore(vault).listTrash(), "$kind")
            assertFalse(vault.exists(".fanotes/trash/t1"))
        }
    }

    @Test
    fun anEntryThatCannotBeReadStaysInTheList() {
        val vault = build()
        NoteStore(vault).trashEntry("Math/Algebra.md", "t1", NOW)
        val away = object : VaultIo by vault {
            override fun list(directory: String): List<VaultEntry> =
                if (directory.startsWith(".fanotes/trash/t1")) throw IOException("Test: unreadable") else vault.list(directory)
            override fun list(directory: VaultEntry): List<VaultEntry> = list(directory.path)
        }
        assertEquals(listOf("t1"), NoteStore(away).listTrash().map { it.id })
        val empty = build()
        NoteStore(empty).createFolder("", "Leer")
        empty.delete("Leer/.keep")
        NoteStore(empty).trashEntry("Leer", "e1", NOW)
        assertEquals(listOf("e1"), NoteStore(empty).listTrash().map { it.id }, "an empty folder is an entry")
    }

    @Test
    fun anOldBundleWithoutRecordAndIndexIsListed() {
        for ((kind, path) in listOf(Kind.NOTE to "Math/Algebra.md", Kind.PDF to "Math/Doc.pdf", Kind.FOLDER to "Math")) {
            val vault = build()
            NoteStore(vault).trashEntry(kind.target, "t1", NOW)
            vault.delete(".fanotes/trash/t1/$TRASH_META")
            vault.delete(TRASH_INDEX)
            vault.mkdir(".fanotes/trash/sync")
            vault.write(".fanotes/trash/sync/1/Math/Alt.md", "from sync".encodeToByteArray())
            val store = NoteStore(vault)
            assertEquals(listOf(path), store.listTrash().map { it.path }, "$kind")
            assertEquals(path, store.restoreTrash("t1"))
            assertTrue(vault.exists(kind.target))
        }
    }

    /** Android's storage can answer for a folder it cannot read as for an empty one, without an error. */
    private fun blind(vault: DirectoryVault, folder: String) = object : VaultIo by vault {
        override fun list(directory: String) = if (directory.trim('/') == folder) emptyList() else vault.list(directory)
        override fun list(directory: VaultEntry) = list(directory.path)
        override fun walkFiles() = vault.walkFiles().filter { !it.path.startsWith("$folder/") }
    }

    @Test
    fun aFolderThatAnswersEmptyNeverCostsATrashedNote() {
        val bundle = ".fanotes/trash/t1"
        for (kind in listOf(Kind.NOTE, Kind.PDF, Kind.FOLDER)) for (folder in listOf(".fanotes/trash", bundle, "$bundle/Math", "$bundle/Math/Sub")) {
            val vault = build()
            val old = files(vault).filter { isNoteFile(it) }.associateWith { sha(vault.read(it)!!) }
            NoteStore(vault).trashEntry(kind.target, "t1", NOW)
            val inTrash = files(vault).filter { it.startsWith("$bundle/") }
            NoteStore(blind(vault, folder)).listTrash()
            NoteStore(blind(vault, folder)).listTrash()
            assertTrue(files(vault).containsAll(inTrash), "$kind $folder: listed")
            if (kind == Kind.NOTE && folder == bundle) assertEquals(1, NoteStore(blind(vault, folder)).hiddenTrash())
            assertEquals(0, NoteStore(vault).hiddenTrash(), "$kind $folder")
            assertEquals(listOf("t1"), NoteStore(vault).listTrash().map { it.id }, "$kind $folder")
            // A restore that saw only a part of it keeps the rest, and that part is back in the list once it can be read.
            runCatching { NoteStore(blind(vault, folder)).restoreTrash("t1") }
            for (item in NoteStore(vault).listTrash()) NoteStore(vault).restoreTrash(item.id)
            val now = files(vault).filter { isNoteFile(it) }.map { sha(vault.read(it)!!) }
            assertTrue(now.containsAll(old.values), "$kind $folder: ${files(vault)}")
            assertEquals(emptyList(), NoteStore(vault).listTrash(), "$kind $folder")
        }
    }

    /** The shared storage moves nothing, and reports nothing, when it cannot find the source. */
    @Test
    fun aMoveThatDoesNothingKeepsTheFileInTheTrash() {
        for (kind in listOf(Kind.NOTE, Kind.PDF, Kind.ARCHIVE, Kind.FOLDER)) {
            var stuck = 0
            while (true) {
                val vault = build()
                val old = files(vault).filter { isNoteFile(it) }.associateWith { sha(vault.read(it)!!) }
                NoteStore(vault).trashEntry(kind.target, "t1", NOW)
                var moves = 0
                val idle = object : VaultIo by vault {
                    override fun move(from: String, to: String) {
                        if (moves++ != stuck) vault.move(from, to)
                    }
                }
                val tried = runCatching { NoteStore(idle).restoreTrash("t1") }
                if (moves <= stuck) break
                tried.onSuccess { assertTrue(vault.exists(it), "$kind $stuck: $it") }
                val store = NoteStore(vault)
                assertEquals(listOf("t1"), store.listTrash().map { it.id }, "$kind $stuck")
                store.restoreTrash("t1")
                assertEquals(old, files(vault).filter { isNoteFile(it) }.associateWith { sha(vault.read(it)!!) }, "$kind $stuck")
                assertFalse(vault.exists(".fanotes/trash/t1"), "$kind $stuck")
                stuck++
            }
            assertTrue(stuck > 0)
        }
    }

    /** Moves like the shared storage: a file only under the name it has, through the app's own [moveUnderName]. */
    private class SharedStorage(private val vault: DirectoryVault, private val killAt: Int) : VaultIo by vault {
        private var step = 0
        val fired get() = step >= killAt

        private fun op(from: String, to: String): Boolean {
            if (++step >= killAt) throw Killed()
            vault.move(from, to)
            return true
        }

        override fun write(path: String, bytes: ByteArray) = if (fired) throw Killed() else vault.write(path, bytes)
        override fun delete(path: String) = if (fired) throw Killed() else vault.delete(path)

        override fun move(from: String, to: String) {
            val here = from.substringBeforeLast('/', "")
            val there = to.substringBeforeLast('/', "")
            var held = from
            moveUnderName(
                from.substringAfterLast('/'), to.substringAfterLast('/'),
                { vault.exists("$here/$it") }, { vault.exists("$there/$it") },
                { name -> op(held, "$here/$name").also { held = "$here/$name" } },
                { op(held, "$there/${held.substringAfterLast('/')}") },
                { a, b -> op("$there/$a", "$there/$b") },
            )
        }
    }

    /** Two PDFs of the same bytes, two empty texts, and a kill between every rename and move, the last one included. */
    @Test
    fun equalFilesKeepTheirOwnHandwritingWhenKilledBetweenRenameAndMove() {
        val old = linkedMapOf(
            "M/a.pdf" to "%PDF same", "M/a.famd" to "a <!-- fanotes-ink:a -->\n",
            "M/b.pdf" to "%PDF same", "M/b.famd" to "b <!-- fanotes-ink:b -->\n",
            "M/c.md" to "", "M/c.famd" to "c <!-- fanotes-ink:c -->\n",
            "M/d.md" to "", "M/d.famd" to "d <!-- fanotes-ink:d -->\n",
        )
        var at = 1
        while (at < 60) {
            val vault = DirectoryVault(Files.createTempDirectory("fanotes-trash-twins"))
            old.forEach { (path, text) -> vault.write(path, text.encodeToByteArray()) }
            NoteStore(vault).trashEntry("M", "t1", NOW)
            // The folder is there again after a first try, with other notes of three of the names.
            runCatching { NoteStore(SharedStorage(vault, 1)).restoreTrash("t1") }
            val new = listOf("M/a.famd", "M/b.famd", "M/d.famd").associateWith { "new $it" }
            new.forEach { (path, text) -> if (!vault.exists(path)) vault.write(path, text.encodeToByteArray()) }
            val dying = SharedStorage(vault, at)
            runCatching { NoteStore(dying).restoreTrash("t1") }
            val store = NoteStore(vault)
            for (item in store.listTrash()) store.restoreTrash(item.id)
            fun text(path: String) = vault.read(path)?.decodeToString()
            for ((path, text) in new) assertEquals(text, text(path), "kill $at")
            for ((path, ink) in old.filterKeys { it.endsWith(".famd") }) {
                val back = files(vault).single { text(it) == ink }
                val main = old.keys.single { it != path && it.startsWith(path.removeSuffix("famd")) }
                assertEquals(old[main], text(back.removeSuffix("famd") + main.substringAfterLast('.')), "kill $at: $path is $back in ${files(vault)}")
            }
            assertEquals(old.size + new.size, files(vault).count { isNoteFile(it) }, "kill $at: ${files(vault)}")
            if (!dying.fired) break
            at++
        }
        assertTrue(at in 9..59, "kills: $at")
    }

    /** A provider that moves a file only under its own name, and refuses when that name is taken there. */
    @Test
    fun aMoveToAnotherNameNeverRenamesTheFileThatWasThere() {
        val source = linkedMapOf("A.md" to "ours")
        val target = linkedMapOf("A.md" to "theirs")
        var at = source
        var held = "A.md"
        fun rename(to: String): Boolean {
            at[to] = at.remove(held)!!
            held = to
            return true
        }
        moveUnderName(
            name = "A.md",
            newName = "A 2.md",
            sourceHas = { it in source },
            targetHas = { it in target },
            renameInSource = ::rename,
            move = {
                check(held !in target) { "Already exists" }
                target[held] = source.remove(held)!!
                at = target
            },
            renameInTarget = { _, to -> rename(to) },
        )
        assertEquals(mapOf("A.md" to "theirs", "A 2.md" to "ours"), target)
        assertTrue(source.isEmpty())
    }
}

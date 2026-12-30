package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.attachWorksheetToOpenNote
import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.parseJson
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals

/** A text note beside an inked PDF, saved as the tablet does it: boxes, links and pictures are in the note's payload already. Made-up data. */
class PdfInkBoxLossTest {
    private val now = "2026-12-28T08:00:00.000Z"
    private fun shared() = DirectoryVault(Files.createTempDirectory("pdf-ink-box")).also { disk ->
        val payload = emptyFamdPayload(now)
        payload.fields["ink"] = parseJson("""{"version":1,"title":"t","paperStyle":"blank","sourceWidth":1114,"sourceHeight":1200,"createdAt":"$now","updatedAt":"$now","pdfLayout":{"column":760,"top":20,"gap":14,"border":1},"strokes":[{"id":"p1","tool":"pen","color":"#111111","size":3,"createdAt":"$now","points":[{"x":0.2,"y":0.2,"t":0,"p":0.5}]}]}""")
        disk.write("X.md", "# Text\n".encodeToByteArray()); disk.write("X.pdf", FanoteTestVault.pdfBytes)
        disk.write("X.famd", serializeFamd("<!-- fanotes-ink:ink-p -->\n", payload).encodeToByteArray())
    }

    @Test
    fun whatTheTabletPutsIntoThePayloadIsSaved() {
        val added = mapOf(
            "textFields" to """[{"id":"box-1","page":1,"x":0.1,"y":0.4,"width":0.3,"text":"Kern","fontSize":16}]""",
            "noteLinks" to """[{"id":"l1","target":"Y.md","page":1,"x":0.2,"y":0.2,"style":"text"}]""",
            "annotations" to """[{"id":"a1","kind":"image","page":1,"x":0.1,"y":0.1,"width":0.2,"height":0.2}]""",
        )
        val lost = added.filter { (key, value) ->
            val store = NoteStore(shared())
            val open = store.readNote("X.md")
            val payload = open.payload.deepCopy() as JsonValue.Obj
            payload.put(key, parseJson(value))
            store.save(open.copy(payload = payload), open.document, open.markdown, now, guardDisk = true)
            store.readNote("X.md").payload.array(key)?.items?.size != 1
        }.keys
        assertEquals(emptySet(), lost)
    }

    /** A worksheet brings an ink line into the text. Without handwriting of its own the note could not be saved after the conversion. */
    @Test
    fun aWorksheetNoteCanBeSavedAfterTheConversion() {
        val disk = shared()
        val store = NoteStore(disk)
        val open = store.readNote("X.md")
        store.save(open, open.document, attachWorksheetToOpenNote(open.markdown, "ws-1", open.inkId), now, guardDisk = true)
        FanoteMigration(disk, Files.createTempDirectory("pdf-ink-box-work").toFile(), FanoteTestVault.generator, busyWaitMs = 0).run()
        val workspace = FanoteWorkspace(disk, Files.createTempDirectory("pdf-ink-box-open").toFile(), FanoteWorkspaceOptions(FanoteTestVault.generator, writable = { true }))
        assertEquals(false, NoteStore(disk, fanote = workspace).readNote("X (2).fanote").inkPending)
    }

    private val items = mapOf(
        "textFields" to """[{"id":"it-1","page":1,"x":0.1,"y":%s,"width":0.3,"text":"Kern","fontSize":16}]""",
        "noteLinks" to """[{"id":"it-1","target":"Y.md","page":1,"x":0.2,"y":%s,"style":"text"}]""",
        "annotations" to """[{"id":"it-1","kind":"image","page":1,"x":0.1,"y":%s,"width":0.2,"height":0.2}]""",
    )

    /** [text] beside a PDF whose file has a stroke and, with [key], that box, link or picture. [layout]: it says that it was made on the PDF. */
    private fun beside(layout: Boolean, key: String? = null): DirectoryVault = shared().also { disk ->
        val payload = ch.fasrv.fanotes.famd.parseFamd(disk.read("X.famd")!!.decodeToString()).payload!!
        if (!layout) payload.obj("ink")!!.fields.remove("pdfLayout")
        if (key != null) payload.put(key, parseJson(items.getValue(key).format("0.4")))
        disk.write("X.famd", serializeFamd("<!-- fanotes-ink:ink-p -->\n", payload).encodeToByteArray())
    }

    private fun DirectoryVault.copies() = walkFiles().map { it.path }.filter { it.startsWith("X (Konflikt ") }

    /** The height at which the note [path] shows the one item of [key]; null: it shows none. */
    private fun NoteStore.shows(path: String, key: String): Double? =
        readNote(path).payload.array(key)?.items?.singleOrNull()?.let { (it as JsonValue.Obj).double("y") }

    /** The conversion of the name: the store and the path of the text note after it. With [waits] all files of the name stay. */
    private fun converted(disk: DirectoryVault, waits: Boolean, what: String): Pair<NoteStore, String> {
        val before = listOf("X.md", "X.pdf", "X.famd").associateWith { disk.read(it)!!.toList() }
        FanoteMigration(disk, Files.createTempDirectory("pdf-ink-box-work").toFile(), FanoteTestVault.generator, busyWaitMs = 0).run()
        val workspace = FanoteWorkspace(disk, Files.createTempDirectory("pdf-ink-box-open").toFile(), FanoteWorkspaceOptions(FanoteTestVault.generator, writable = { true }))
        val store = NoteStore(disk, fanote = workspace)
        if (waits) {
            assertEquals(before, before.keys.associateWith { disk.read(it)?.toList() }, "$what: the name waits as it is")
            return store to "X.md"
        }
        val archives = disk.walkFiles().map { it.path }.filter { it.endsWith(".fanote") && !it.startsWith(".") && "Konflikt" !in it }
        return store to archives.single { path -> openVaultFanote(disk, path)!!.use { it.kind == ch.fasrv.fanotes.fanote.FanoteKind.MARKDOWN } }
    }

    /**
     * The first thing done to the note is to add, move or remove one box, link or picture. It holds when the note is opened again,
     * after the conversion, and after one more save there. What the PDF had is in one copy.
     */
    @Test
    fun aBoxALinkAndAPictureAreAddedMovedAndRemovedForGood() {
        for (layout in listOf(true, false)) for (asPatch in listOf(true, false)) for (key in items.keys) for (action in listOf("add", "move", "remove")) {
            val what = "$action $key, layout $layout, as a patch $asPatch"
            val disk = beside(layout, key.takeIf { action != "add" })
            val before = disk.read("X.famd")!!
            val expected = when (action) { "remove" -> null; "move" -> 0.6; else -> 0.4 }
            fun change(payload: JsonValue.Obj) = payload.put(key, if (expected == null) null else parseJson(items.getValue(key).format("$expected")))
            val store = NoteStore(disk)
            // The words before leave the file alone, and the note that comes back from that save is the one that is changed.
            val open = store.readNote("X.md").let { store.save(it, it.document, "# Words\n", now, guardDisk = true) }
            kotlin.test.assertContentEquals(before, disk.read("X.famd"), what)
            if (asPatch) store.save(open, open.document, open.markdown, now, guardDisk = true, payloadPatch = { change(it) })
            else store.save(open.copy(payload = (open.payload.deepCopy() as JsonValue.Obj).also { change(it) }), open.document, open.markdown, now, guardDisk = true)
            assertEquals(expected, store.shows("X.md", key), what)
            kotlin.test.assertContentEquals(before, disk.read(disk.copies().single()), what)

            val (later, path) = converted(disk, waits = layout, what)
            assertEquals(expected, later.shows(path, key), "$what, converted")
            val again = later.readNote(path)
            assertEquals(1, again.document.strokes.size, what)
            later.save(again, again.document, "# More\n" + again.markdown, now, guardDisk = true)
            assertEquals(expected, later.shows(path, key), "$what, saved once more")
            assertEquals("# More", later.readNote(path).markdown.lines().first(), what)
        }
    }

    /** Added and then taken out again: gone, and still one copy. */
    @Test
    fun whatWasAddedCanBeRemoved() {
        for (key in items.keys) {
            val disk = beside(layout = true)
            val before = disk.read("X.famd")!!
            val store = NoteStore(disk)
            for (value in listOf(items.getValue(key).format("0.4"), null)) {
                val open = store.readNote("X.md")
                val payload = (open.payload.deepCopy() as JsonValue.Obj).also { it.put(key, value?.let(::parseJson)) }
                store.save(open.copy(payload = payload), open.document, open.markdown, now, guardDisk = true)
                assertEquals(if (value == null) null else 0.4, store.shows("X.md", key), key)
            }
            kotlin.test.assertContentEquals(before, disk.read(disk.copies().single()), key)
        }
    }

    /** The sheet stays in the text, the line that names a drawing does not; opened again and after the conversion the note can be saved. */
    @Test
    fun aWorksheetIsKeptAndNoInkLineWithIt() {
        for (layout in listOf(true, false)) {
            val disk = beside(layout)
            val before = disk.read("X.famd")!!
            val store = NoteStore(disk)
            val open = store.readNote("X.md")
            store.save(open, open.document, attachWorksheetToOpenNote(open.markdown, "ws-1", open.inkId), now, guardDisk = true)
            kotlin.test.assertContentEquals(before, disk.read("X.famd"))
            fun check(store: NoteStore, path: String, first: String) = store.readNote(path).let {
                assertEquals(listOf("ws-1"), it.worksheets, path)
                assertEquals(null, ch.fasrv.fanotes.famd.noteInkId(it.markdown), path)
                assertEquals(false, it.inkPending, path)
                assertEquals(first, it.markdown.lines().first(), path)
                it
            }
            val again = check(store, "X.md", "# Text")
            store.save(again, again.document, "# New\n" + again.markdown, now, guardDisk = true)
            check(store, "X.md", "# New")
            // Nothing but the text was written, so nothing waits: the PDF has its file.
            FanoteMigration(disk, Files.createTempDirectory("pdf-ink-box-work").toFile(), FanoteTestVault.generator, busyWaitMs = 0).run()
            if (!layout) {
                // Nothing says whose the handwriting is (11.3 step 10): all files of the name wait as they are.
                kotlin.test.assertContentEquals(before, disk.read("X.famd"))
                check(NoteStore(disk), "X.md", "# New")
                continue
            }
            val workspace = FanoteWorkspace(disk, Files.createTempDirectory("pdf-ink-box-open").toFile(), FanoteWorkspaceOptions(FanoteTestVault.generator, writable = { true }))
            val later = NoteStore(disk, fanote = workspace)
            val note = check(later, "X (2).fanote", "# New")
            later.save(note, note.document, "# Last\n" + note.markdown, now, guardDisk = true)
            assertEquals(listOf("ws-1"), later.readNote("X (2).fanote").worksheets)
            assertEquals("# Last", later.readNote("X (2).fanote").markdown.lines().first())
            assertEquals(1, later.readNote("X.fanote").document.strokes.size, "the PDF has its ink")
        }
    }

    /** A pasted line that names the PDF's drawing, alone or behind the note's own one, never reaches the file. */
    @Test
    fun aLineThatNamesThePdfsDrawingIsNotWritten() {
        val foreign = "<!-- fanotes-ink:ink-p -->"
        for (own in listOf("", "<!-- fanotes-ink:ink-n -->\n")) for (text in listOf("# New\n$own$foreign\n", "# New\n$foreign\n$own")) {
            val disk = shared()
            disk.write("X.md", "# Text\n$own".encodeToByteArray())
            val store = NoteStore(disk)
            val open = store.readNote("X.md")
            store.save(open, open.document, text, now, guardDisk = true)
            val written = disk.read("X.md")!!.decodeToString()
            assertEquals(if (own.isEmpty()) emptyList() else listOf("ink-n"), inkLines(written), text)
            assertEquals("# New", written.lines().first())
            assertEquals(FamdSide.PDF, famdOwner(disk, "X.pdf").owner, text)
        }
    }

    /** What an archive holds is its note's: with the sign of a PDF and no line that names it, text and strokes are saved as ever. */
    @Test
    fun aNoteInAnArchiveIsNotAskedAbout() {
        val root = DirectoryVault(Files.createTempDirectory("pdf-ink-archive"))
        val text = "# Text\n"
        val payload = ch.fasrv.fanotes.famd.parseFamd(shared().read("X.famd")!!.decodeToString()).payload!!
        root.write("N.md", text.encodeToByteArray()); root.write("N.famd", serializeFamd(text, payload).encodeToByteArray())
        FanoteMigration(root, Files.createTempDirectory("pdf-ink-archive-work").toFile(), FanoteTestVault.generator, busyWaitMs = 0).run()
        val workspace = FanoteWorkspace(root, Files.createTempDirectory("pdf-ink-archive-open").toFile(), FanoteWorkspaceOptions(FanoteTestVault.generator, writable = { true }))
        val store = NoteStore(root, fanote = workspace)
        val open = store.readNote("N.fanote")
        assertEquals(1, open.document.strokes.size)
        val saved = store.save(open, open.document, "# New\n", now, guardDisk = true)
        workspace.packAll()
        val famd = openVaultFanote(root, "N.fanote")!!.use { it.read("note.famd").decodeToString() }
        assertEquals("# New", famd.lines().first(), "the text and the drawing go together")
        assertEquals("# New", saved.markdown.lines().first())
    }
}

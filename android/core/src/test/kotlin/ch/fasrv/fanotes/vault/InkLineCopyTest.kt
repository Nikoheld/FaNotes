package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.serializeFamd
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals

/** How many copies a `.famd` makes that holds only the line of a drawing, whose record is not here. Made-up data. */
class InkLineCopyTest {
    private fun VaultIo.note() {
        write("X.famd", serializeFamd("<!-- fanotes-ink:ink-p -->\n", emptyFamdPayload("2026-12-28T08:00:00.000Z")).encodeToByteArray())
        write("X.md", "".encodeToByteArray())
    }

    private fun vault(pdf: Boolean, check: (NoteStore, VaultIo, () -> List<String>) -> Unit) {
        val root = Files.createTempDirectory("fanotes-ink-line-")
        try {
            val io = DirectoryVault(root)
            io.note()
            if (pdf) io.write("X.pdf", "%PDF-1.7\n%%EOF\n".encodeToByteArray())
            check(NoteStore(io), io) { io.walkFiles().map { it.path }.filter { "(Konflikt " in it } }
        } finally { root.toFile().deleteRecursively() }
    }

    @Test
    fun aNoteWithoutAPdfMakesNone() = vault(pdf = false) { store, _, copies ->
        store.rename("X.md", "Y")
        store.rename("Y.md", "Z")
        store.createFolder("", "F")
        store.moveEntry("Z.md", "F")
        assertEquals(emptyList(), copies())
    }

    @Test
    fun besideAPdfTheFirstRenameMakesOneAndTheNextNone() = vault(pdf = true) { store, io, copies ->
        store.rename("X.md", "Y")
        val first = copies()
        assertEquals(1, first.size)
        store.rename("Y.md", "Z")
        assertEquals(first, copies(), "no PDF has the name any more")
        io.note()
        store.rename("X.md", "Y")
        assertEquals(first, copies(), "the same bytes are kept once")
    }
}

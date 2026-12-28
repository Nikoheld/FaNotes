package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import java.nio.file.Files
import kotlin.test.assertTrue

/** The shared cases of 11.3 and their outcomes table. */
internal fun famdOwnerCases(): JsonValue.Obj = parseJson(java.io.File("../../fanotes/scripts/fixtures/famd-owner-cases.json").readText()) as JsonValue.Obj

/** The `.famd` of a case's name. */
internal fun caseFamdName(entry: JsonValue.Obj): String = entry.obj("famd")?.string("file")
    ?: (((entry.array("notes")!!.items.firstOrNull() as JsonValue.Obj?)?.string("file") ?: entry.string("pdf")!!).substringBeforeLast('.') + ".famd")

/** The text of the `.famd` a case describes. */
internal fun caseFamdText(data: JsonValue.Obj, famd: JsonValue.Obj): String {
    val templates = data.obj("payload")!!
    val payload = emptyFamdPayload(templates.string("updatedAt")!!)
    val holds = famd.array("holds")?.items.orEmpty().map { (it as JsonValue.Str).value }
    if ("ink" in holds) {
        val ink = templates.obj("ink")!!.deepCopy() as JsonValue.Obj
        ink.fields["strokes"] = JsonValue.Arr(mutableListOf(templates.obj("stroke")!!.deepCopy()))
        famd.string("inkId")?.let { ink.fields["id"] = jsonString(it) }
        if (famd.bool("pdfLayout") == true) ink.fields["pdfLayout"] = templates.obj("pdfLayout")!!.deepCopy()
        payload.fields["ink"] = ink
    }
    if ("textFields" in holds) payload.fields["textFields"] = JsonValue.Arr(mutableListOf(templates.obj("textField")!!.deepCopy()))
    payload.fields["pageStats"] = templates.obj("pageStats")!!.deepCopy()
    (famd.fields["pdfFrame"] as? JsonValue.Num)?.let { payload.fields["pdfFrame"] = jsonNumber(it.value) }
    val text = serializeFamd(famd.string("text")!!, payload)
    return when {
        // Cut off, as after a write that did not finish: the header names more than is there.
        famd.bool("damaged") == true -> text.dropLast(20)
        famd.bool("newer") == true -> text.replace("\"schema\":\"fanotes-famd-v1\"", "\"schema\":\"fanotes-famd-v3\"").also { check(it != text) }
        else -> text
    }
}

/**
 * The files of one case in a folder of its own, seen as the case says: [awaited] files are on their way (one that is not
 * among the case's files is not here), unreadable ones give no answer.
 */
internal class CaseVault(data: JsonValue.Obj, entry: JsonValue.Obj) : AutoCloseable {
    val root = Files.createTempDirectory("famd-owner")
    val awaited: List<String> = entry.array("pending")?.items.orEmpty().map { (it as JsonValue.Str).value }
    private val unreadable = entry.array("unreadable")?.items.orEmpty().map { (it as JsonValue.Str).value }
    val disk = DirectoryVault(root)
    val io: VaultIo = object : VaultIo by disk {
        private fun refuse(path: String) {
            if (path in unreadable) throw java.io.IOException("$path cannot be read")
        }
        override fun read(path: String) = refuse(path).let { disk.read(path) }
        override fun readHead(path: String, maxBytes: Int) = refuse(path).let { disk.readHead(path, maxBytes) }
        override fun openInput(path: String) = refuse(path).let { disk.openInput(path) }
        override fun openSource(path: String) = refuse(path).let { disk.openSource(path) }
        override fun list(directory: String): List<VaultEntry> {
            if ("." in unreadable && directory.isEmpty()) throw java.io.IOException("the folder cannot be listed")
            return disk.list(directory)
        }
    }

    init {
        val notes = entry.array("notes")!!.items.map { it as JsonValue.Obj }
        fun put(name: String, bytes: ByteArray) = Files.write(root.resolve(name), bytes)
        val archives = notes.filter { it.string("file")!!.endsWith(".fanote") }
        // A typed archive is made the way a user gets one: by converting its text.
        for (note in archives) put(note.string("file")!!.substringBeforeLast('.') + ".md", note.string("text")!!.encodeToByteArray())
        if (archives.isNotEmpty()) {
            val work = Files.createTempDirectory("famd-owner-work").toFile()
            try {
                assertTrue(FanoteMigration(disk, work, FanoteTestVault.generator, deviceName = { "Test" }).run().finished)
            } finally {
                work.deleteRecursively()
            }
        }
        for (note in notes - archives.toSet()) put(note.string("file")!!, note.string("text")!!.encodeToByteArray())
        entry.string("pdf")?.let { put(it, FanoteTestVault.pdfBytes) }
        entry.obj("famd")?.let { put(caseFamdName(entry), caseFamdText(data, it).encodeToByteArray()) }
    }

    override fun close() {
        root.toFile().deleteRecursively()
    }
}

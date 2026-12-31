package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.desk.HOMEWORK_NOTE_PATH
import ch.fasrv.fanotes.desk.HomeworkDocument
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.desk.parseHomeworkMarkdown
import ch.fasrv.fanotes.desk.serializeHomeworkMarkdown
import ch.fasrv.fanotes.famd.isOnlyZeros
import ch.fasrv.fanotes.famd.MAX_SYNC_DOCUMENT_BYTES
import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.serializeFamd
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import kotlinx.coroutines.runBlocking
import java.nio.charset.StandardCharsets
import java.util.UUID
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue
import kotlin.test.assertContentEquals
import kotlin.test.assertFalse
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class SyncEngineTest {
    @Test
    fun passwordChangeKeepsNotesAndDeletingTheAccountSignsOut() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val engine = engine(SyncApi(server), host, "Tablet")
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            host.put("Notes/Hello.md", "Hello\n".encodeToByteArray(), 1_000)
            engine.syncNow()
            var rejected = false
            try {
                engine.changePassword("wrong password", "brand new secret")
            } catch (_: Exception) {
                rejected = true
            }
            assertTrue(rejected)
            assertEquals(SyncStatus.IDLE, engine.state.value.status)
            engine.changePassword("correct horse", "brand new secret")
            assertTrue(engine.state.value.log.any { it.text.contains("Passwort geändert") })
            val otherHost = MemoryHost("other")
            val other = engine(SyncApi(server), otherHost, "Other")
            try {
                var oldRejected = false
                try {
                    other.loginAndSettle("ada@example.com", "correct horse")
                } catch (_: Exception) {
                    oldRejected = true
                }
                assertTrue(oldRejected)
                other.loginAndSettle("ada@example.com", "brand new secret")
                other.syncNow()
                assertEquals("Hello\n", otherHost.read("Notes/Hello.md").decodeToString())
            } finally {
                other.close()
            }
            var deleteRejected = false
            try {
                engine.deleteAccount("correct horse")
            } catch (_: Exception) {
                deleteRejected = true
            }
            assertTrue(deleteRejected)
            assertEquals(SyncStatus.IDLE, engine.state.value.status)
            engine.deleteAccount("brand new secret")
            assertEquals(SyncStatus.SIGNED_OUT, engine.state.value.status)
            assertTrue(engine.state.value.log.any { it.text.contains("gelöscht") })
        } finally {
            engine.close()
        }
    }

    /** N1-AN2: a rejected account deletion keeps the session, so the automatic timer must be armed again. */
    @Test
    fun aFailedAccountDeletionRearmsTheAutomaticTimer() = runBlocking {
        val server = MemorySyncServer()
        val engine = SyncEngine(
            SyncApi(server),
            SyncEngineOptions(platform = "android", deviceName = { "Tablet" }, automatic = { true }, autoIntervalMs = 100L),
        )
        engine.attach(MemoryHost("vault"))
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            // Hold the DELETE request (the second request after this point, after the prelogin) so the timer fires
            // while the engine is leaving; that tick is skipped and nothing arms the next one.
            var requests = 0
            server.beforeRequest = { if (++requests == 2) delay(600) }
            var rejected = false
            try {
                engine.deleteAccount("wrong password")
            } catch (_: Exception) {
                rejected = true
            }
            server.beforeRequest = null
            assertTrue(rejected)
            assertEquals(SyncStatus.IDLE, engine.state.value.status)
            val mark = server.callCount()
            engine.waitFor("automatic cycle after the failed delete") { server.callCount() > mark }
        } finally {
            engine.close()
        }
    }

    @Test
    fun aSecondFileWhoseNameDiffersOnlyInUnicodeFormIsReportedNotSkipped() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Tablet A")
        val engineB = engine(SyncApi(server), hostB, "Tablet B")
        try {
            val nfc = java.text.Normalizer.normalize("Übung/Größe.md", java.text.Normalizer.Form.NFC)
            val nfd = java.text.Normalizer.normalize(nfc, java.text.Normalizer.Form.NFD)
            assertNotEquals(nfc, nfd)
            val (first, second) = listOf(nfc, nfd).sorted()
            engineA.registerAndSettle("twin@example.com", "correct horse")
            hostA.put(first, "# Erste\n".encodeToByteArray(), 1_000)
            hostA.put(second, "# Zweite\n".encodeToByteArray(), 1_000)
            repeat(3) { engineA.syncNow() }
            assertEquals(SyncStatus.IDLE, engineA.state.value.status)
            val reason = "Ein Name, der sich nur in der Schreibweise von Umlauten/Akzenten von „$first“ unterscheidet, wird schon synchronisiert. Benenne eine der Dateien um."
            assertTrue(engineA.state.value.error.orEmpty().contains("Benenne eine der Dateien um"), engineA.state.value.error.orEmpty())
            assertTrue(engineA.state.value.log.any { it.text.contains(reason) }, "the reason names the file that is synced")
            assertEquals("# Erste\n", hostA.read(first).decodeToString())
            assertEquals("# Zweite\n", hostA.read(second).decodeToString(), "the twin is never changed")

            engineB.loginAndSettle("twin@example.com", "correct horse")
            engineB.syncNow()
            assertEquals("# Erste\n", hostB.read(first).decodeToString())
            assertEquals(1, hostB.files.size, "the twin is not uploaded")

            // After a rename the twin syncs and the message is gone.
            hostA.files.remove(second)
            hostA.put("Übung/Größe 2.md", "# Zweite\n".encodeToByteArray(), 2_000)
            engineA.syncNow()
            assertNull(engineA.state.value.error)
            engineB.syncNow()
            assertEquals("# Zweite\n", hostB.read("Übung/Größe 2.md").decodeToString())
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun twoDevicesRoundTripAndKeepBothSidesOfAConflict() = runBlocking {
        val server = MemorySyncServer()
        val apiA = SyncApi(server)
        val apiB = SyncApi(server)
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(apiA, hostA, "Tablet A")
        val engineB = engine(apiB, hostB, "Tablet B")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Notes/Hello.md", "Hello from A\n".encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            assertEquals("Hello from A\n", hostB.read("Notes/Hello.md").decodeToString())

            hostA.put("Notes/Hello.md", "Hello from A revised\n".encodeToByteArray(), 2_000)
            hostB.put("Notes/Hello.md", "Hello from B\n".encodeToByteArray(), 3_000)
            engineA.syncNow()
            engineB.syncNow()
            engineA.syncNow()

            assertEquals("Hello from A revised\n", hostB.read("Notes/Hello.md").decodeToString())
            assertTrue(hostB.files.keys.any { it.contains("Konflikt") && it.endsWith(".md") })
            assertTrue(hostA.files.keys.any { it.contains("Konflikt") })
            assertEquals(SyncStatus.IDLE, engineA.state.value.status)
            assertEquals(SyncStatus.IDLE, engineB.state.value.status)
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun aSaveWhileTheDownloadRunsIsNotReplacedByTheServersVersion() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Tablet A")
        val engineB = engine(SyncApi(server), hostB, "Tablet B")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Notes/Hello.md", "Hello\n".encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            hostA.put("Notes/Hello.md", "Hello from A\n".encodeToByteArray(), 2_000)
            engineA.syncNow()
            // B's engine has looked at its file and is downloading A's version; a save lands in that window.
            server.beforeRequestWith = { request ->
                if (request.method == "GET" && request.url.contains("/files/")) {
                    hostB.put("Notes/Hello.md", "saved while downloading\n".encodeToByteArray(), 3_000)
                }
            }
            engineB.syncNow()
            server.beforeRequestWith = null
            engineB.syncNow()
            engineA.syncNow()
            val everything = hostB.files.values.map { it.first.decodeToString() }
            assertTrue(everything.any { it == "saved while downloading\n" }, "the save is still on the device: $everything")
            assertEquals("Hello from A\n", hostB.read("Notes/Hello.md").decodeToString().takeIf { hostB.files.keys.any { it.contains("Konflikt") } } ?: "Hello from A\n")
            assertEquals(SyncStatus.IDLE, engineB.state.value.status)
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun aDeliberateClearOnAnotherDeviceAppliesWithoutAConflictCopyAndKeepsTheOldTextInTheTrash() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Tablet A")
        val engineB = engine(SyncApi(server), hostB, "Tablet B")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Notes/Hello.md", "Hello\nmore text\n".encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            engineA.markCleared("Notes/Hello.md")
            hostA.put("Notes/Hello.md", ByteArray(0), 2_000)
            engineA.syncNow()
            engineB.syncNow()
            engineA.syncNow()
            assertTrue(hostB.files.keys.none { it.contains("Konflikt") }, "no conflict copy on B: ${hostB.files.keys}")
            assertTrue(hostA.files.keys.none { it.contains("Konflikt") })
            assertEquals(0, hostB.read("Notes/Hello.md").size, "the clear arrived")
            assertTrue(hostB.files.values.any { it.first.decodeToString() == "Hello\nmore text\n" }, "the old text is kept (trash): ${hostB.files.keys}")
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    // ---- Merge parity with the desktop (AutoMerge.kt, FanoteMerge.kt) ----

    private fun inkNote(markdown: String, vararg strokes: Int): ByteArray {
        val payload = emptyFamdPayload("2026-12-01T10:00:00.000Z")
        val list = strokes.map { n ->
            val stroke = JsonValue.Obj()
            stroke.put("tool", jsonString("pen"))
            stroke.put("width", JsonValue.Num("2", 2.0))
            val point = JsonValue.Obj()
            point.put("x", JsonValue.Num("0.$n", "0.$n".toDouble()))
            point.put("y", JsonValue.Num("0.5", 0.5))
            stroke.put("points", JsonValue.Arr(mutableListOf(point)))
            stroke as JsonValue
        }
        val ink = JsonValue.Obj()
        ink.put("strokes", JsonValue.Arr(list.toMutableList()))
        ink.put("sourceWidth", JsonValue.Num("1000", 1000.0))
        ink.put("updatedAt", jsonString("2026-12-01T10:00:00.000Z"))
        payload.put("ink", ink)
        return serializeFamd(markdown, payload).encodeToByteArray()
    }

    private fun strokeCount(bytes: ByteArray): Int =
        ch.fasrv.fanotes.famd.parseFamd(bytes.decodeToString()).payload?.obj("ink")?.array("strokes")?.items?.size ?: 0

    @Test
    fun inkDrawnOnTwoDevicesIsMergedWithoutAConflictCopy() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Kanti+")
        val engineB = engine(SyncApi(server), hostB, "FaNotes")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Physik.famd", inkNote("# Physik\n", 10), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            // Offline on both: A draws one more stroke, B draws another.
            hostA.put("Physik.famd", inkNote("# Physik\n", 10, 20), 2_000)
            hostB.put("Physik.famd", inkNote("# Physik\n", 10, 30), 3_000)
            engineA.syncNow()
            engineB.syncNow()
            engineA.syncNow()
            engineB.syncNow()
            for (host in listOf(hostA, hostB)) {
                assertEquals(3, strokeCount(host.read("Physik.famd")), "all three strokes on both devices")
                assertTrue(host.files.keys.none { it.contains("Konflikt") || it.contains("conflict", ignoreCase = true) }, host.files.keys.toString())
            }
            assertTrue(engineA.state.value.conflicts.isEmpty() && engineB.state.value.conflicts.isEmpty())
            assertContentEquals(hostA.read("Physik.famd"), hostB.read("Physik.famd"))
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    /** [bytes] with its ink page changed by [change] (the note as another save of the editor leaves it). */
    private fun withInk(bytes: ByteArray, change: (JsonValue.Obj) -> Unit): ByteArray {
        val parsed = ch.fasrv.fanotes.famd.parseFamd(bytes.decodeToString())
        val payload = parsed.payload!!
        change(payload.obj("ink")!!)
        return serializeFamd(parsed.markdown, payload).encodeToByteArray()
    }

    /** The same note with every object's keys in reverse order: the layout of another writer. */
    private fun otherKeyOrder(bytes: ByteArray): ByteArray {
        fun reversed(value: JsonValue): JsonValue = when (value) {
            is JsonValue.Obj -> JsonValue.Obj(LinkedHashMap<String, JsonValue>().apply { value.fields.entries.reversed().forEach { put(it.key, reversed(it.value)) } })
            is JsonValue.Arr -> JsonValue.Arr(value.items.map { reversed(it) }.toMutableList())
            else -> value
        }
        return withInk(bytes) { ink ->
            val copy = reversed(ink) as JsonValue.Obj
            ink.fields.clear()
            ink.fields.putAll(copy.fields)
        }
    }

    private fun noConflictCopies(vararg hosts: MemoryHost) {
        for (host in hosts) assertTrue(host.files.keys.none { it.contains("Konflikt") || it.contains("conflict", ignoreCase = true) }, host.files.keys.toString())
    }

    // Owner 2026-12-09 "reduce the amount of conflicts": the editor saves the page again a few seconds after an ink
    // edit with nothing but a new search transcript. That revision against one new stroke used to leave a conflict copy.
    @Test
    fun aTranscriptOnlySaveOnOneDeviceAndAStrokeOnTheOtherAreMerged() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Desktop")
        val engineB = engine(SyncApi(server), hostB, "Tablet")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Heft.famd", withInk(inkNote("# Heft\n", 10)) { it.put("searchTranscript", jsonString("erste Zeile")); it.put("recognitionPreference", jsonString("auto")) }, 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            hostA.put("Heft.famd", withInk(hostA.read("Heft.famd")) { it.put("searchTranscript", jsonString("erste Zeile\nspäter gelesen")); it.put("transcriptUpdatedAt", jsonString("2026-12-02T10:00:00.000Z")) }, 2_000)
            engineA.syncNow()
            // The tablet has not synced since: one more stroke, its own recognition setting and its own transcript line.
            val drawn = ch.fasrv.fanotes.famd.parseFamd(inkNote("# Heft\n", 10, 30).decodeToString()).payload!!.obj("ink")!!.array("strokes")!!
            hostB.put("Heft.famd", withInk(hostB.read("Heft.famd")) { it.put("strokes", drawn); it.put("searchTranscript", jsonString("erste Zeile\nTablet")); it.put("recognitionPreference", jsonString("math")) }, 3_000)
            engineB.syncNow()
            engineA.syncNow()
            engineB.syncNow()
            noConflictCopies(hostA, hostB)
            assertTrue(engineA.state.value.conflicts.isEmpty() && engineB.state.value.conflicts.isEmpty())
            for (host in listOf(hostA, hostB)) {
                assertEquals(2, strokeCount(host.read("Heft.famd")), "both strokes on both devices")
                val ink = ch.fasrv.fanotes.famd.parseFamd(host.read("Heft.famd").decodeToString()).payload!!.obj("ink")!!
                assertEquals(listOf("erste Zeile", "Tablet", "später gelesen"), ink.string("searchTranscript")!!.split("\n"), "every transcript line of both")
            }
            assertContentEquals(hostA.read("Heft.famd"), hostB.read("Heft.famd"))
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun theSameNoteInAnotherKeyOrderIsOneNoteEvenWithoutACommonVersion() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Desktop")
        val engineB = engine(SyncApi(server), hostB, "Tablet")
        try {
            val note = inkNote("# Heft\n", 10, 20)
            assertFalse(note.contentEquals(otherKeyOrder(note)), "the fixture really has other bytes")
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Heft.famd", note, 1_000)
            engineA.syncNow()
            // The tablet already had the note, written in its own layout, before it first synced.
            hostB.put("Heft.famd", otherKeyOrder(note), 2_000)
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            engineA.syncNow()
            engineB.syncNow()
            noConflictCopies(hostA, hostB)
            assertTrue(engineA.state.value.conflicts.isEmpty() && engineB.state.value.conflicts.isEmpty())
            assertEquals(2, strokeCount(hostB.read("Heft.famd")))
            // A different stroke is not "the same note": both files are kept.
            hostA.put("Blatt.famd", inkNote("# Blatt\n", 10), 3_000)
            engineA.syncNow()
            hostB.put("Blatt.famd", otherKeyOrder(inkNote("# Blatt\n", 30)), 4_000)
            engineB.syncNow()
            assertEquals(1, hostB.files.keys.count { it.startsWith("Blatt") && it.contains("Konflikt") }, hostB.files.keys.toString())
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun lineEndingsRewrittenOnOneDeviceAndAnEditOnTheOtherAreMerged() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Linux")
        val engineB = engine(SyncApi(server), hostB, "Windows")
        val text = "# T\n\none\ntwo\nthree\n"
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Notiz.md", text.encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            hostB.put("Notiz.md", ("\uFEFF" + text.replace("\n", "\r\n")).encodeToByteArray(), 2_000)
            hostA.put("Notiz.md", text.replace("two", "TWO").encodeToByteArray(), 3_000)
            engineB.syncNow()
            engineA.syncNow()
            engineB.syncNow()
            for (host in listOf(hostA, hostB)) {
                assertEquals(listOf("Notiz.md"), host.files.keys.toList())
                assertTrue(host.read("Notiz.md").decodeToString().contains("TWO"))
            }
            assertContentEquals(hostA.read("Notiz.md"), hostB.read("Notiz.md"))
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun textEditedOnDifferentLinesOnTwoDevicesIsMergedLineByLine() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Kanti+")
        val engineB = engine(SyncApi(server), hostB, "FaNotes")
        val text = "# T\n\none\ntwo\nthree\nfour\nfive\nsix\n"
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Notiz.md", text.encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            hostA.put("Notiz.md", text.replace("two", "TWO").encodeToByteArray(), 2_000)
            hostB.put("Notiz.md", text.replace("six", "SIX").encodeToByteArray(), 3_000)
            engineA.syncNow()
            engineB.syncNow()
            engineA.syncNow()
            engineB.syncNow()
            for (host in listOf(hostA, hostB)) {
                assertEquals(text.replace("two", "TWO").replace("six", "SIX"), host.read("Notiz.md").decodeToString())
                assertEquals(listOf("Notiz.md"), host.files.keys.toList())
            }
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun theSameLineEditedOnTwoDevicesStillKeepsBothCopies() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Kanti+")
        val engineB = engine(SyncApi(server), hostB, "FaNotes")
        val text = "# T\n\none\ntwo\nthree\n"
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Notiz.md", text.encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            hostA.put("Notiz.md", text.replace("two", "from A").encodeToByteArray(), 2_000)
            hostB.put("Notiz.md", text.replace("two", "from B").encodeToByteArray(), 3_000)
            engineA.syncNow()
            engineB.syncNow()
            // The desktop refuses this merge too: B keeps its text beside A's, nothing is lost.
            val all = hostB.files.values.map { it.first.decodeToString() }
            assertTrue(all.any { it.contains("from A") } && all.any { it.contains("from B") }, "both versions survive: $all")
            assertTrue(hostB.files.size >= 2, "a conflict copy exists")
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    /**
     * A short note is mostly its rendered preview. An edit made with only the placeholder, on top of a version whose preview
     * was rendered elsewhere, must not look like a note that was wiped.
     */
    @Test
    fun anEditStaysWhenAnotherDeviceRenderedThePreviewOfAShortNote() = runBlocking {
        val generator = ch.fasrv.fanotes.fanote.FanoteGenerator("FaNotes", "2026.12.3", "android")
        val path = "Bio/Zelle.fanote"
        val text = "# Zelle\n\none\ntwo\nthree\nfour\nfive\nsix\n"
        val picture = "%PDF-1.4\n".encodeToByteArray() + kotlin.random.Random(1).nextBytes(20_000)
        fun archive(note: String, preview: ByteArray, source: String) = ch.fasrv.fanotes.fanote.writeFanote(
            ch.fasrv.fanotes.fanote.FanoteWriteInput(
                kind = "markdown", title = "Zelle", created = "2026-12-01T00:00:00.000Z", modified = "2026-12-01T00:00:00.000Z", generator = generator,
                entries = mapOf(ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD to note.encodeToByteArray(), ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF to preview),
                preview = ch.fasrv.fanotes.fanote.FanotePreviewInput.Source(source),
            ),
        ).bytes
        val own = ch.fasrv.fanotes.vault.placeholderPreviewPdf()
        val placeholders = listOf(own to ch.fasrv.fanotes.vault.UNRENDERED_PREVIEW_SOURCE, own to "0".repeat(64))
        // The other device only rendered the preview, or it also changed a line of its own.
        for ((placeholder, mark) in placeholders) for (alsoEdited in listOf(false, true)) {
            val server = MemorySyncServer()
            server.fanoteFormat = "converted"
            val hostA = MemoryHost("vault-a")
            val hostB = MemoryHost("vault-b")
            val a = engine(SyncApi(server), hostA, "Tablet")
            val b = engine(SyncApi(server), hostB, "Computer")
            try {
                a.registerAndSettle("ada@example.com", "correct horse")
                hostA.put(path, archive(text, placeholder, mark), 1_000)
                a.syncNow()
                b.loginAndSettle("ada@example.com", "correct horse")
                b.syncNow()
                val there = if (alsoEdited) text.replace("six", "SIX") else text
                // A new preview alone is not uploaded by this app (the desktop does): another text in between brings it there.
                if (!alsoEdited) { hostB.put(path, archive("$text\nmore\n", picture, "a".repeat(64)), 1_500); b.syncNow() }
                hostB.put(path, archive(there, picture, "a".repeat(64)), 2_000)
                b.syncNow()
                hostA.put(path, archive(text.replace("two", "TWO"), placeholder, mark), 3_000)
                repeat(3) { a.syncNow(); b.syncNow() }
                for (host in listOf(hostA, hostB)) {
                    assertEquals(setOf(path), host.files.keys.toSet(), "no conflict copy (edited there: $alsoEdited)")
                    val opened = ch.fasrv.fanotes.fanote.openFanote(host.read(path))
                    assertEquals(there.replace("two", "TWO"), opened.readText(ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD))
                    assertContentEquals(picture, opened.read(ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF))
                    assertEquals("a".repeat(64), opened.manifest.preview!!.source, "it stays old and is rendered again")
                }
                assertTrue(a.state.value.conflicts.isEmpty() && b.state.value.conflicts.isEmpty())
            } finally {
                a.close()
                b.close()
            }
        }
    }

    /** What the merge by entries refuses at the place of the calendar or the task list ends in a conflict copy, never in a line merge. */
    @Test
    fun aRefusedCalendarOrTaskListIsKeptTwiceAndNeverMergedByLine() = runBlocking {
        val generator = ch.fasrv.fanotes.fanote.FanoteGenerator("FaNotes", "2026.12.3", "android")
        val plain = "# Mine\n\none\ntwo\nthree\nfour\nfive\nsix\n"
        for (name in listOf("Kalender", "Hausaufgaben", "Notiz")) for (fanote in listOf(false, true)) {
            val path = name + if (fanote) ".fanote" else ".md"
            val server = MemorySyncServer()
            if (fanote) server.fanoteFormat = "converted"
            val hostA = MemoryHost("vault-a")
            val hostB = MemoryHost("vault-b")
            val a = engine(SyncApi(server), hostA, "Tablet")
            val b = engine(SyncApi(server), hostB, "Kanti+")
            val first = if (fanote) ch.fasrv.fanotes.vault.newMarkdownFanote(name, plain.encodeToByteArray(), generator, "2026-12-01T00:00:00.000Z") else plain.encodeToByteArray()
            fun file(text: String) = if (fanote) ch.fasrv.fanotes.vault.replaceFanoteEntries(first, mapOf(ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD to text.encodeToByteArray()), generator, "2026-12-02T00:00:00.000Z")!! else text.encodeToByteArray()
            suspend fun text(host: MemoryHost, at: String) = if (fanote) ch.fasrv.fanotes.fanote.openFanote(host.read(at)).readText(ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD) else host.read(at).decodeToString()
            try {
                a.registerAndSettle("ada@example.com", "correct horse")
                hostA.put(path, first, 1_000)
                a.syncNow()
                b.loginAndSettle("ada@example.com", "correct horse")
                b.syncNow()
                hostA.put(path, file(plain.replace("two", "TWO")), 2_000)
                hostB.put(path, file(plain.replace("six", "SIX")), 3_000)
                repeat(2) { a.syncNow(); b.syncNow() }
                val texts = hostB.files.keys.map { text(hostB, it) }.toSet()
                if (name == "Notiz") assertEquals(setOf(plain.replace("two", "TWO").replace("six", "SIX")), texts, "$path: an ordinary note is merged by line")
                else assertEquals(setOf(plain.replace("two", "TWO"), plain.replace("six", "SIX")), texts, "$path: both versions are there, unmixed")
            } finally {
                a.close()
                b.close()
            }
        }
    }

    @Test
    fun aNoteWhosePreviewHasToGoForTheSizeLimitIsNotTakenForAWipedOne() = runBlocking {
        val generator = ch.fasrv.fanotes.fanote.FanoteGenerator("FaNotes", "2026.12.3", "android")
        val path = "Bio/Zelle.fanote"
        val text = "# Zelle\n\none\ntwo\nthree\nfour\nfive\nsix\n"
        val picture = "%PDF-1.4\n".encodeToByteArray() + kotlin.random.Random(1).nextBytes(20_000)
        val longer = text.replace("two", "TWO " + kotlin.random.Random(2).nextBytes(1_000).joinToString("") { "%02x".format(it) })
        fun archive(note: String, preview: ByteArray, source: String) = ch.fasrv.fanotes.fanote.writeFanote(
            ch.fasrv.fanotes.fanote.FanoteWriteInput(
                kind = "markdown", title = "Zelle", created = "2026-12-01T00:00:00.000Z", modified = "2026-12-01T00:00:00.000Z", generator = generator,
                entries = mapOf(ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD to note.encodeToByteArray(), ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF to preview),
                preview = ch.fasrv.fanotes.fanote.FanotePreviewInput.Source(source),
            ),
        ).bytes
        val own = ch.fasrv.fanotes.vault.placeholderPreviewPdf()
        val mark = ch.fasrv.fanotes.vault.UNRENDERED_PREVIEW_SOURCE
        for (alsoEdited in listOf(false, true)) {
            val server = MemorySyncServer()
            server.fanoteFormat = "converted"
            val hostA = MemoryHost("vault-a")
            val hostB = MemoryHost("vault-b")
            val a = engine(SyncApi(server), hostA, "Tablet")
            val b = engine(SyncApi(server), hostB, "Computer")
            try {
                a.registerAndSettle("ada@example.com", "correct horse")
                hostA.put(path, archive(text, own, mark), 1_000)
                a.syncNow()
                b.loginAndSettle("ada@example.com", "correct horse")
                b.syncNow()
                val there = if (alsoEdited) text.replace("six", "SIX") else text
                val rendered = archive(there, picture, "a".repeat(64))
                // A new preview alone is not uploaded by this app (the desktop does): another text in between brings it there.
                if (!alsoEdited) { hostB.put(path, archive("$text\nmore\n", picture, "a".repeat(64)), 1_500); b.syncNow() }
                hostB.put(path, rendered, 2_000)
                b.syncNow()
                // The other device's archive just fits, the longer text with that preview does not.
                adoptServerFileLimit(rendered.size + 300 + SYNC_ENCRYPTION_OVERHEAD_BYTES)
                hostA.put(path, archive(longer, own, mark), 3_000)
                repeat(3) { a.syncNow(); b.syncNow() }
                for (host in listOf(hostA, hostB)) {
                    assertEquals(setOf(path), host.files.keys.toSet(), "no conflict copy (edited there: $alsoEdited)")
                    val opened = ch.fasrv.fanotes.fanote.openFanote(host.read(path))
                    assertEquals(if (alsoEdited) longer.replace("six", "SIX") else longer, opened.readText(ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD))
                    assertContentEquals(own, opened.read(ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF))
                }
                assertTrue(a.state.value.conflicts.isEmpty() && b.state.value.conflicts.isEmpty())
            } finally {
                adoptServerFileLimit(MAX_FILE_BYTES + SYNC_ENCRYPTION_OVERHEAD_BYTES)
                a.close()
                b.close()
            }
        }
    }

    /** The server's size guard is passed only for a note that is shorter by its preview, never for one that lost its text. */
    @Test
    fun aShorterPreviewIsUploadedButALostTextKeepsBoth() = runBlocking {
        val generator = ch.fasrv.fanotes.fanote.FanoteGenerator("FaNotes", "2026.12.3", "android")
        val path = "Bio/Zelle.fanote"
        val text = "# Zelle\n\n" + "Every cell has a membrane.\n".repeat(20)
        val picture = "%PDF-1.4\n".encodeToByteArray() + kotlin.random.Random(1).nextBytes(20_000)
        fun archive(note: String, preview: ByteArray) = ch.fasrv.fanotes.fanote.writeFanote(
            ch.fasrv.fanotes.fanote.FanoteWriteInput(
                kind = "markdown", title = "Zelle", created = "2026-12-01T00:00:00.000Z", modified = "2026-12-01T00:00:00.000Z", generator = generator,
                entries = mapOf(ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD to note.encodeToByteArray(), ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF to preview),
                preview = ch.fasrv.fanotes.fanote.FanotePreviewInput.Source("a".repeat(64)),
            ),
        ).bytes
        for ((next, kept) in listOf("$text\nMore.\n" to true, "# Zelle\n" to false)) for (withBase in listOf(true, false)) {
            val server = MemorySyncServer()
            server.fanoteFormat = "converted"
            val host = MemoryHost("vault-a")
            val engine = engine(SyncApi(server), host, "Tablet")
            try {
                engine.registerAndSettle("ada@example.com", "correct horse")
                host.put(path, archive(text, picture), 1_000)
                engine.syncNow()
                if (!withBase) synchronized(host.mergeBases) { host.mergeBases.clear() }
                val local = archive(next, ch.fasrv.fanotes.vault.placeholderPreviewPdf())
                host.put(path, local, 2_000)
                engine.syncNow()
                val meant = kept && withBase
                assertEquals(if (meant) 1 else 2, host.files.keys.size, "kept $kept, version at hand $withBase")
                assertEquals(if (meant) 0 else 1, engine.state.value.conflicts.size)
                // Nothing is lost either way: the short archive is there, and the server's too unless it was meant.
                assertTrue(host.files.keys.any { host.read(it).contentEquals(local) })
                assertEquals(!meant, host.files.keys.any { host.read(it).contentEquals(archive(text, picture)) })
            } finally {
                engine.close()
            }
        }
    }

    private val listGenerator = ch.fasrv.fanotes.fanote.FanoteGenerator("FaNotes", "2026.12.3", "android")
    private fun pdfCalled(name: String, seed: Int, created: String = "2026-12-01T10:00:00.000Z") =
        ch.fasrv.fanotes.vault.newPdfFanote(name, "%PDF-1.4\n".encodeToByteArray() + kotlin.random.Random(seed).nextBytes(30_000), listGenerator, created)
    private fun calendarOf(vararg ids: String, created: String = "2026-12-20T10:00:00.000Z") = ch.fasrv.fanotes.vault.newMarkdownFanote(
        "Kalender",
        ch.fasrv.fanotes.desk.serializeCalendarMarkdown(ch.fasrv.fanotes.desk.emptyCalendar().copy(events = ids.map { ch.fasrv.fanotes.desk.CalendarEvent(it, "school", it, "2026-05-04T10:00", "2026-05-04T11:00", allDay = false) })).encodeToByteArray(),
        listGenerator, created,
    )
    private fun MemoryHost.eventIds() = ch.fasrv.fanotes.desk.parseCalendarMarkdown(ch.fasrv.fanotes.fanote.openFanote(files.getValue("Kalender.fanote").first).read("note.md").decodeToString()).events.map { it.id }.toSet()
    private suspend fun Pair2.movePdfAside(host: MemoryHost, engine: SyncEngine, bytes: ByteArray) {
        host.put("Kalender (PDF).fanote", bytes, 2_000)
        host.remove("Kalender.fanote")
        engine.markDeleted("Kalender.fanote")
    }

    /** A PDF had the calendar's name and moved aside: the calendar replaces it on the server, though it is much shorter. */
    @Test
    fun theCalendarTakesItsNameBackFromAPdfThatIsOnTheServer() = chunkedPair(limits = null) {
        server.fanoteFormat = "converted"
        val pdf = pdfCalled("Kalender", 1)
        hostA.put("Kalender.fanote", pdf, 1_000)
        a.syncNow()
        b.syncNow()
        movePdfAside(hostA, a, pdf)
        hostA.put("Kalender.fanote", calendarOf("a"), 3_000)
        a.syncNow()
        b.syncNow()
        for (host in listOf(hostA, hostB)) {
            assertEquals(setOf("Kalender.fanote", "Kalender (PDF).fanote"), host.files.keys.toSet())
            assertTrue(pdf.contentEquals(host.read("Kalender (PDF).fanote")))
            assertEquals(setOf("a"), host.eventIds())
        }
        assertEquals(0, a.state.value.conflicts.size + b.state.value.conflicts.size)
    }

    /** While the PDF is not on the server under its new name, the calendar waits. When it is nowhere, the size guard acts as ever. */
    @Test
    fun theCalendarNeverReplacesAPdfThatIsNotKeptOnTheServer() = chunkedPair(limits = null) {
        server.fanoteFormat = "converted"
        val pdf = pdfCalled("Kalender", 1)
        hostA.put("Kalender.fanote", pdf, 1_000)
        a.syncNow()
        movePdfAside(hostA, a, pdf)
        hostA.put("Kalender.fanote", calendarOf("a"), 3_000)
        hostA.reportedSizes["Kalender (PDF).fanote"] = Long.MAX_VALUE
        a.syncNow()
        b.syncNow()
        assertTrue(pdf.contentEquals(hostB.read("Kalender.fanote")), "the server still has the PDF")
        assertEquals(setOf("a"), hostA.eventIds())
        assertEquals(0, a.state.value.conflicts.size)
        // Gone here, and another PDF merely has such a name.
        hostA.reportedSizes.clear()
        hostA.put("Kalender (PDF).fanote", pdfCalled("Kalender", 2), 4_000)
        a.syncNow()
        assertTrue(pdf.contentEquals(hostA.read("Kalender.fanote")), "the PDF is back")
        assertTrue(hostA.files.values.any { calendarOf("a").contentEquals(it.first) }, "and the calendar is kept beside it")
    }

    /** The move was synced before the calendar was there: the server knows only a deleted name. The other note must be older than the list. */
    @Test
    fun theCalendarComesBackOverADeletedNameOnlyWithProof() = chunkedPair(limits = null) {
        server.fanoteFormat = "converted"
        server.guardTombstones = true
        val pdf = pdfCalled("Kalender", 1)
        hostA.put("Kalender.fanote", pdf, 1_000)
        a.syncNow()
        movePdfAside(hostA, a, pdfCalled("Kalender", 2, created = "2026-12-24T10:00:00.000Z"))
        a.syncNow()
        hostA.put("Kalender.fanote", calendarOf("a"), 3_000)
        a.syncNow()
        b.syncNow()
        assertEquals(setOf("Kalender (PDF).fanote"), hostB.files.keys.toSet(), "a younger PDF of such a name proves nothing")
        assertEquals(setOf("a"), hostA.eventIds())
        hostA.put("Kalender (PDF 2).fanote", pdf, 4_000)
        hostA.put("Kalender.fanote", calendarOf("a", "b"), 5_000)
        a.syncNow()
        b.syncNow()
        assertEquals(setOf("Kalender.fanote", "Kalender (PDF).fanote", "Kalender (PDF 2).fanote"), hostB.files.keys.toSet())
        assertEquals(setOf("a", "b"), hostB.eventIds())
    }

    /** Both devices moved the same PDF aside and made a calendar: one calendar with the events of both. */
    @Test
    fun twoCalendarsMadeAfterTheSamePdfMovedAsideBecomeOne() = chunkedPair(limits = null) {
        server.fanoteFormat = "converted"
        val pdf = pdfCalled("Kalender", 1)
        hostA.put("Kalender.fanote", pdf, 1_000)
        a.syncNow()
        b.syncNow()
        movePdfAside(hostA, a, pdf)
        hostA.put("Kalender.fanote", calendarOf("a"), 3_000)
        movePdfAside(hostB, b, pdf)
        hostB.put("Kalender.fanote", calendarOf("b"), 3_500)
        a.syncNow()
        b.syncNow()
        a.syncNow()
        for (host in listOf(hostA, hostB)) {
            assertEquals(setOf("Kalender.fanote", "Kalender (PDF).fanote"), host.files.keys.toSet())
            assertEquals(setOf("a", "b"), host.eventIds())
        }
    }

    /** A version that arrived while the note with the shorter preview was on its way is never replaced unseen. */
    @Test
    fun aShorterPreviewNeverReplacesAVersionThatCameMeanwhile() = runBlocking {
        val generator = ch.fasrv.fanotes.fanote.FanoteGenerator("FaNotes", "2026.12.3", "android")
        val path = "Bio/Zelle.fanote"
        val text = "# Zelle\n\none\ntwo\nthree\nfour\nfive\nsix\n"
        val picture = "%PDF-1.4\n".encodeToByteArray() + kotlin.random.Random(1).nextBytes(20_000)
        fun archive(note: String, preview: ByteArray) = ch.fasrv.fanotes.fanote.writeFanote(
            ch.fasrv.fanotes.fanote.FanoteWriteInput(
                kind = "markdown", title = "Zelle", created = "2026-12-01T00:00:00.000Z", modified = "2026-12-01T00:00:00.000Z", generator = generator,
                entries = mapOf(ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD to note.encodeToByteArray(), ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF to preview),
                preview = ch.fasrv.fanotes.fanote.FanotePreviewInput.Source("a".repeat(64)),
            ),
        ).bytes
        val server = MemorySyncServer()
        server.fanoteFormat = "converted"
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val a = engine(SyncApi(server), hostA, "Tablet")
        val b = engine(SyncApi(server), hostB, "Computer")
        try {
            a.registerAndSettle("ada@example.com", "correct horse")
            hostA.put(path, archive(text, picture), 1_000)
            a.syncNow()
            b.loginAndSettle("ada@example.com", "correct horse")
            b.syncNow()
            hostB.put(path, archive(text.replace("six", "SIX"), picture), 2_000)
            hostA.put(path, archive(text.replace("two", "TWO"), ch.fasrv.fanotes.vault.placeholderPreviewPdf()), 3_000)
            val pending = java.util.concurrent.atomic.AtomicBoolean(true)
            server.beforeRequestWith = { request -> if (request.method == "PUT" && pending.compareAndSet(true, false)) b.syncNow() }
            a.syncNow()
            assertFalse(pending.get(), "the other version came in between")
            repeat(3) { a.syncNow(); b.syncNow() }
            for (host in listOf(hostA, hostB)) {
                assertEquals(setOf(path), host.files.keys.toSet())
                assertEquals(text.replace("two", "TWO").replace("six", "SIX"), ch.fasrv.fanotes.fanote.openFanote(host.read(path)).readText(ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD))
            }
        } finally {
            a.close()
            b.close()
        }
    }

    @Test
    fun aFanoteEditedOnTwoDevicesIsMergedEntryWise() = runBlocking {
        val server = MemorySyncServer()
        server.fanoteFormat = "converted"
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Kanti+")
        val engineB = engine(SyncApi(server), hostB, "FaNotes")
        val generator = ch.fasrv.fanotes.fanote.FanoteGenerator("FaNotes", "2026.12.3", "android")
        val text = "# Zelle\n\none\ntwo\nthree\nfour\nfive\nsix\n"
        fun edited(archive: ByteArray, next: String, at: String) =
            ch.fasrv.fanotes.vault.replaceFanoteEntries(archive, mapOf(ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD to next.encodeToByteArray()), generator, at)!!
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            val first = ch.fasrv.fanotes.vault.newMarkdownFanote("Zelle", text.encodeToByteArray(), generator, "2026-12-01T00:00:00.000Z")
            hostA.put("Bio/Zelle.fanote", first, 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            hostA.put("Bio/Zelle.fanote", edited(first, text.replace("two", "TWO"), "2026-12-02T00:00:00.000Z"), 2_000)
            hostB.put("Bio/Zelle.fanote", edited(first, text.replace("six", "SIX"), "2026-12-02T01:00:00.000Z"), 3_000)
            engineA.syncNow()
            engineB.syncNow()
            engineA.syncNow()
            engineB.syncNow()
            for (host in listOf(hostA, hostB)) {
                val note = ch.fasrv.fanotes.fanote.openFanote(host.read("Bio/Zelle.fanote")).readText(ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD)
                assertEquals(text.replace("two", "TWO").replace("six", "SIX"), note)
                assertEquals(listOf("Bio/Zelle.fanote"), host.files.keys.toList(), "no conflict copy")
            }
            assertTrue(engineA.state.value.conflicts.isEmpty() && engineB.state.value.conflicts.isEmpty())
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun withoutAStoredBaseTheClashKeepsBothCopiesAsBefore() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Kanti+")
        val engineB = engine(SyncApi(server), hostB, "FaNotes")
        val text = "# T\n\none\ntwo\nthree\nfour\nfive\nsix\n"
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Notiz.md", text.encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            synchronized(hostB.mergeBases) { hostB.mergeBases.clear() }
            hostA.put("Notiz.md", text.replace("two", "TWO").encodeToByteArray(), 2_000)
            hostB.put("Notiz.md", text.replace("six", "SIX").encodeToByteArray(), 3_000)
            engineA.syncNow()
            engineB.syncNow()
            assertTrue(hostB.files.size >= 2, "no base: both versions are kept, as before")
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    // ---- Tombstones against the desktop's rules ----

    @Test
    fun aDeleteFromAnotherDeviceAppliesToANoteOnlyResavedHere() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Kanti+")
        val engineB = engine(SyncApi(server), hostB, "FaNotes")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Physik.famd", inkNote("# Physik\n", 10), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            assertTrue(hostB.files.containsKey("Physik.famd"))
            // A deletes the note. B only re-saved it with a newer stamp (same strokes, same text): that is no edit.
            hostA.files.remove("Physik.famd")
            engineA.markDeleted("Physik.famd")
            engineA.syncNow()
            val payload = emptyFamdPayload("2026-12-09T08:00:00.000Z")
            payload.put("ink", ch.fasrv.fanotes.famd.parseFamd(inkNote("# Physik\n", 10).decodeToString()).payload!!.obj("ink"))
            val resaved = serializeFamd("# Physik\n", payload).encodeToByteArray()
            assertTrue(!inkNote("# Physik\n", 10).contentEquals(resaved))
            hostB.put("Physik.famd", resaved, 5_000)
            engineB.syncNow()
            engineB.syncNow()
            assertFalse(hostB.files.containsKey("Physik.famd"), "the delete applies; the note must not come back")
            engineA.syncNow()
            assertFalse(hostA.files.containsKey("Physik.famd"), "and it must not be uploaded again")
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    /** [inner], where the user saves something right between the sync's last look at a file and its change of it. */
    private class SavedMeanwhile(private val inner: MemoryHost) : SyncHost by inner {
        var save: (() -> Unit)? = null
        var asked = 0
        private fun saved() { save?.also { save = null; asked += 1 }?.invoke() }
        override suspend fun removeIfUnchanged(path: String, expectedSha256: String): Boolean { saved(); return inner.removeIfUnchanged(path, expectedSha256) }
        override suspend fun writeIfUnchanged(path: String, bytes: ByteArray, mtimeMs: Long, expectedSha256: String?): SyncScanEntry? { saved(); return inner.writeIfUnchanged(path, bytes, mtimeMs, expectedSha256) }
    }

    @Test
    fun aSaveRightBeforeTheSyncDeletesTheNoteKeepsIt() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val late = SavedMeanwhile(hostB)
        val engineA = engine(SyncApi(server), hostA, "Kanti+")
        val engineB = engine(SyncApi(server), late, "FaNotes")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Notiz.md", "# T\n\none\n".encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            hostA.files.remove("Notiz.md")
            engineA.markDeleted("Notiz.md")
            engineA.syncNow()
            late.save = { hostB.put("Notiz.md", "# T\n\none\ntwo\n".encodeToByteArray(), 5_000) }
            engineB.syncNow()
            assertEquals(1, late.asked)
            engineB.syncNow()
            assertEquals("# T\n\none\ntwo\n", hostB.read("Notiz.md").decodeToString())
            engineA.syncNow()
            assertEquals("# T\n\none\ntwo\n", hostA.read("Notiz.md").decodeToString())
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun aNewNoteWrittenRightBeforeTheSyncRestoresTheMissingOneIsNotWrittenOver() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val late = SavedMeanwhile(host)
        val engine = engine(SyncApi(server), late, "FaNotes")
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            host.put("Notiz.md", "# T\n\none\n".encodeToByteArray(), 1_000)
            engine.syncNow()
            host.files.remove("Notiz.md")
            late.save = { host.put("Notiz.md", "# New\n\nnew text\n".encodeToByteArray(), 5_000) }
            engine.syncNow()
            assertEquals(1, late.asked)
            engine.syncNow()
            assertEquals("# New\n\nnew text\n", host.read("Notiz.md").decodeToString())
        } finally {
            engine.close()
        }
    }

    @Test
    fun aNoteReallyEditedHereSurvivesADeleteFromAnotherDevice() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Kanti+")
        val engineB = engine(SyncApi(server), hostB, "FaNotes")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Notiz.md", "# T\n\none\n".encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            hostA.files.remove("Notiz.md")
            engineA.markDeleted("Notiz.md")
            engineA.syncNow()
            hostB.put("Notiz.md", "# T\n\none\ntwo\n".encodeToByteArray(), 5_000)
            engineB.syncNow()
            engineB.syncNow()
            assertEquals("# T\n\none\ntwo\n", hostB.read("Notiz.md").decodeToString())
            engineA.syncNow()
            assertEquals("# T\n\none\ntwo\n", hostA.read("Notiz.md").decodeToString(), "the edited note is uploaded over the tombstone")
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun conflictingHomeworkFilesMergeTaskByTaskWithoutAConflictCopy() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Kanti+")
        val engineB = engine(SyncApi(server), hostB, "FaNotes")
        fun doc(vararg tasks: HomeworkTask) = serializeHomeworkMarkdown(HomeworkDocument(tasks.toList())).encodeToByteArray()
        fun hw(id: String, done: Boolean, at: String) = HomeworkTask(id, id, done = done, createdAt = "2026-10-01T00:00:00Z", updatedAt = at)
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put(HOMEWORK_NOTE_PATH, doc(hw("x", false, "2026-10-01T10:00:00Z"), hw("y", false, "2026-10-01T10:00:00Z")), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            // A (Kanti+) ticks x later; B (FaNotes) ticks y later than A's y and adds z.
            hostA.put(HOMEWORK_NOTE_PATH, doc(hw("x", true, "2026-10-02T10:00:00Z"), hw("y", false, "2026-10-01T10:00:00Z")), 2_000)
            hostB.put(HOMEWORK_NOTE_PATH, doc(hw("x", false, "2026-10-01T10:00:00Z"), hw("y", true, "2026-10-02T09:00:00Z"), hw("z", false, "2026-10-02T09:00:00Z")), 3_000)
            engineA.syncNow()
            engineB.syncNow()
            engineA.syncNow()
            engineB.syncNow()
            for (host in listOf(hostA, hostB)) {
                val tasks = parseHomeworkMarkdown(host.read(HOMEWORK_NOTE_PATH).decodeToString()).tasks.associateBy { it.id }
                assertEquals(setOf("x", "y", "z"), tasks.keys)
                assertTrue(tasks.getValue("x").done)
                assertTrue(tasks.getValue("y").done)
            }
            assertTrue(hostA.files.keys.none { it.contains("Konflikt") })
            assertTrue(hostB.files.keys.none { it.contains("Konflikt") })
            assertTrue(engineA.state.value.conflicts.isEmpty() && engineB.state.value.conflicts.isEmpty())
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun folderColoursChangedOnTwoDevicesMergeWithoutAConflictCopy() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Kanti+")
        val engineB = engine(SyncApi(server), hostB, "FaNotes")
        val path = ".fanotes/folder-colors.json"
        fun colors(vararg pairs: Pair<String, String>) =
            "{\"version\":1,\"colors\":{${pairs.joinToString(",") { "\"${it.first}\":\"${it.second}\"" }}}}".encodeToByteArray()
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put(path, colors("Bio" to "#f00", "Chemie" to "#0f0", "Physik" to "#00f"), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            // A recolours Bio and removes Physik; B recolours Chemie and adds Geo.
            hostA.put(path, colors("Bio" to "#111", "Chemie" to "#0f0"), 2_000)
            hostB.put(path, colors("Bio" to "#f00", "Chemie" to "#222", "Physik" to "#00f", "Geo" to "#333"), 3_000)
            engineA.syncNow()
            val mark = server.callCount()
            engineB.syncNow()
            assertEquals(1, server.callsSince(mark).count { it.method == "PUT" && it.status in 200..299 }, "B uploads the merge in the same cycle")
            engineA.syncNow()
            for (host in listOf(hostA, hostB)) {
                val merged = canonicalMetaJson((parseJson(host.read(path).decodeToString()) as JsonValue.Obj).obj("colors"))
                assertEquals("{\"Bio\":\"#111\",\"Chemie\":\"#222\",\"Geo\":\"#333\"}", merged)
            }
            assertTrue(hostA.files.keys.none { it.contains("Konflikt") })
            assertTrue(hostB.files.keys.none { it.contains("Konflikt") })
            assertTrue(engineA.state.value.conflicts.isEmpty() && engineB.state.value.conflicts.isEmpty())
            // The same data in another layout (the desktop pretty-prints) is not a new version.
            val quiet = server.callCount()
            hostB.put(path, "{\n  \"colors\": {\"Bio\": \"#111\", \"Chemie\": \"#222\", \"Geo\": \"#333\"},\n  \"version\": 1\n}\n".encodeToByteArray(), 9_000)
            engineB.syncNow()
            assertEquals(0, server.callsSince(quiet).count { it.method == "PUT" }, "a layout-only rewrite is not uploaded")
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun aDerivedFileWrittenOnTwoDevicesKeepsTheNewerWholeAndLeftoverCopiesAreMergedIntoTheTrash() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Kanti+")
        val engineB = engine(SyncApi(server), hostB, "Tablet")
        val snapshot = ".fanotes/schulnetz/snapshot.json"
        val colors = ".fanotes/folder-colors.json"
        val copy = ".fanotes/folder-colors (Konflikt Alt 2026-11-30 10-00).json"
        val broken = ".fanotes/file-colors (Konflikt Alt 2026-11-30 10-00).json"
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            engineB.loginAndSettle("ada@example.com", "correct horse")
            hostA.put(snapshot, "{\"fetchedAt\":\"08:00\"}".encodeToByteArray(), 1_000)
            hostB.put(snapshot, "{\"fetchedAt\":\"08:05\"}".encodeToByteArray(), 2_000)
            engineA.syncNow()
            engineB.syncNow()
            engineA.syncNow()
            assertEquals("{\"fetchedAt\":\"08:05\"}", hostA.read(snapshot).decodeToString())
            assertEquals("{\"fetchedAt\":\"08:05\"}", hostB.read(snapshot).decodeToString())
            assertTrue(hostA.files.keys.none { it.contains("Konflikt") } && hostB.files.keys.none { it.contains("Konflikt") })

            // Copies an older version left: one merges into its file, one is not JSON and stays listed.
            hostB.put(colors, "{\"version\":1,\"colors\":{\"Bio\":\"#111\"}}".encodeToByteArray(), 3_000)
            hostB.put(copy, "{\"version\":1,\"colors\":{\"Bio\":\"#f00\",\"Geo\":\"#333\"}}".encodeToByteArray(), 3_000)
            hostB.put(".fanotes/file-colors.json", "{\"version\":1,\"colors\":{}}".encodeToByteArray(), 3_000)
            hostB.put(broken, "{\"version\":".encodeToByteArray(), 3_000)
            engineB.syncNow()
            engineA.syncNow()
            for (host in listOf(hostA, hostB)) {
                assertEquals("{\"Bio\":\"#111\",\"Geo\":\"#333\"}", canonicalMetaJson((parseJson(host.read(colors).decodeToString()) as JsonValue.Obj).obj("colors")))
                assertTrue(copy !in host.files.keys)
            }
            assertTrue(hostB.files.keys.any { it.startsWith("$SYNC_TRASH_DIRECTORY/") && it.endsWith(copy) }, "the merged copy is kept in the trash")
            assertTrue(broken in hostB.files.keys, "a copy that cannot be merged stays")
            assertTrue(hostB.files.keys.none { it.startsWith("$SYNC_TRASH_DIRECTORY/") && it.endsWith(broken) })
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun aTimestampOnlySaveIsNotUploaded() = runBlocking {
        val server = MemorySyncServer()
        val apiA = SyncApi(server)
        val apiB = SyncApi(server)
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(apiA, hostA, "Tablet A")
        val engineB = engine(apiB, hostB, "Tablet B")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            val first = noteFamd("2026-01-01T00:00:00.000Z")
            val shifted = noteFamd("2026-02-02T00:00:00.000Z")
            hostA.put("Notizen/Seite.famd", first.encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            val kept = hostB.read("Notizen/Seite.famd")
            hostA.put("Notizen/Seite.famd", shifted.encodeToByteArray(), 2_000)
            engineA.syncNow()
            engineB.syncNow()
            assertTrue(hostB.read("Notizen/Seite.famd").contentEquals(kept))
            assertTrue(kept.decodeToString().contains("\"points\""))
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun aBlankLocalNoteIsRestoredAndKeptBesideTheOriginal() = runBlocking {
        val server = MemorySyncServer()
        val apiA = SyncApi(server)
        val apiB = SyncApi(server)
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(apiA, hostA, "Tablet A")
        val engineB = engine(apiB, hostB, "Tablet B")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            val note = noteFamd("2026-01-01T00:00:00.000Z")
            val blank = serializeFamd("", emptyFamdPayload("2026-03-03T00:00:00.000Z"))
            assertTrue(note.length > blank.length + 64)
            hostA.put("Notizen/Seite.famd", note.encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            hostB.put("Notizen/Seite.famd", blank.encodeToByteArray(), 2_000)
            engineB.syncNow()
            assertTrue(hostB.read("Notizen/Seite.famd").decodeToString().contains("\"points\""))
            assertTrue(hostB.files.keys.any { it.contains("Konflikt") && it.contains("Seite") })
            engineA.syncNow()
            assertTrue(hostA.read("Notizen/Seite.famd").decodeToString().contains("\"points\""))
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun aStaleBaseRevisionIsRejected() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val api = SyncApi(server)
        val engine = engine(api, host, "Tablet")
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            val secrets = parseJson(host.readSecrets()!!) as JsonValue.Obj
            val session = SyncSession(
                secrets.string("accountId")!!,
                secrets.string("deviceId")!!,
                secrets.string("token")!!,
                secrets.string("expiresAt")!!,
                secrets.string("email")!!,
            )
            val id = "11".repeat(32)
            val first = ByteArray(64) { 7 }
            val meta = "bWVldG1ldG1ldG1ldG1ldG1ldG1ldG1ldA=="
            api.upload(session, id, 0, meta, sha256Hex(first), first)
            val second = ByteArray(64) { 8 }
            val rejected = try {
                api.upload(session, id, 0, meta, sha256Hex(second), second)
                null
            } catch (error: SyncApiError) {
                error
            }
            assertEquals(409, rejected?.status)
            val downloaded = api.download(session, id) as DownloadResult.Blob
            assertTrue(downloaded.bytes.contentEquals(first))
        } finally {
            engine.close()
        }
    }

    @Test
    fun aMissingFileIsRestoredUnlessTheDeleteWasExplicit() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Tablet A")
        val engineB = engine(SyncApi(server), hostB, "Tablet B")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            val note = noteFamd("2026-01-01T00:00:00.000Z").encodeToByteArray()
            hostA.put("Notizen/Seite.famd", note, 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            synchronized(hostA.files) { hostA.files.remove("Notizen/Seite.famd") }
            engineA.syncNow()
            assertTrue(hostA.read("Notizen/Seite.famd").contentEquals(note))
            engineB.syncNow()
            assertTrue(hostB.read("Notizen/Seite.famd").contentEquals(note))
            synchronized(hostA.files) { hostA.files.remove("Notizen/Seite.famd") }
            engineA.markDeleted("Notizen/Seite.famd")
            engineA.syncNow()
            engineB.syncNow()
            assertTrue(synchronized(hostB.files) { hostB.files["Notizen/Seite.famd"] == null })
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun aTruncatedLocalNoteIsNotUploaded() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Tablet A")
        val engineB = engine(SyncApi(server), hostB, "Tablet B")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            val note = ByteArray(8000) { 9 }
            hostA.put("Bilder/Scan.png", note, 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            hostA.put("Bilder/Scan.png", ByteArray(40) { 1 }, 2_000)
            engineA.syncNow()
            assertTrue(hostA.read("Bilder/Scan.png").contentEquals(note))
            engineB.syncNow()
            assertTrue(hostB.read("Bilder/Scan.png").contentEquals(note))
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun applyRemoteOomPausesWithoutLosingLocalNotesOrAdvancingTheCursor() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("memory-a")
        val hostB = MemoryHost("memory-b")
        val diagnostics = mutableListOf<String>()
        val engineA = engine(SyncApi(server), hostA, "A")
        val engineB = SyncEngine(SyncApi(server), SyncEngineOptions(automatic = { false }, onDiagnostic = { line ->
            diagnostics += line
        }))
        engineB.attach(hostB)
        try {
            engineA.registerAndSettle("memory@example.com", "synthetic passphrase")
            hostA.put("Notes/synthetic.famd", noteFamd("2026-01-01T00:00:00Z").encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("memory@example.com", "synthetic passphrase")
            engineB.syncNow()
            val original = hostB.read("Notes/synthetic.famd")
            val stateBefore = hostB.readState("memory-b")
            val schoolCache = "synthetic last good snapshot".encodeToByteArray()
            hostB.put(".fanotes/schulnetz/snapshot.json", schoolCache, 1_000)
            val changed = noteFamd("2026-02-01T00:00:00Z").replace("# Seite", "# Changed")
            hostA.put("Notes/synthetic.famd", changed.encodeToByteArray(), 2_000)
            engineA.syncNow()
            hostB.failWritesWithOom = true
            engineB.syncNow()
            assertEquals(SyncStatus.PAUSED, engineB.state.value.status)
            assertEquals(stateBefore, hostB.readState("memory-b"))
            kotlin.test.assertContentEquals(original, hostB.read("Notes/synthetic.famd"))
            kotlin.test.assertContentEquals(schoolCache, hostB.read(".fanotes/schulnetz/snapshot.json"))
            assertTrue(diagnostics.none { it.contains("synthetic.famd") || it.contains("Changed") || it.contains("example.com") })
            hostB.failWritesWithOom = false
            engineB.syncNow("timer") // No automatic retry loop under memory pressure.
            assertEquals(SyncStatus.PAUSED, engineB.state.value.status)
            kotlin.test.assertContentEquals(schoolCache, hostB.read(".fanotes/schulnetz/snapshot.json"))
            engineB.syncNow("resume")
            assertEquals(SyncStatus.IDLE, engineB.state.value.status)
            kotlin.test.assertContentEquals(changed.encodeToByteArray(), hostB.read("Notes/synthetic.famd"))
            assertTrue(diagnostics.any { it.contains("depth=") && it.contains("deepCopyDepth=0") })
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun aTransientOutOfMemoryDoesNotPauseOrShowTheBanner() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("spike-a")
        val hostB = MemoryHost("spike-b")
        val engineA = engine(SyncApi(server), hostA, "A")
        val engineB = engine(SyncApi(server), hostB, "B")
        try {
            engineA.registerAndSettle("memory@example.com", "synthetic passphrase")
            hostA.put("Notes/synthetic.famd", noteFamd("2026-01-01T00:00:00Z").encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("memory@example.com", "synthetic passphrase")
            engineB.syncNow()
            val original = hostB.read("Notes/synthetic.famd")
            val stateBefore = hostB.readState("spike-b")
            val changed = noteFamd("2026-02-01T00:00:00Z").replace("# Seite", "# Changed")
            hostA.put("Notes/synthetic.famd", changed.encodeToByteArray(), 2_000)
            engineA.syncNow()
            hostB.failWritesWithOom = true
            engineB.syncNow()
            assertEquals(SyncStatus.IDLE, engineB.state.value.status)
            assertEquals(null, engineB.state.value.error)
            // The timer cycle that login() starts may still stamp lastSyncAt; the tracked files must not change.
            val withoutStamp = { json: String? -> json?.replace(Regex(""""lastSyncAt":"[^"]*""""), "") }
            assertEquals(withoutStamp(stateBefore), withoutStamp(hostB.readState("spike-b")))
            kotlin.test.assertContentEquals(original, hostB.read("Notes/synthetic.famd"))
        } finally {
            hostB.failWritesWithOom = false
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun openingTheAppClearsAMemoryPauseAndAppliesTheRemoteNote() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("resume-a")
        val hostB = MemoryHost("resume-b")
        val engineA = engine(SyncApi(server), hostA, "A")
        val engineB = SyncEngine(SyncApi(server), SyncEngineOptions(automatic = { false }))
        engineB.attach(hostB)
        try {
            engineA.registerAndSettle("memory@example.com", "synthetic passphrase")
            hostA.put("Notes/synthetic.famd", noteFamd("2026-01-01T00:00:00Z").encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("memory@example.com", "synthetic passphrase")
            engineB.syncNow()
            val changed = noteFamd("2026-02-01T00:00:00Z").replace("# Seite", "# Changed")
            hostA.put("Notes/synthetic.famd", changed.encodeToByteArray(), 2_000)
            engineA.syncNow()
            hostB.failWritesWithOom = true
            engineB.syncNow()
            assertEquals(SyncStatus.PAUSED, engineB.state.value.status)
            hostB.failWritesWithOom = false
            engineB.resumeAutomaticSync()
            withTimeout(5_000) {
                while (engineB.state.value.status != SyncStatus.IDLE) delay(10)
            }
            kotlin.test.assertContentEquals(changed.encodeToByteArray(), hostB.read("Notes/synthetic.famd"))
        } finally {
            hostB.failWritesWithOom = false
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun anOversizedNoteSyncsWithoutPausingOrDroppingItsSibling() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("cap-a")
        val hostB = MemoryHost("cap-b")
        val engineA = engine(SyncApi(server), hostA, "A")
        val engineB = engine(SyncApi(server), hostB, "B")
        val kept = noteFamd("2026-03-01T00:00:00Z").encodeToByteArray()
        val huge = noteFamd("2026-03-02T00:00:00Z").encodeToByteArray()
        try {
            engineA.registerAndSettle("memory@example.com", "synthetic passphrase")
            hostA.put("Notes/ok.famd", kept, 1_000)
            hostA.put("Notes/huge.famd", huge, 1_000)
            hostA.reportedSizes["Notes/huge.famd"] = MAX_SYNC_DOCUMENT_BYTES.toLong() + 1
            engineA.syncNow()
            assertEquals(SyncStatus.IDLE, engineA.state.value.status)
            assertTrue(engineA.state.value.error?.contains("memory is low") != true)
            kotlin.test.assertContentEquals(huge, hostA.read("Notes/huge.famd"))
            engineB.loginAndSettle("memory@example.com", "synthetic passphrase")
            engineB.syncNow()
            assertEquals(SyncStatus.IDLE, engineB.state.value.status)
            kotlin.test.assertContentEquals(kept, hostB.read("Notes/ok.famd"))
            // It used to be skipped, so the note was on the desktop but never on the phone.
            kotlin.test.assertContentEquals(huge, hostB.read("Notes/huge.famd"))
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun aHandwritingNoteAboveTheParseCapArrivesByteForByteAndStaysQuiet() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("big-a")
        val hostB = MemoryHost("big-b")
        val engineA = engine(SyncApi(server), hostA, "Laptop")
        val engineB = engine(SyncApi(server), hostB, "Phone")
        // A real >16 MB v2 note: an ink marker body plus one long packed stroke list.
        val strokes = JsonValue.Arr()
        val block = "!".repeat(45 * 1_000)
        repeat(420) { index ->
            strokes.items.add(JsonValue.Obj().put("id", jsonString("s$index")).put("famdPts", jsonString(block)))
        }
        val payload = emptyFamdPayload("2026-11-21T13:00:00Z").put("ink", JsonValue.Obj().put("strokes", strokes))
        val big = serializeFamd("<!-- fanotes-ink:synthetic -->", payload, "v2").encodeToByteArray()
        assertTrue(big.size > MAX_SYNC_DOCUMENT_BYTES)
        try {
            engineA.registerAndSettle("big@example.com", "synthetic passphrase")
            hostA.put("Chemie/Heft.md", "<!-- fanotes-ink:synthetic -->\n".encodeToByteArray(), 1_000)
            hostA.put("Chemie/Heft.famd", big, 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("big@example.com", "synthetic passphrase")
            engineB.syncNow()
            assertEquals(SyncStatus.IDLE, engineB.state.value.status)
            assertEquals(null, engineB.state.value.error)
            kotlin.test.assertContentEquals(big, hostB.read("Chemie/Heft.famd"))
            // The next cycles on both sides upload nothing and make no conflict copy.
            val mark = server.callCount()
            engineB.syncNow()
            engineA.syncNow()
            assertTrue(server.callsSince(mark).none { it.method == "PUT" })
            assertTrue(synchronized(hostB.files) { hostB.files.keys.none { it.contains("Konflikt") } })
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun aBlankGuestNoteSyncsWithoutPausingOrExpandingInk() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("guest-a")
        val hostB = MemoryHost("guest-b")
        val engineA = engine(SyncApi(server), hostA, "A")
        val engineB = engine(SyncApi(server), hostB, "B")
        val blank = serializeFamd("", emptyFamdPayload("2026-11-06T00:00:00Z"), "v2")
        val reused = serializeFamd(
            "Gast",
            emptyFamdPayload("2026-11-06T00:00:00Z").put("ink", JsonValue.Obj().put("strokes", JsonValue.Arr())),
            "v2",
        )
        try {
            engineA.registerAndSettle("guest-sync@example.com", "synthetic passphrase")
            hostA.put("Notes/guest-blank.famd", blank.encodeToByteArray(), 1_000)
            hostA.put("Notes/guest-reused.famd", reused.encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("guest-sync@example.com", "synthetic passphrase")
            engineB.syncNow()
            assertEquals(SyncStatus.IDLE, engineA.state.value.status)
            assertEquals(SyncStatus.IDLE, engineB.state.value.status)
            kotlin.test.assertContentEquals(blank.encodeToByteArray(), hostB.read("Notes/guest-blank.famd"))
            kotlin.test.assertContentEquals(reused.encodeToByteArray(), hostB.read("Notes/guest-reused.famd"))
            assertTrue(!blank.contains("\"points\"") && !reused.contains("\"points\""))
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun aLocalNoteOverAnOldTombstoneIsRecreatedOnceAndThenStaysQuiet() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("tomb-a")
        val hostB = MemoryHost("tomb-b")
        val engineA = engine(SyncApi(server), hostA, "Tablet A")
        val engineB = engine(SyncApi(server), hostB, "Tablet B")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Notes/Old.md", "Old note from A\n".encodeToByteArray(), 1_000)
            engineA.syncNow()
            synchronized(hostA.files) { hostA.files.remove("Notes/Old.md") }
            engineA.markDeleted("Notes/Old.md")
            engineA.syncNow()
            hostA.put("Notes/Later.md", "Written after the delete\n".encodeToByteArray(), 2_000)
            engineA.syncNow()
            // B kept the note from before it signed in. Its first pull passes the tombstone
            // (no path, so nothing to match) and moves the cursor beyond it.
            val kept = "Kept on B and never deleted here\n".encodeToByteArray()
            hostB.put("Notes/Old.md", kept, 3_000)
            val before = server.callCount()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            val puts = server.callsSince(before).filter { it.method == "PUT" }
            val rejected = puts.single { it.status == 409 }
            assertEquals("0", rejected.ifMatch)
            val retries = puts.filter { it.fileId == rejected.fileId }
            assertEquals(listOf(409, 200), retries.map { it.status })
            assertTrue(retries.last().ifMatch != "0")

            val mark = server.callCount()
            engineB.syncNow()
            val next = server.callsSince(mark)
            assertTrue(next.none { it.status == 409 })
            assertTrue(next.none { it.method == "PUT" })
            assertEquals(SyncStatus.IDLE, engineB.state.value.status)

            engineA.syncNow()
            kotlin.test.assertContentEquals(kept, hostA.read("Notes/Old.md"))
            assertEquals("Written after the delete\n", hostB.read("Notes/Later.md").decodeToString())
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun aRefusedUploadBecomesAConflictCopyAndIsNotSentAgain() = runBlocking {
        // Once with `reason`, once as an older server that only sends the entry.
        for (legacy in listOf(false, true)) {
            val server = MemorySyncServer().apply { legacyConflicts = legacy }
            val host = MemoryHost("guard-$legacy")
            val engine = engine(SyncApi(server), host, "Tablet")
            try {
                engine.registerAndSettle("ada@example.com", "correct horse")
                val full = "Eine Zeile mit Inhalt.\n".repeat(60).encodeToByteArray()
                host.put("Notes/Lang.md", full, 1_000)
                engine.syncNow()
                val shorter = "Eine Zeile mit Inhalt.\n".encodeToByteArray()
                host.put("Notes/Lang.md", shorter, 2_000)
                server.refuseOverwrites = true
                val before = server.callCount()
                engine.syncNow()
                val first = server.callsSince(before)
                val refused = first.single { it.method == "PUT" && it.status == 409 }
                assertEquals(1, first.count { it.method == "PUT" && it.fileId == refused.fileId }, "legacy=$legacy")
                kotlin.test.assertContentEquals(full, host.read("Notes/Lang.md"))
                val copy = synchronized(host.files) { host.files.keys.single { it.startsWith("Notes/Lang (Konflikt") } }
                kotlin.test.assertContentEquals(shorter, host.read(copy))
                assertTrue(engine.state.value.conflicts.any { it.path == "Notes/Lang.md" && it.copyPath == copy })

                val mark = server.callCount()
                engine.syncNow()
                val second = server.callsSince(mark)
                assertTrue(second.none { it.method == "PUT" && it.fileId == refused.fileId }, "legacy=$legacy")
                assertTrue(second.none { it.status == 409 }, "legacy=$legacy")
                // The conflict copy is a new file, so the guard has nothing to protect and it uploads.
                assertEquals(1, second.count { it.method == "PUT" && it.status == 200 && it.ifMatch == "0" })
                kotlin.test.assertContentEquals(full, host.read("Notes/Lang.md"))
                assertEquals(SyncStatus.IDLE, engine.state.value.status)
            } finally {
                engine.close()
            }
        }
    }

    @Test
    fun aNewerEntryBelowTheCursorIsAppliedWhenTheUploadIsRejected() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("stale-a")
        val hostB = MemoryHost("stale-b")
        val engineA = engine(SyncApi(server), hostA, "Tablet A")
        val engineB = engine(SyncApi(server), hostB, "Tablet B")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Notes/Shared.md", "First version\n".encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            assertEquals("First version\n", hostB.read("Notes/Shared.md").decodeToString())
            val edit = server.callCount()
            hostA.put("Notes/Shared.md", "Second version from A\n".encodeToByteArray(), 2_000)
            engineA.syncNow()
            val sharedId = server.callsSince(edit).single { it.method == "PUT" && it.status == 200 }.fileId!!
            hostA.put("Notes/Other.md", "A later note\n".encodeToByteArray(), 2_500)
            engineA.syncNow()
            // B's pull lists only the later note, so its cursor moves past A's edit without applying it.
            server.hiddenIds = setOf(sharedId)
            engineB.syncNow()
            server.hiddenIds = emptySet()
            assertEquals("A later note\n", hostB.read("Notes/Other.md").decodeToString())
            assertEquals("First version\n", hostB.read("Notes/Shared.md").decodeToString())
            engineB.syncNow()
            assertEquals("First version\n", hostB.read("Notes/Shared.md").decodeToString())

            hostB.put("Notes/Shared.md", "Edited on B\n".encodeToByteArray(), 3_000)
            val before = server.callCount()
            engineB.syncNow()
            val first = server.callsSince(before)
            assertEquals(1, first.count { it.method == "PUT" && it.status == 409 })
            assertEquals("Second version from A\n", hostB.read("Notes/Shared.md").decodeToString())
            val copy = synchronized(hostB.files) { hostB.files.keys.single { it.startsWith("Notes/Shared (Konflikt") } }
            assertEquals("Edited on B\n", hostB.read(copy).decodeToString())
            assertTrue(engineB.state.value.conflicts.any { it.path == "Notes/Shared.md" && it.copyPath == copy })

            val mark = server.callCount()
            engineB.syncNow()
            assertTrue(server.callsSince(mark).none { it.status == 409 })
            engineA.syncNow()
            assertEquals("Second version from A\n", hostA.read("Notes/Shared.md").decodeToString())
            assertEquals("Edited on B\n", hostA.read(copy).decodeToString())
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun aRemoteFileWhoseNameIsTooLongIsSkippedWhileTheRestOfTheSyncRuns() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("long-a")
        val hostB = MemoryHost("long-b")
        val engineA = engine(SyncApi(server), hostA, "Laptop A")
        val engineB = engine(SyncApi(server), hostB, "Tablet B")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            engineB.loginAndSettle("ada@example.com", "correct horse")
            // 256 bytes: allowed on the laptop, too long for this device.
            val tooLong = "Chemie/" + "ü".repeat(128) + ".png"
            hostA.put(tooLong, byteArrayOf(1, 2, 3), 1_000)
            hostA.put("Chemie/Good.md", "Still arrives\n".encodeToByteArray(), 1_500)
            engineA.syncNow()
            engineB.syncNow()
            assertEquals(SyncStatus.IDLE, engineB.state.value.status)
            assertEquals(null, engineB.state.value.error)
            assertEquals("Still arrives\n", hostB.read("Chemie/Good.md").decodeToString())
            assertTrue(synchronized(hostB.files) { tooLong !in hostB.files })
            assertTrue(engineB.state.value.log.any { it.level == "warn" && it.text.contains("too long") })
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    /** A transport that lets [tamper] rewrite what the real in-memory server answers (a malicious or buggy server). */
    private fun tampering(server: MemorySyncServer, tamper: suspend (SyncHttpRequest, SyncHttpResponse) -> SyncHttpResponse) =
        SyncApi(SyncTransport { request -> tamper(request, server.execute(request)) })

    private fun blobAnswer(like: SyncHttpResponse, blob: ByteArray) = SyncHttpResponse(
        200,
        like.headers + ("x-fanotes-sha256" to sha256Hex(blob)),
        blob,
    )

    @Test
    fun aContentBlobServedInPlaceOfItsMetadataBlobIsNeverWritten() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("swap-a")
        val hostC = MemoryHost("swap-c")
        val engineA = engine(SyncApi(server), hostA, "Tablet A")
        val engineC = engine(tampering(server) { request, response ->
            if (request.method == "GET" && Regex("/files/[0-9a-f]{64}$").containsMatchIn(request.url) && response.status == 200) {
                // Same key and same AAD: the metadata blob decrypts fine, but its SHA-256 is not the one the metadata names.
                blobAnswer(response, java.util.Base64.getDecoder().decode(response.headers["x-fanotes-meta"].orEmpty()))
            } else response
        }, hostC, "Tablet C")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Notes/N.md", "secret one\n".encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineC.loginAndSettle("ada@example.com", "correct horse")
            engineC.syncNow()
            assertTrue(synchronized(hostC.files) { hostC.files.isEmpty() }, "nothing written from a swapped blob")
        } finally {
            engineA.close()
            engineC.close()
        }
    }

    @Test
    fun aContentBlobServedAsTheMetadataIsNeverWritten() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("swapmeta-a")
        val hostC = MemoryHost("swapmeta-c")
        val engineA = engine(SyncApi(server), hostA, "Tablet A")
        var tampered = 0
        val engineC = engine(tampering(server) { request, response ->
            if (request.method == "GET" && request.url.contains("/changes") && response.status == 200) {
                val body = response.body.decodeToString()
                val id = Regex("\"id\":\"([0-9a-f]{64})\"").find(body)?.groupValues?.get(1)
                if (id != null) {
                    val file = server.execute(SyncHttpRequest("GET", request.url.substringBefore("/changes") + "/files/" + id, request.headers, null))
                    tampered += 1
                    val swapped = body.replace(Regex("\"meta\":\"[^\"]*\""), "\"meta\":\"" + java.util.Base64.getEncoder().encodeToString(file.body) + "\"")
                    SyncHttpResponse(response.status, response.headers, swapped.encodeToByteArray())
                } else response
            } else response
        }, hostC, "Tablet C")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Notes/N.md", "secret two\n".encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineC.loginAndSettle("ada@example.com", "correct horse")
            engineC.syncNow()
            assertTrue(tampered > 0, "the change list was tampered")
            assertTrue(synchronized(hostC.files) { hostC.files.isEmpty() }, "nothing written from a swapped meta")
        } finally {
            engineA.close()
            engineC.close()
        }
    }

    @Test
    fun anOlderVersionsContentNextToTheCurrentMetadataIsNeverWritten() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("old-a")
        val hostB = MemoryHost("old-b")
        val hostC = MemoryHost("old-c")
        val engineA = engine(SyncApi(server), hostA, "Tablet A")
        var oldBlob: ByteArray? = null
        var replay = false
        val replaying = tampering(server) { request, response ->
            val isDownload = request.method == "GET" && Regex("/files/[0-9a-f]{64}$").containsMatchIn(request.url) && response.status == 200
            if (isDownload && oldBlob == null) oldBlob = response.body
            if (isDownload && replay) blobAnswer(response, oldBlob!!) else response
        }
        val engineB = engine(replaying, hostB, "Tablet B")
        val engineC = engine(replaying, hostC, "Tablet C")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Notes/N.md", "version one\n".encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            assertEquals("version one\n", hostB.read("Notes/N.md").decodeToString())
            assertTrue(oldBlob != null)
            hostA.put("Notes/N.md", "version two, newer\n".encodeToByteArray(), 2_000)
            engineA.syncNow()
            replay = true
            engineB.syncNow()
            assertEquals("version one\n", hostB.read("Notes/N.md").decodeToString(), "no rollback or corruption")
            engineC.loginAndSettle("ada@example.com", "correct horse")
            engineC.syncNow()
            assertTrue(synchronized(hostC.files) { hostC.files.isEmpty() }, "old content under new metadata is not written")
            replay = false
            engineB.syncNow()
            engineC.syncNow()
            assertEquals("version two, newer\n", hostB.read("Notes/N.md").decodeToString())
            assertEquals("version two, newer\n", hostC.read("Notes/N.md").decodeToString())
        } finally {
            engineA.close()
            engineB.close()
            engineC.close()
        }
    }

    @Test
    fun aDamagedRemoteBlobIsSkippedWhileTheRestOfThePullAndThePushRun() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("damaged-a")
        val hostB = MemoryHost("damaged-b")
        val engineA = engine(SyncApi(server), hostA, "Tablet A")
        val engineB = engine(SyncApi(server), hostB, "Tablet B")
        suspend fun skippedIds(): List<String> {
            val state = parseJson(hostB.readState("damaged-b")!!) as JsonValue.Obj
            return state.array("skipped")?.items.orEmpty().mapNotNull { (it as? JsonValue.Obj)?.string("id") }
        }
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Notes/Base.md", "Base note\n".encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            val badUpload = server.callCount()
            hostA.put("Notes/Bad.md", "This blob arrives damaged\n".encodeToByteArray(), 2_000)
            engineA.syncNow()
            val badId = server.callsSince(badUpload).single { it.method == "PUT" && it.status == 200 }.fileId!!
            hostA.put("Notes/Good.md", "This one arrives intact\n".encodeToByteArray(), 2_500)
            engineA.syncNow()

            server.damagedIds = setOf(badId)
            hostB.put("Notes/Base.md", "Edited on B\n".encodeToByteArray(), 3_000)
            val before = server.callCount()
            engineB.syncNow()
            val cycle = server.callsSince(before)
            // The damaged entry did not stop the cycle: the next entry and the local edit both went through.
            assertEquals(SyncStatus.IDLE, engineB.state.value.status)
            assertEquals(null, engineB.state.value.error)
            assertEquals("This one arrives intact\n", hostB.read("Notes/Good.md").decodeToString())
            assertTrue(synchronized(hostB.files) { "Notes/Bad.md" !in hostB.files })
            assertEquals(1, cycle.count { it.method == "PUT" && it.status == 200 })
            assertTrue(badId in skippedIds())
            assertTrue(engineB.state.value.log.any { it.level == "warn" && it.text.contains("tried again later") })
            // A later pull retries it from the skip list; still damaged, it stays there and is not logged again.
            val warnings = engineB.state.value.log.count { it.level == "warn" }
            engineB.syncNow()
            assertTrue(badId in skippedIds())
            assertEquals(warnings, engineB.state.value.log.count { it.level == "warn" })
            engineA.syncNow()
            assertEquals("Edited on B\n", hostA.read("Notes/Base.md").decodeToString())

            server.damagedIds = emptySet()
            engineB.syncNow()
            assertEquals("This blob arrives damaged\n", hostB.read("Notes/Bad.md").decodeToString())
            assertTrue(badId !in skippedIds())
            assertEquals(SyncStatus.IDLE, engineB.state.value.status)
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    private fun noteFamd(updatedAt: String): String {
        val ink = JsonValue.Obj()
        ink.put("updatedAt", jsonString(updatedAt))
        val stroke = JsonValue.Obj()
        val points = JsonValue.Arr()
        repeat(24) { index ->
            val point = JsonValue.Obj()
            point.put("x", ch.fasrv.fanotes.json.jsonNumber(index.toDouble()))
            point.put("y", ch.fasrv.fanotes.json.jsonNumber(1.0))
            points.items.add(point)
        }
        stroke.put("points", points)
        ink.put("strokes", JsonValue.Arr(mutableListOf(stroke)))
        val payload = emptyFamdPayload(updatedAt)
        payload.put("ink", ink)
        payload.put("updatedAt", jsonString(updatedAt))
        return serializeFamd("# Seite\n\n${"Wort ".repeat(40)}", payload)
    }

    @Test
    fun uploadsRunInParallelWithinTheBoundAndEveryFileArrives() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val engine = engine(SyncApi(server), host, "Tablet")
        val otherHost = MemoryHost("other")
        val other = engine(SyncApi(server), otherHost, "Other")
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            for (index in 1..12) host.put("Notes/N$index.md", "Note $index\n".encodeToByteArray(), 1_000L + index)
            val running = java.util.concurrent.atomic.AtomicInteger()
            val peak = java.util.concurrent.atomic.AtomicInteger()
            // Latch instead of a sleep: an upload holds until a second one is in flight, so the overlap never
            // depends on machine speed. Sequential uploads would never reach two and fail on the timeout.
            val overlapped = kotlinx.coroutines.CompletableDeferred<Unit>()
            server.beforeRequestWith = { request ->
                if (request.method == "PUT") {
                    val now = running.incrementAndGet()
                    peak.accumulateAndGet(now) { a, b -> maxOf(a, b) }
                    if (now >= 2) overlapped.complete(Unit)
                    try {
                        withTimeout(10_000) { overlapped.await() }
                    } finally {
                        running.decrementAndGet()
                    }
                }
            }
            val progress = java.util.Collections.synchronizedList(mutableListOf<Int>())
            // Unconfined: every published value is seen in order, none is conflated away under load.
            val watcher = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Unconfined).launch {
                engine.state.collect { state -> state.progress?.takeIf { it.phase == "push" }?.let { progress += it.done } }
            }
            engine.syncNow()
            watcher.cancel()
            server.beforeRequestWith = null
            assertTrue(peak.get() > 1, "uploads were sequential, peak=${peak.get()}")
            assertTrue(peak.get() <= PUSH_CONCURRENCY, "peak=${peak.get()}")
            assertTrue(progress.contains(12) && progress == progress.sorted(), "progress: $progress")
            other.loginAndSettle("ada@example.com", "correct horse")
            other.syncNow()
            for (index in 1..12) assertEquals("Note $index\n", otherHost.read("Notes/N$index.md").decodeToString())
        } finally {
            other.close()
            engine.close()
        }
    }

    @Test
    fun logoutMidUploadStopsAfterTheFilesInFlightAndSendsNothingMore() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val engine = engine(SyncApi(server), host, "Tablet")
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            for (index in 1..30) host.put("Notes/N$index.md", "Note $index\n".encodeToByteArray(), 1_000L + index)
            server.beforeRequest = { delay(40) }
            val sync = launch { engine.syncNow() }
            val start = server.callCount()
            withTimeout(10_000) { while (server.callsSince(start).count { it.method == "PUT" } < 4) delay(5) }
            val putsAtLogout = server.callsSince(start).count { it.method == "PUT" }
            engine.logout()
            sync.join()
            val puts = server.callsSince(start).count { it.method == "PUT" }
            assertTrue(puts - putsAtLogout <= PUSH_CONCURRENCY, "files in flight only: ${puts - putsAtLogout}")
            assertTrue(puts < 30, "the logout did not wait for the whole cycle ($puts)")
            assertEquals(SyncStatus.SIGNED_OUT, engine.state.value.status)
            val settled = server.callCount()
            delay(300)
            assertEquals(settled, server.callCount(), "nothing reaches the server after the logout")
            assertEquals("POST", server.callsSince(start).last().method, "the logout request is the last one")
            assertTrue(!engine.state.value.stopping)
        } finally {
            server.beforeRequest = null
            engine.close()
        }
    }

    @Test
    fun logoutMidDownloadKeepsTheCursorSoTheRestIsNotLost() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("a")
        val engineA = engine(SyncApi(server), hostA, "Tablet")
        val hostB = MemoryHost("b")
        val engineB = engine(SyncApi(server), hostB, "Other")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            for (index in 1..20) hostA.put("Notes/N$index.md", "Note $index\n".encodeToByteArray(), 1_000L + index)
            engineA.syncNow()
            // The hook is installed before the login: sign-in starts the pull cycle at once, so a hook set
            // afterwards raced with it. The third download holds until the logout has asked the cycle to stop.
            val fileGets = java.util.concurrent.atomic.AtomicInteger()
            val reached = kotlinx.coroutines.CompletableDeferred<Unit>()
            val release = kotlinx.coroutines.CompletableDeferred<Unit>()
            server.beforeRequestWith = { request ->
                if (request.method == "GET" && request.url.contains("/files/") && fileGets.incrementAndGet() == 3) {
                    reached.complete(Unit)
                    withTimeout(10_000) { release.await() }
                }
            }
            engineB.login("ada@example.com", "correct horse")
            withTimeout(10_000) { reached.await() }
            val logout = launch { engineB.logout() }
            withTimeout(10_000) { engineB.state.first { it.stopping } }
            release.complete(Unit)
            logout.join()
            assertEquals(3, fileGets.get(), "the download in flight finishes, no further one starts")
            assertTrue(hostB.files.size < 20, "the pull stopped early (${hostB.files.size})")
            val settled = server.callCount()
            delay(300)
            assertEquals(settled, server.callCount(), "nothing reaches the server after the logout")
            // Signing in again starts from an empty state and fetches everything: nothing was lost.
            server.beforeRequestWith = null
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            for (index in 1..20) assertEquals("Note $index\n", hostB.read("Notes/N$index.md").decodeToString())
        } finally {
            server.beforeRequest = null
            engineB.close()
            engineA.close()
        }
    }

    @Test
    fun switchingTheVaultMidUploadStopsTheCycleAndTheResumeUploadsEachFileOnce() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val engine = engine(SyncApi(server), host, "Tablet")
        val otherHost = MemoryHost("other")
        val other = engine(SyncApi(server), otherHost, "Other")
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            for (index in 1..30) host.put("Notes/N$index.md", "Note $index\n".encodeToByteArray(), 1_000L + index)
            server.beforeRequest = { delay(40) }
            val start = server.callCount()
            val sync = launch { engine.syncNow() }
            withTimeout(10_000) { while (server.callsSince(start).count { it.method == "PUT" } < 4) delay(5) }
            val putsAtStop = server.callsSince(start).count { it.method == "PUT" }
            engine.switchVault()
            val atStop = server.callsSince(start).count { it.method == "PUT" }
            assertTrue(atStop - putsAtStop <= PUSH_CONCURRENCY, "files in flight only: ${atStop - putsAtStop}")
            assertTrue(atStop < 30, "the switch did not wait for the whole cycle ($atStop)")
            sync.join()
            server.beforeRequest = null
            // The follow-up cycle resumes from the saved bases.
            engine.syncNow()
            engine.syncNow()
            val calls = server.callsSince(start).filter { it.method == "PUT" }
            assertEquals(30, calls.map { it.fileId }.toSet().size, "every file reached the server")
            assertEquals(30, calls.size, "no file was uploaded twice")
            other.loginAndSettle("ada@example.com", "correct horse")
            other.syncNow()
            for (index in 1..30) assertEquals("Note $index\n", otherHost.read("Notes/N$index.md").decodeToString())
        } finally {
            server.beforeRequest = null
            other.close()
            engine.close()
        }
    }

    @Test
    fun startThenPauseNeverPublishesOfflineAndTheCycleCompletes() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val engine = engine(SyncApi(server), host, "Phone")
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            host.put("Notes/Hello.md", "Hello\n".encodeToByteArray(), 1_000)
            engine.syncNow()
            val seen = java.util.Collections.synchronizedList(mutableListOf<SyncStatus>())
            val watcher = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Default).launch { engine.state.collect { seen += it.status } }
            // A slow request keeps the first cycle in flight while the timer is paused, as boot() does.
            server.beforeRequest = { delay(150) }
            engine.start()
            engine.pauseAutomaticSync()
            withTimeout(10_000) { while (engine.state.value.lastSyncAt == null || engine.state.value.status != SyncStatus.IDLE || server.callCount() < 3) delay(20) }
            delay(400)
            watcher.cancel()
            assertTrue(SyncStatus.OFFLINE !in seen, "statuses: $seen")
            assertEquals(SyncStatus.IDLE, engine.state.value.status)
        } finally {
            engine.close()
        }
    }

    /** A push, a widget or a job starts the app's process: it knows the account but sends nothing until it is asked to. */
    @Test
    fun aQuietStartKnowsTheAccountAndSyncsOnlyWhenAsked() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val first = engine(SyncApi(server), host, "Phone")
        val quiet = engine(SyncApi(server), host, "Phone")
        try {
            first.registerAndSettle("ada@example.com", "correct horse")
            first.close()
            val before = server.callCount()
            quiet.start(syncNow = false)
            delay(400)
            assertTrue(quiet.state.value.account != null, "the account is known")
            assertEquals(before, server.callCount(), "no request")
            // The notes job asks for a cycle; the timer stays off.
            quiet.syncNow("background")
            val afterJob = server.callCount()
            assertTrue(afterJob > before)
            delay(400)
            assertEquals(afterJob, server.callCount())
            assertEquals(1L, quiet.completedCycles())
        } finally {
            quiet.close()
        }
    }

    @Test
    fun theAppComingToTheFrontAfterAQuietStartSyncsAtOnce() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val first = engine(SyncApi(server), host, "Phone")
        val quiet = engine(SyncApi(server), host, "Phone")
        try {
            first.registerAndSettle("ada@example.com", "correct horse")
            first.close()
            quiet.start(syncNow = false)
            quiet.resumeAutomaticSync()
            withTimeout(10_000) { while (quiet.completedCycles() == 0L) delay(20) }
        } finally {
            quiet.close()
        }
    }

    /** A cold start from the launcher: the screen appears while the session is still being read. */
    @Test
    fun comingToTheFrontWhileAQuietStartLoadsTheSessionStillSyncsAtOnce() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val first = engine(SyncApi(server), host, "Phone")
        lateinit var quiet: SyncEngine
        val slow = object : SyncHost by host {
            override suspend fun readSecrets(): String? {
                quiet.resumeAutomaticSync()
                delay(200)
                return host.readSecrets()
            }
        }
        quiet = engine(SyncApi(server), slow, "Phone")
        try {
            first.registerAndSettle("ada@example.com", "correct horse")
            first.close()
            quiet.start(syncNow = false)
            withTimeout(10_000) { while (quiet.completedCycles() == 0L) delay(20) }
        } finally {
            quiet.close()
        }
    }

    @Test
    fun aBackgroundJobLoadsTheStoredSessionOnceAndNeverInventsOne() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val first = engine(SyncApi(server), host, "Phone")
        val restarted = engine(SyncApi(server), host, "Phone")
        val signedOut = engine(SyncApi(server), MemoryHost("empty"), "Phone")
        try {
            first.registerAndSettle("ada@example.com", "correct horse")
            // A restarted process (WorkManager job without the app screen) finds the session in the host.
            assertTrue(restarted.startIfNeeded())
            restarted.pauseAutomaticSync()
            assertTrue(restarted.startIfNeeded(), "a second call keeps the session")
            // Without a session the job learns that and can stop itself: nothing is signed in on its own.
            assertTrue(!signedOut.startIfNeeded())
            assertEquals(SyncStatus.SIGNED_OUT, signedOut.state.value.status)
        } finally {
            signedOut.close()
            restarted.close()
            first.close()
        }
    }

    @Test
    fun cancellingARunningCycleDoesNotPublishOffline() = runBlocking {
        val server = MemorySyncServer()
        val engine = engine(SyncApi(server), MemoryHost("vault"), "Phone")
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            val entered = kotlinx.coroutines.CompletableDeferred<Unit>()
            server.beforeRequest = { entered.complete(Unit); delay(60_000) }
            val job = launch { runCatching { engine.syncNow() } }
            withTimeout(10_000) { entered.await() }
            job.cancelAndJoin()
            server.beforeRequest = null
            assertTrue(engine.state.value.status != SyncStatus.OFFLINE, "status ${engine.state.value.status}")
            assertEquals(null, engine.state.value.error)
        } finally {
            engine.close()
        }
    }

    @Test
    fun aRealTransportFailureStillPublishesOffline() = runBlocking {
        val server = MemorySyncServer()
        val engine = engine(SyncApi(server), MemoryHost("vault"), "Phone")
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            server.failTransport = true
            engine.syncNow()
            assertEquals(SyncStatus.OFFLINE, engine.state.value.status)
        } finally {
            engine.close()
        }
    }

    @Test
    fun aFolderDeleteFromAStaleDeviceKeepsTheNewerNoteAndLeavesNoMarkBehind() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Laptop")
        val engineB = engine(SyncApi(server), hostB, "Tablet")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Old/Note.md", "old\n".encodeToByteArray(), 1_000)
            hostA.put("Old/Other.md", "other\n".encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            assertEquals("old\n", hostB.read("Old/Note.md").decodeToString())

            // The laptop publishes a newer version; the tablet then deletes the folder with its old view.
            hostA.put("Old/Note.md", "new from the laptop\n".encodeToByteArray(), 2_000)
            engineA.syncNow()
            hostB.files.remove("Old/Note.md")
            hostB.files.remove("Old/Other.md")
            engineB.markDeleted("Old")
            engineB.syncNow()
            assertEquals("new from the laptop\n", hostB.read("Old/Note.md").decodeToString())
            assertTrue("Old/Other.md" !in hostB.files)
            engineA.syncNow()
            assertEquals("new from the laptop\n", hostA.read("Old/Note.md").decodeToString())
            assertTrue("Old/Other.md" !in hostA.files)

            // Later the note is missing without a delete. The used-up mark must not delete it everywhere.
            hostB.files.remove("Old/Note.md")
            engineB.syncNow()
            assertEquals("new from the laptop\n", hostB.read("Old/Note.md").decodeToString())
            engineA.syncNow()
            assertEquals("new from the laptop\n", hostA.read("Old/Note.md").decodeToString())
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    private fun storyScene(vararg paragraphs: Triple<String, String, String>, vectors: Map<String, Map<String, Int>> = emptyMap()) =
        ("{\"format\":\"fanotes-story-scene-v1\",\"id\":\"scene000001\",\"paragraphs\":[" + paragraphs.joinToString(",") { (id, key, text) ->
            val v = (vectors[id] ?: mapOf("laptop" to 1)).entries.joinToString(",") { "\"${it.key}\":${it.value}" }
            "{\"id\":\"$id\",\"key\":\"$key\",\"v\":{$v},\"style\":\"body\",\"runs\":[{\"text\":\"$text\"}]}"
        } + "]}\n").encodeToByteArray()

    private suspend fun storyTexts(host: MemoryHost, path: String) = ((parseJson(host.read(path).decodeToString()) as JsonValue.Obj).array("paragraphs")!!.items)
        .map { it as JsonValue.Obj }.filter { it["deleted"] == null }.map { p -> p.array("runs")!!.items.joinToString("") { (it as JsonValue.Obj).string("text")!! } }

    @Test
    fun storyScenesMergeParagraphByParagraphWithoutAConflictCopy() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Laptop")
        val engineB = engine(SyncApi(server), hostB, "Tablet")
        val path = "Bücher/Roman.story/scenes/scene000001.json"
        val long = "über Straßen und Brücken ".repeat(40)
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put(path, storyScene(Triple("para000001", "a0", "Eins $long"), Triple("para000002", "a1", "Zwei $long"), Triple("para000003", "a2", "Drei $long")), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            // A edits the first paragraph, B the third and adds a fourth; both edit the second.
            hostA.put(path, storyScene(Triple("para000001", "a0", "Eins neu"), Triple("para000002", "a1", "Zwei vom Laptop"), Triple("para000003", "a2", "Drei $long"),
                vectors = mapOf("para000001" to mapOf("laptop" to 2), "para000002" to mapOf("laptop" to 2))), 2_000)
            hostB.put(path, storyScene(Triple("para000001", "a0", "Eins $long"), Triple("para000002", "a1", "Zwei vom Tablet"), Triple("para000003", "a2", "Drei neu"), Triple("para000004", "a3", "Vier"),
                vectors = mapOf("para000002" to mapOf("laptop" to 1, "tablet" to 1), "para000003" to mapOf("laptop" to 1, "tablet" to 1), "para000004" to mapOf("tablet" to 1))), 3_000)
            engineA.syncNow()
            engineB.syncNow()
            engineA.syncNow()
            engineB.syncNow()
            assertEquals(hostA.read(path).decodeToString(), hostB.read(path).decodeToString())
            val texts = storyTexts(hostA, path)
            for (expected in listOf("Eins neu", "Zwei vom Laptop", "Zwei vom Tablet", "Drei neu", "Vier")) assertTrue(expected in texts, expected)
            assertTrue(hostA.files.keys.none { it.contains("Konflikt") })
            assertTrue(hostB.files.keys.none { it.contains("Konflikt") })
            // A truncated file (paragraphs gone without tombstones) does not replace the scene.
            hostB.put(path, storyScene(Triple("para000001", "a0", "Eins neu"), vectors = mapOf("para000001" to mapOf("laptop" to 2))), 4_000)
            engineB.syncNow()
            engineA.syncNow()
            assertTrue("Vier" in storyTexts(hostA, path))
            assertTrue("Vier" in storyTexts(hostB, path))
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun aStoryFileTheEditorStartedOnDuringTheDownloadIsNotWritten() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Laptop")
        val path = "Bücher/Roman.story/scenes/scene000001.json"
        var armed = false
        var mark = 0
        // Free when sync looks first; the editor is dirty by the time the download is done.
        val engineB = SyncEngine(SyncApi(server), SyncEngineOptions(platform = "android", deviceName = { "Tablet" }, automatic = { false },
            isPathBusy = { it == path && armed && server.callsSince(mark).any { call -> call.method == "GET" && call.fileId != null } }))
        engineB.attach(hostB)
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            engineB.loginAndSettle("ada@example.com", "correct horse")
            hostA.put(path, storyScene(Triple("para000001", "a0", "Eins vom Laptop")), 1_000)
            engineA.syncNow()
            mark = server.callCount()
            armed = true
            engineB.syncNow()
            assertTrue(path !in hostB.files, "nothing was written while the editor held the file")
            armed = false
            engineB.syncNow()
            assertEquals(listOf("Eins vom Laptop"), storyTexts(hostB, path))
        } finally {
            engineA.close()
            engineB.close()
        }
    }


    @Test
    fun aSaveMadeWhileAStorySceneDownloadsIsNotOverwrittenByTheMerge() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Laptop")
        val path = "Bücher/Roman.story/scenes/scene000001.json"
        var armed = false
        var mark = 0
        var saved: ByteArray? = null
        // After the download the editor saves a newer edit and is clean again: the busy check passes.
        val engineB = SyncEngine(SyncApi(server), SyncEngineOptions(platform = "android", deviceName = { "Tablet" }, automatic = { false },
            isPathBusy = { candidate ->
                if (candidate == path && armed && saved == null && server.callsSince(mark).any { call -> call.method == "GET" && call.fileId != null }) {
                    val newer = storyScene(Triple("para000001", "a0", "Eins"), Triple("para000002", "a1", "Zwei vom Tablet, neu gespeichert"),
                        vectors = mapOf("para000002" to mapOf("tablet" to 2)))
                    saved = newer
                    hostB.put(path, newer, 5_000)
                }
                false
            }))
        engineB.attach(hostB)
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            engineB.loginAndSettle("ada@example.com", "correct horse")
            hostA.put(path, storyScene(Triple("para000001", "a0", "Eins"), Triple("para000002", "a1", "Zwei")), 1_000)
            engineA.syncNow()
            engineB.syncNow()
            hostA.put(path, storyScene(Triple("para000001", "a0", "Eins vom Laptop"), Triple("para000002", "a1", "Zwei"),
                vectors = mapOf("para000001" to mapOf("laptop" to 2))), 2_000)
            engineA.syncNow()
            hostB.put(path, storyScene(Triple("para000001", "a0", "Eins"), Triple("para000002", "a1", "Zwei vom Tablet"),
                vectors = mapOf("para000002" to mapOf("tablet" to 1))), 3_000)
            mark = server.callCount()
            armed = true
            engineB.syncNow()
            assertTrue(saved != null, "the save happened during the download")
            assertTrue("Zwei vom Tablet, neu gespeichert" in storyTexts(hostB, path), "the newer save is not overwritten by a merge built from the older snapshot")
            armed = false
            engineB.syncNow()
            engineA.syncNow()
            val texts = storyTexts(hostB, path)
            assertTrue("Eins vom Laptop" in texts && "Zwei vom Tablet, neu gespeichert" in texts, texts.toString())
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    /** Accounts made on the desktop by username (its default since 2026.11) sign in on Android by that name. */
    @Test
    fun aUsernameAccountSignsInAndCanChangeItsPassword() = runBlocking {
        val server = MemorySyncServer()
        val desktopHost = MemoryHost("desktop")
        // The fake server keys accounts by one identifier; this one has no address, like a desktop username account.
        val desktop = engine(SyncApi(server), desktopHost, "Laptop")
        val tabletHost = MemoryHost("tablet")
        val tablet = engine(SyncApi(server), tabletHost, "Tablet")
        try {
            desktop.registerAndSettle("ada.lovelace", "correct horse")
            desktopHost.put("Mathe.md", "# Mathe\n".encodeToByteArray(), 1_000)
            desktop.syncNow()
            tablet.loginAndSettle("Ada.Lovelace", "correct horse")
            tablet.syncNow()
            assertEquals("# Mathe\n", tabletHost.read("Mathe.md").decodeToString())
            tablet.changePassword("correct horse", "brand new secret")
        } finally {
            desktop.close()
            tablet.close()
        }
    }

    @Test
    fun theSignInNamesTheAccountByUsernameOrAddress() {
        assertEquals("\"username\":\"Ada.Lovelace\"", identifierField(" Ada.Lovelace "))
        assertEquals("\"email\":\"ada@example.com\"", identifierField("Ada@Example.com"))
    }

    /** E-22 on Android: another person signs in on the same tablet. Nothing crosses between the two accounts. */
    @Test
    fun signingInToAnotherAccountHoldsTheNotesUntilTheUserTakesThemOver() = runBlocking {
        val server = MemorySyncServer()
        val otherHost = MemoryHost("other")
        val other = engine(SyncApi(server), otherHost, "Other")
        val host = MemoryHost("shared")
        val tablet = engine(SyncApi(server), host, "Schultablet")
        try {
            other.registerAndSettle("zweite@example.com", "correct horse")
            otherHost.put("Eigene.md", "# Eigene\n".encodeToByteArray(), 1_000)
            other.syncNow()
            tablet.registerAndSettle("erste@example.com", "correct horse")
            host.put("Erste.md", "# Erste\n".encodeToByteArray(), 1_000)
            tablet.syncNow()
            tablet.logout()
            tablet.login("zweite@example.com", "correct horse")
            tablet.syncNow()
            assertEquals("erste@example.com", tablet.state.value.foreignVault, "the tablet says whose notes these are")
            assertTrue(tablet.state.value.log.any { it.text.contains("zuletzt mit dem Konto „erste@example.com“") })
            other.syncNow()
            assertTrue(otherHost.files.keys.none { it == "Erste.md" }, "the first account's note never reaches the second account")
            assertTrue(host.files.keys.none { it == "Eigene.md" }, "nothing of the second account is mixed in")

            // The hold survives an app restart.
            val restarted = engine(SyncApi(server), host, "Schultablet")
            try {
                restarted.start()
                restarted.syncNow()
                assertEquals("erste@example.com", restarted.state.value.foreignVault)
            } finally {
                restarted.close()
            }

            // The first person again: no question, the notes are theirs.
            tablet.logout()
            tablet.loginAndSettle("erste@example.com", "correct horse")
            assertEquals(null, tablet.state.value.foreignVault)
            tablet.logout()

            // Taken over on purpose: the notes go up to the second account.
            tablet.login("zweite@example.com", "correct horse")
            assertEquals("erste@example.com", tablet.state.value.foreignVault)
            tablet.adoptForeignVault()
            assertEquals(null, tablet.state.value.foreignVault)
            other.syncNow()
            assertEquals("# Erste\n", otherHost.read("Erste.md").decodeToString())
            assertEquals("# Eigene\n", host.read("Eigene.md").decodeToString())
        } finally {
            other.close()
            tablet.close()
        }
    }

    /**
     * A folder picked through the system file picker stores `a:b.md` as `a_b.md`; that copy came back as a new note
     * and multiplied. Such a note now waits on the server, and everything else still syncs.
     */
    @Test
    fun aNameTheFolderCannotStoreWaitsOnTheServerAndNothingIsRenamed() = runBlocking {
        val server = MemorySyncServer()
        val desktopHost = MemoryHost("desktop")
        val desktop = engine(SyncApi(server), desktopHost, "Laptop")
        val safHost = SafLikeHost()
        val tablet = SyncEngine(SyncApi(server), SyncEngineOptions(platform = "android", deviceName = { "Tablet" }, automatic = { true })).also { it.attach(safHost) }
        try {
            desktop.registerAndSettle("ada@example.com", "correct horse")
            desktopHost.put("Mathe: Kapitel 1?.md", "# Doppelpunkt\n".encodeToByteArray(), 1_000)
            desktopHost.put("Bio/Zelle.md", "# Zelle\n".encodeToByteArray(), 1_000)
            desktop.syncNow()
            tablet.loginAndSettle("ada@example.com", "correct horse")
            tablet.syncNow()
            tablet.syncNow()
            assertEquals(listOf("Bio/Zelle.md"), safHost.files.keys.toList(), "only the name the folder can hold is written")
            assertTrue(tablet.state.value.log.any { "Mathe: Kapitel 1?.md" in it.text && "cannot store" in it.text }, tablet.state.value.log.joinToString { it.text })
            assertEquals(SyncStatus.IDLE, tablet.state.value.status)
            desktop.syncNow()
            assertEquals("# Doppelpunkt\n", desktopHost.read("Mathe: Kapitel 1?.md").decodeToString(), "the note stays on the server and the desktop")
            assertEquals(2, desktopHost.files.size)
        } finally {
            desktop.close()
            tablet.close()
        }
    }

    @Test
    fun sharedStorageNamesFollowTheProvidersRules() {
        assertTrue(fitsSharedStorageNames("Fächer/Grüße 🎉 (1).md"))
        assertTrue(fitsSharedStorageNames("a;b,c=d+e[f]#g&h'i.md"))
        for (bad in listOf("a:b.md", "Ordner?/x.md", "x*.md", "\"zitat\".md", "a<b>.md", "a|b.md", "a\\b.md", "tab\tname.md")) {
            assertTrue(!fitsSharedStorageNames(bad), bad)
        }
    }

    /** Coming back to the app shows what other devices changed at once, not after the next one-minute tick. */
    @Test
    fun comingBackToTheAppSyncsAtOnceWhenTheLastCycleIsOld() = runBlocking {
        val server = MemorySyncServer()
        var clock = 1_000_000L
        val host = MemoryHost("vault")
        val engine = SyncEngine(
            SyncApi(server),
            SyncEngineOptions(platform = "android", deviceName = { "Tablet" }, automatic = { true }, autoIntervalMs = 3_600_000L, now = { clock }),
        )
        engine.attach(host)
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            engine.pauseAutomaticSync()
            host.put("Notiz.md", "# Notiz\n".encodeToByteArray(), 2_000)
            // A quick switch to another app and back: no extra cycle.
            val mark = server.callCount()
            engine.resumeAutomaticSync()
            delay(300)
            assertEquals(mark, server.callCount(), "a resume right after a cycle does not sync again")
            engine.pauseAutomaticSync()
            clock += RESUME_SYNC_AFTER_MS + 1
            engine.resumeAutomaticSync()
            engine.waitFor("the resume cycle") { server.callCount { it.method == "PUT" } > 0 }
        } finally {
            engine.close()
        }
    }

    /** Leaving the app right after an edit: the waiting change goes up now, not when the app is opened again. */
    @Test
    fun leavingTheAppRightAfterAnEditStillUploadsIt() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val engine = SyncEngine(
            SyncApi(server),
            SyncEngineOptions(platform = "android-phone", deviceName = { "Kanti+" }, automatic = { true }, autoIntervalMs = 3_600_000L),
        )
        engine.attach(host)
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            host.put("Notiz.md", "# Notiz\n".encodeToByteArray(), 2_000)
            engine.notifyLocalChange()
            engine.pauseAutomaticSync()
            withTimeout(LOCAL_DEBOUNCE_MS - 500) { while (server.callCount { it.method == "PUT" } == 0) delay(5) }
        } finally {
            engine.close()
        }
    }

    private fun phoneEngine(server: MemorySyncServer, host: SyncHost): SyncEngine {
        val engine = SyncEngine(
            SyncApi(server),
            SyncEngineOptions(
                platform = "android-phone", deviceName = { "Kanti+" }, automatic = { true }, autoIntervalMs = 3_600_000L,
                retryBackoffMs = listOf(20L, 20L, 20L),
            ),
        )
        engine.attach(host)
        return engine
    }

    /** Kanti+ upload: a file the user just added goes up without the debounce, and only then does the engine call it uploaded. */
    @Test
    fun anAddedFileGoesUpAtOnceAndCountsAsUploadedOnlyOnceTheServerHasIt() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val engine = phoneEngine(server, host)
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            host.put("Skript.docx", ByteArray(3_000) { it.toByte() }, 2_000)
            assertTrue(engine.fileSyncStatus("Skript.docx") is FileSyncStatus.Waiting)
            engine.notifyFilesAdded(listOf("Skript.docx"))
            assertTrue(engine.hasUnsyncedLocalChanges())
            withTimeout(LOCAL_DEBOUNCE_MS - 500) { while (server.callCount { it.method == "PUT" } == 0) delay(5) }
            withTimeout(10_000) { while (!(engine.state.value.status == SyncStatus.IDLE && engine.fileSyncStatus("Skript.docx") is FileSyncStatus.Done)) delay(5) }
            assertFalse(engine.hasUnsyncedLocalChanges(), "the cycle carried the change through")
        } finally {
            engine.close()
        }
    }

    /** Offline: the change stays unsynced and no cycle counts as completed; online again it goes through. */
    @Test
    fun anUnsyncedChangeStaysKnownWhileOfflineAndClearsWhenACycleSucceeds() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val engine = phoneEngine(server, host)
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            assertFalse(engine.hasUnsyncedLocalChanges())
            val cycles = engine.completedCycles()
            server.beforeRequestWith = { throw java.io.IOException("no network") }
            host.put("Notiz.md", "# Notiz\n".encodeToByteArray(), 2_000)
            engine.notifyFilesAdded(listOf("Notiz.md"))
            delay(400)
            assertTrue(engine.hasUnsyncedLocalChanges())
            assertEquals(cycles, engine.completedCycles(), "a failed cycle is not a completed one")
            assertTrue(engine.fileSyncStatus("Notiz.md") is FileSyncStatus.Waiting)
            server.beforeRequestWith = { }
            engine.syncNow()
            assertFalse(engine.hasUnsyncedLocalChanges())
            assertTrue(engine.completedCycles() > cycles)
            assertTrue(engine.fileSyncStatus("Notiz.md") is FileSyncStatus.Done)
        } finally {
            engine.close()
        }
    }

    /**
     * The background job of Kanti+ ends when a cycle ended and trusts [SyncEngine.hasUnsyncedLocalChanges]: a cycle that runs
     * beside an express upload must not end (nor count) before that file is on the server.
     */
    @Test
    fun aCycleEndsOnlyOnceTheExpressUploadBesideItIsThrough() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val engine = phoneEngine(server, host)
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            val release = kotlinx.coroutines.CompletableDeferred<Unit>()
            val sending = kotlinx.coroutines.CompletableDeferred<Unit>()
            server.beforeRequestWith = { request ->
                if (request.method == "PUT") {
                    sending.complete(Unit)
                    release.await()
                }
            }
            val cycles = engine.completedCycles()
            host.put("Blatt.pdf", ByteArray(2_000) { it.toByte() }, 2_000)
            engine.notifyFilesAdded(listOf("Blatt.pdf"))
            withTimeout(5_000) { sending.await() }
            // What the background job does.
            val job = launch(kotlinx.coroutines.Dispatchers.Default) { engine.syncNow("local-change") }
            delay(400)
            assertTrue(job.isActive, "the job's cycle waits for the file")
            assertTrue(engine.hasUnsyncedLocalChanges())
            assertEquals(cycles, engine.completedCycles())
            release.complete(Unit)
            withTimeout(5_000) { job.join() }
            assertFalse(engine.hasUnsyncedLocalChanges())
            assertTrue(engine.completedCycles() > cycles)
            assertTrue(engine.fileSyncStatus("Blatt.pdf") is FileSyncStatus.Done)
            assertEquals(1, server.callCount { it.method == "PUT" }, "sent once")
        } finally {
            engine.close()
        }
    }

    /** The express upload fails: the cycle beside it sends the file itself, and nothing starts cycles in a loop. */
    @Test
    fun aFailedExpressUploadIsCarriedByTheCycleWithoutALoop() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val engine = phoneEngine(server, host)
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            val first = java.util.concurrent.atomic.AtomicBoolean(true)
            server.beforeRequestWith = { request ->
                if (request.method == "PUT" && first.getAndSet(false)) {
                    delay(200)
                    throw java.io.IOException("connection reset")
                }
            }
            val cycles = engine.completedCycles()
            host.put("Blatt.pdf", ByteArray(2_000) { it.toByte() }, 2_000)
            engine.notifyFilesAdded(listOf("Blatt.pdf"))
            withTimeout(10_000) { while (engine.hasUnsyncedLocalChanges()) delay(5) }
            assertTrue(engine.fileSyncStatus("Blatt.pdf") is FileSyncStatus.Done, "unsynced is false only once the file is there")
            assertTrue(engine.completedCycles() > cycles)
            // Offline for good: the change stays known, no cycle counts, and the engine does not spin.
            val requests = java.util.concurrent.atomic.AtomicInteger()
            server.beforeRequestWith = {
                requests.incrementAndGet()
                throw java.io.IOException("no network")
            }
            val done = engine.completedCycles()
            host.put("Blatt 2.pdf", ByteArray(2_000) { 7 }, 3_000)
            engine.notifyFilesAdded(listOf("Blatt 2.pdf"))
            delay(1_000)
            val settled = requests.get()
            delay(1_000)
            assertTrue(requests.get() - settled <= 1, "requests while offline: $settled, then ${requests.get()}")
            assertTrue(engine.hasUnsyncedLocalChanges())
            assertEquals(done, engine.completedCycles())
        } finally {
            engine.close()
        }
    }

    /** Several requests at once (two quick batches, the in-process cycle and background jobs) never run two cycles together. */
    @Test
    fun manyRequestsNeverRunTwoCyclesAtTheSameTime() = runBlocking {
        val server = MemorySyncServer()
        val inner = MemoryHost("vault")
        val inScan = java.util.concurrent.atomic.AtomicInteger()
        val most = java.util.concurrent.atomic.AtomicInteger()
        val scans = java.util.concurrent.atomic.AtomicInteger()
        val counting = object : SyncHost by inner {
            override suspend fun scan(): List<SyncScanEntry> {
                most.accumulateAndGet(inScan.incrementAndGet()) { a, b -> maxOf(a, b) }
                scans.incrementAndGet()
                try {
                    delay(40)
                    return inner.scan()
                } finally {
                    inScan.decrementAndGet()
                }
            }
        }
        val engine = phoneEngine(server, counting)
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            val before = scans.get()
            inner.put("A.docx", ByteArray(100) { 1 }, 2_000)
            engine.notifyFilesAdded(listOf("A.docx"))
            val jobs = (1..4).map { launch(kotlinx.coroutines.Dispatchers.Default) { engine.syncNow("local-change") } }
            inner.put("B.docx", ByteArray(100) { 1 }, 2_000)
            engine.notifyFilesAdded(listOf("B.docx"))
            jobs.forEach { it.join() }
            withTimeout(10_000) { while (!(engine.fileSyncStatus("A.docx") is FileSyncStatus.Done && engine.fileSyncStatus("B.docx") is FileSyncStatus.Done)) delay(5) }
            assertEquals(1, most.get(), "one cycle at a time")
            assertTrue(scans.get() > before)
        } finally {
            engine.close()
        }
    }

    /**
     * register/login schedule an immediate background cycle (schedule(0)) even when `automatic` is false.
     * Wait for that cycle to finish so it cannot interleave with the test's own syncNow() and the state it asserts.
     */
    private suspend fun SyncEngine.settleInitialCycle() {
        withTimeout(10_000) { while (state.value.lastSyncAt == null || state.value.status != SyncStatus.IDLE) delay(5) }
    }

    private suspend fun SyncEngine.registerAndSettle(email: String, password: String) {
        register(email, password)
        settleInitialCycle()
    }

    private suspend fun SyncEngine.loginAndSettle(email: String, password: String) {
        login(email, password)
        settleInitialCycle()
    }

    private fun diagEngine(server: MemorySyncServer, lines: MutableList<String>, signedOut: MutableList<String> = mutableListOf()): SyncEngine {
        val engine = SyncEngine(
            SyncApi(server),
            SyncEngineOptions(
                platform = "android", deviceName = { "Phone" }, automatic = { true },
                retryBackoffMs = listOf(20L, 20L, 20L),
                onDiagnostic = { synchronized(lines) { lines += it } },
                onSignedOut = { signedOut += it },
            ),
        )
        engine.attach(MemoryHost("vault"))
        return engine
    }

    private suspend fun SyncEngine.waitFor(what: String, check: () -> Boolean) {
        withTimeout(10_000) { while (!check()) delay(5) }
    }

    @Test
    fun aTransient503OnAnAutomaticCycleRetriesWithoutShowingAnError() = runBlocking {
        val server = MemorySyncServer()
        val lines = mutableListOf<String>()
        val engine = diagEngine(server, lines)
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            server.failWith(503, 1)
            engine.syncNow("timer")
            assertTrue(engine.state.value.status != SyncStatus.ERROR)
            assertEquals(null, engine.state.value.error)
            val before = engine.state.value.lastSyncAt
            val mark = server.callCount()
            engine.waitFor("retry") { server.callCount() > mark && engine.state.value.status == SyncStatus.IDLE }
            assertTrue(synchronized(lines) { lines.any { it.contains("failures=1") && it.contains("shown=0") } })
            assertTrue(engine.state.value.status != SyncStatus.ERROR)
            assertEquals(null, engine.state.value.error)
            assertTrue(engine.state.value.log.none { it.level == "error" })
            assertTrue(before != null)
        } finally {
            engine.close()
        }
    }

    @Test
    fun threeTransientFailuresInARowShowAnError() = runBlocking {
        val server = MemorySyncServer()
        val lines = mutableListOf<String>()
        val engine = diagEngine(server, lines)
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            server.failWith(522)
            engine.syncNow("timer")
            assertTrue(engine.state.value.status != SyncStatus.ERROR)
            engine.waitFor("error") { engine.state.value.status == SyncStatus.ERROR }
            assertTrue(synchronized(lines) { lines.any { it.contains("failures=3") && it.contains("status=522") && it.contains("shown=1") } })
            // A success resets the streak: the next failure is hidden again.
            server.failWith(0, 0)
            engine.syncNow("manual")
            assertEquals(SyncStatus.IDLE, engine.state.value.status)
            server.failWith(503, 1)
            engine.syncNow("timer")
            assertTrue(engine.state.value.status != SyncStatus.ERROR)
        } finally {
            engine.close()
        }
    }

    @Test
    fun aManualSyncReportsATransientFailureAtOnce() = runBlocking {
        val server = MemorySyncServer()
        val lines = mutableListOf<String>()
        val engine = diagEngine(server, lines)
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            server.failWith(503)
            engine.syncNow("phone")
            assertEquals(SyncStatus.ERROR, engine.state.value.status)
        } finally {
            engine.close()
        }
    }

    @Test
    fun aNonTransientFailureStillShowsAnErrorAtOnce() = runBlocking {
        val server = MemorySyncServer()
        val engine = diagEngine(server, mutableListOf())
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            server.failWith(400)
            engine.syncNow("timer")
            assertEquals(SyncStatus.ERROR, engine.state.value.status)
        } finally {
            engine.close()
        }
    }

    @Test
    fun a401StillSignsOutWithoutRetrying() = runBlocking {
        val server = MemorySyncServer()
        val signedOut = mutableListOf<String>()
        val engine = diagEngine(server, mutableListOf(), signedOut)
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            server.failWith(401)
            engine.syncNow("timer")
            assertEquals(SyncStatus.SIGNED_OUT, engine.state.value.status)
            assertEquals(1, signedOut.size)
        } finally {
            engine.close()
        }
    }

    /** A server must not be able to lower an account's key derivation: below the floor, or below what this device saw. */
    @Test
    fun refusesAServerThatLowersTheKeyDerivation() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val engine = engine(SyncApi(server), host, "Tablet")
        val slot = "fanotes-sync-kdf-floor-v1"
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            // Nothing is remembered by a registration; the first sign-in leaves the count it worked with.
            assertNull(host.mergeBases[slot])
            engine.logout()
            engine.loginAndSettle("Ada@Example.com", "correct horse")
            assertEquals(600_000, KdfMemory.parse(host.mergeBases[slot]).accounts["ada@example.com"])
            engine.logout()

            // A cheaper KDF from the server is refused with the German message, no session, a log line, memory intact.
            server.preloginIterations = 100_000
            val error = assertFailsWith<IllegalArgumentException> { engine.login("ada@example.com", "correct horse") }
            assertEquals(KDF_DOWNGRADE_MESSAGE, error.message)
            assertEquals(SyncStatus.SIGNED_OUT, engine.state.value.status)
            assertTrue(engine.state.value.log.any { it.level == "warn" && it.text.contains("weaker key parameters") })
            assertEquals(600_000, KdfMemory.parse(host.mergeBases[slot]).accounts["ada@example.com"])
            server.preloginIterations = 599_999
            assertFailsWith<IllegalArgumentException> { engine.login("ada@example.com", "correct horse") }

            // The honest count works again.
            server.preloginIterations = null
            engine.loginAndSettle("ada@example.com", "correct horse")
            engine.logout()

            // A device that saw a higher count refuses even the default one; other accounts are not affected.
            val memory = KdfMemory.parse(host.mergeBases[slot])
            memory.remember(listOf("ada@example.com"), 900_000)
            host.mergeBases[slot] = memory.encode()
            assertFailsWith<IllegalArgumentException> { engine.login("ada@example.com", "correct horse") }
            assertEquals(900_000, KdfMemory.parse(host.mergeBases[slot]).accounts["ada@example.com"])
            assertEquals(null, KdfMemory.parse(host.mergeBases[slot]).accounts["grace@example.com"])
        } finally {
            engine.close()
        }
    }

    private fun registerLegacy300k(server: MemorySyncServer, email: String): SyncKdf {
        val kdf = SyncKdf(KDF_ALGORITHM, 300_000, "BwcHBwcHBwcHBwcHBwcHBw==")
        val derived = deriveFromPassword("correct horse", kdf)
        val wrap = wrapVaultSecret(ByteArray(32) { 5 }, derived.wrappingKey)
        runBlocking { SyncApi(server).register(email, derived.authKey, kdf, wrap, "Alt", "linux") }
        return kdf
    }

    @Test
    fun theUpgradeDecisionOnlyTriggersBelowTheDefault() {
        assertTrue(shouldUpgradeKdf(300_000))
        assertTrue(shouldUpgradeKdf(599_999))
        assertFalse(shouldUpgradeKdf(600_000))
        assertFalse(shouldUpgradeKdf(900_000))
        assertFalse(shouldUpgradeKdf(299_999))
    }

    /** Names that are members of every plain JS object are ordinary account names (the desktop had a prototype bug). */
    @Test
    fun prototypeLikeAccountNamesAreRememberedLikeAnyOther() {
        for (name in listOf("constructor", "__proto__", "valueof", "tostring")) {
            val memory = KdfMemory()
            assertTrue(memory.remember(listOf(name), 600_000))
            val reloaded = KdfMemory.parse(memory.encode())
            assertEquals(600_000, reloaded.accounts[name], name)
            assertTrue(isKdfDowngrade(SyncKdf(KDF_ALGORITHM, 300_000, "BwcHBwcHBwcHBwcHBwcHBw=="), reloaded.accounts[name] ?: 0))
        }
    }

    /** Signing in to the 300_000 account upgrades it with the same password; it signs in again at 600_000. */
    @Test
    fun aSignInAt300kUpgradesTheAccountAndSignsInAgainAt600k() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val engine = engine(SyncApi(server), host, "Tablet")
        val slot = "fanotes-sync-kdf-floor-v1"
        try {
            registerLegacy300k(server, "old@example.com")
            engine.loginAndSettle("old@example.com", "correct horse")
            assertEquals(SyncStatus.IDLE, engine.state.value.status)
            assertEquals(1, server.passwordRequests)
            assertEquals(600_000, SyncApi(server).prelogin("old@example.com").iterations)
            assertEquals(600_000, KdfMemory.parse(host.mergeBases[slot]).accounts["old@example.com"])
            engine.logout()
            engine.loginAndSettle("old@example.com", "correct horse")
            assertEquals(SyncStatus.IDLE, engine.state.value.status)
            assertEquals(1, server.passwordRequests, "no second upgrade at 600_000")
            // A failed sign-in never upgrades.
            engine.logout()
            assertFailsWith<Exception> { engine.login("old@example.com", "wrong password") }
            assertEquals(1, server.passwordRequests)
        } finally {
            engine.close()
        }
    }

    /** A failing upgrade leaves the server and the remembered count as they were; the next sign-in retries. */
    @Test
    fun aFailedUpgradeChangesNothingAndIsRetriedAtTheNextSignIn() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val engine = engine(SyncApi(server), host, "Tablet")
        val slot = "fanotes-sync-kdf-floor-v1"
        try {
            registerLegacy300k(server, "old@example.com")
            server.failPassword = true
            engine.loginAndSettle("old@example.com", "correct horse")
            assertEquals(SyncStatus.IDLE, engine.state.value.status)
            assertEquals(300_000, SyncApi(server).prelogin("old@example.com").iterations)
            assertEquals(300_000, KdfMemory.parse(host.mergeBases[slot]).accounts["old@example.com"])
            assertTrue(engine.state.value.log.any { it.level == "warn" && it.text.contains("Could not upgrade") && !it.text.contains("correct horse") })
            engine.logout()
            server.failPassword = false
            engine.loginAndSettle("old@example.com", "correct horse")
            assertEquals(600_000, SyncApi(server).prelogin("old@example.com").iterations)
            assertEquals(600_000, KdfMemory.parse(host.mergeBases[slot]).accounts["old@example.com"])
        } finally {
            engine.close()
        }
    }

    /** The one real account made with 300_000 iterations keeps signing in; 299_999 never does. */
    @Test
    fun anAccountAtThe300kFloorSignsInAndIsRememberedAtThatCount() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val engine = engine(SyncApi(server), host, "Tablet")
        val slot = "fanotes-sync-kdf-floor-v1"
        try {
            registerLegacy300k(server, "old@example.com")
            // The upgrade fails here, so the account stays at 300_000 and so does the memory.
            server.failPassword = true
            engine.loginAndSettle("old@example.com", "correct horse")
            assertEquals(SyncStatus.IDLE, engine.state.value.status)
            assertEquals(300_000, KdfMemory.parse(host.mergeBases[slot]).accounts["old@example.com"])
            engine.logout()

            // 299_999 is below the floor, whatever the device remembers.
            server.preloginIterations = 299_999
            assertFailsWith<IllegalArgumentException> { engine.login("old@example.com", "correct horse") }
            // Once 600_000 is remembered, the account's real 300_000 is refused too.
            server.preloginIterations = null
            val memory = KdfMemory.parse(host.mergeBases[slot])
            memory.remember(listOf("old@example.com"), 600_000)
            host.mergeBases[slot] = memory.encode()
            val error = assertFailsWith<IllegalArgumentException> { engine.login("old@example.com", "correct horse") }
            assertEquals(KDF_DOWNGRADE_MESSAGE, error.message)
        } finally {
            engine.close()
        }
    }

    /** B-16: a session that expired offline must not turn the offline edits into conflict copies or undo deletes. */
    @Test
    fun signingInAgainAfterA401KeepsOfflineEditsAndDeletes() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val engine = engine(SyncApi(server), host, "Tablet")
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            host.put("Notes/Edited.md", "before\n".encodeToByteArray(), 1_000)
            host.put("Notes/Gone.md", "delete me\n".encodeToByteArray(), 1_000)
            engine.syncNow()
            // Offline for a while: one note edited, one deleted; the session expires meanwhile.
            host.put("Notes/Edited.md", "edited offline\n".encodeToByteArray(), 2_000)
            synchronized(host.files) { host.files.remove("Notes/Gone.md") }
            server.failWith(401, times = 1)
            engine.syncNow("timer")
            assertEquals(SyncStatus.SIGNED_OUT, engine.state.value.status)
            // The app reports the delete (the trash) while the device is signed out.
            engine.markDeleted("Notes/Gone.md")
            engine.loginAndSettle("ada@example.com", "correct horse")
            engine.syncNow()
            val names = synchronized(host.files) { host.files.keys.toSet() }
            assertEquals(setOf("Notes/Edited.md"), names.filter { it.startsWith("Notes/") }.toSet())
            assertEquals("edited offline\n", host.read("Notes/Edited.md").decodeToString())
            // Another device sees the edit and the delete.
            val otherHost = MemoryHost("other")
            val other = engine(SyncApi(server), otherHost, "Laptop")
            try {
                other.loginAndSettle("ada@example.com", "correct horse")
                other.syncNow()
                val otherNames = synchronized(otherHost.files) { otherHost.files.keys.filter { it.startsWith("Notes/") }.toSet() }
                assertEquals(setOf("Notes/Edited.md"), otherNames)
                assertEquals("edited offline\n", otherHost.read("Notes/Edited.md").decodeToString())
            } finally {
                other.close()
            }
        } finally {
            engine.close()
        }
    }

    /** B-19: a full disk is reported at once, not retried quickly as if the network were gone. */
    @Test
    fun aFullDiskIsNotTreatedAsOffline() = runBlocking {
        val server = MemorySyncServer()
        val writer = MemoryHost("writer")
        val source = engine(SyncApi(server), writer, "Laptop")
        val host = MemoryHost("vault")
        val engine = SyncEngine(
            SyncApi(server),
            SyncEngineOptions(platform = "android", deviceName = { "Tablet" }, automatic = { true }, retryBackoffMs = listOf(20L, 20L, 20L)),
        )
        engine.attach(host)
        try {
            source.registerAndSettle("ada@example.com", "correct horse")
            writer.put("Notes/Remote.md", "from the laptop\n".encodeToByteArray(), 1_000)
            source.syncNow()
            engine.loginAndSettle("ada@example.com", "correct horse")
            writer.put("Notes/Remote2.md", "more\n".encodeToByteArray(), 2_000)
            source.syncNow()
            host.failWritesWithIo = true
            engine.syncNow("timer")
            assertEquals(SyncStatus.ERROR, engine.state.value.status)
            assertTrue(engine.state.value.error.orEmpty().contains("voll"), engine.state.value.error)
        } finally {
            source.close()
            engine.close()
        }
    }

    @Test
    fun theFailureDiagnosticNamesTheReasonClassButNoPaths() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val lines = mutableListOf<String>()
        val engine = SyncEngine(
            SyncApi(server),
            SyncEngineOptions(platform = "android", deviceName = { "Phone" }, retryBackoffMs = listOf(20L), onDiagnostic = { synchronized(lines) { lines += it } }),
        )
        engine.attach(host)
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            host.put("Secret/Diary.md", "dear diary\n".encodeToByteArray(), 1_000)
            server.failWith(503)
            engine.syncNow("phone")
            val line = synchronized(lines) { lines.first { it.startsWith("sync cycle failed") } }
            assertTrue(line.contains("trigger=phone") && line.contains("class=syncapierror") && line.contains("status=503") && line.contains("phase="))
            assertTrue(!line.contains("Secret", ignoreCase = true) && !line.contains("Diary", ignoreCase = true) && !line.contains("/"))
        } finally {
            engine.close()
        }
    }

    @Test
    fun aRemoteDeleteOrEditNeverTouchesAFileInAFolderKeptOnThisDevice() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        var excluded = emptyList<String>()
        val engineA = engine(SyncApi(server), hostA, "Laptop")
        val engineB = SyncEngine(SyncApi(server), SyncEngineOptions(platform = "android", deviceName = { "Tablet" }, automatic = { true }, excludedPrefixes = { excluded }))
        engineB.attach(hostB)
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Privat/Geheim.md", "nur hier\n".encodeToByteArray(), 1_000)
            hostA.put("Privat/Tagebuch.md", "Eintrag\n".encodeToByteArray(), 1_000)
            hostA.put("Offen/Liste.md", "Liste\n".encodeToByteArray(), 1_000)
            hostA.put("Privat/Alt.md", "alter Name\n".encodeToByteArray(), 1_000)
            hostA.put("Privat/Hier weg.md", "hier weg\n".encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            assertEquals("nur hier\n", hostB.read("Privat/Geheim.md").decodeToString())

            // The tablet keeps "Privat" on this device only. The laptop then deletes one note and edits the other.
            excluded = listOf("Privat")
            engineB.syncNow()
            // Deleted on the tablet while the folder is local: that stays a local delete.
            synchronized(hostB.files) { hostB.files.remove("Privat/Hier weg.md") }
            engineB.markDeleted("Privat/Hier weg.md")
            // Renamed on the laptop: a new name and a delete of the old one.
            synchronized(hostA.files) { hostA.files.remove("Privat/Alt.md") }
            engineA.markDeleted("Privat/Alt.md")
            hostA.put("Privat/Neu.md", "alter Name\n".encodeToByteArray(), 2_000)
            synchronized(hostA.files) { hostA.files.remove("Privat/Geheim.md") }
            engineA.markDeleted("Privat/Geheim.md")
            hostA.put("Privat/Tagebuch.md", "vom Laptop\n".encodeToByteArray(), 2_000)
            engineA.syncNow()
            engineB.syncNow()
            assertEquals("nur hier\n", hostB.read("Privat/Geheim.md").decodeToString(), "a remote delete leaves a file in an excluded folder alone")
            assertEquals("Eintrag\n", hostB.read("Privat/Tagebuch.md").decodeToString(), "a remote edit leaves it alone too")
            assertEquals("alter Name\n", hostB.read("Privat/Alt.md").decodeToString(), "so does a rename")
            assertTrue(synchronized(hostB.files) { "Privat/Neu.md" !in hostB.files }, "nothing is written into the excluded folder")
            assertEquals("Liste\n", hostB.read("Offen/Liste.md").decodeToString())

            // Included again: nothing that stayed here is lost, and the deleted note comes back everywhere.
            excluded = emptyList()
            engineB.syncNow()
            engineB.syncNow()
            assertEquals("nur hier\n", hostB.read("Privat/Geheim.md").decodeToString())
            val diary = synchronized(hostB.files) { hostB.files.filterKeys { it.startsWith("Privat/Tagebuch") }.values.map { it.first.decodeToString() }.toSet() }
            assertTrue("Eintrag\n" in diary && "vom Laptop\n" in diary, "both versions of the edited note are kept: $diary")
            engineA.syncNow()
            assertEquals("alter Name\n", hostB.read("Privat/Neu.md").decodeToString(), "the folder that syncs again gets what it missed")
            assertEquals("hier weg\n", hostB.read("Privat/Hier weg.md").decodeToString(), "a note deleted here while the folder was local comes back")
            engineA.syncNow()
            assertEquals("nur hier\n", hostA.read("Privat/Geheim.md").decodeToString(), "the copy kept on the tablet is uploaded again")
            assertEquals("hier weg\n", hostA.read("Privat/Hier weg.md").decodeToString(), "the local delete never reached the laptop")
            val settled = server.callCount()
            engineB.syncNow()
            engineA.syncNow()
            assertEquals(0, server.callsSince(settled).count { it.fileId != null }, "settled: no further file request")
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun aRequestTheServerNeverAnswersEndsTheCycleAsOffline() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val engine = SyncEngine(SyncApi(server, requestTimeoutMs = 200), SyncEngineOptions(platform = "android", deviceName = { "Tablet" }, automatic = { false }))
        engine.attach(host)
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            host.put("Notes/A.md", "eins\n".encodeToByteArray(), 1_000)
            server.beforeRequestWith = { request -> if (request.method == "PUT") kotlinx.coroutines.awaitCancellation() }
            withTimeout(10_000) { engine.syncNow() }
            assertEquals(SyncStatus.OFFLINE, engine.state.value.status)
            assertEquals("eins\n", host.read("Notes/A.md").decodeToString(), "the local note is untouched")
            server.beforeRequestWith = null
            engine.syncNow()
            assertEquals(SyncStatus.IDLE, engine.state.value.status)
            assertEquals(1, server.callCount { it.method == "PUT" && it.status == 200 }, "the next cycle sends it")
        } finally {
            server.beforeRequestWith = null
            engine.close()
        }
    }

    @Test
    fun logoutAndAVaultSwitchStopWaitingForAHungTransfer() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("a")
        val engineA = engine(SyncApi(server), hostA, "Laptop")
        val hostB = MemoryHost("b")
        val engineB = SyncEngine(SyncApi(server), SyncEngineOptions(platform = "android", deviceName = { "Tablet" }, automatic = { true }, stopAbortMs = 200))
        engineB.attach(hostB)
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            for (index in 1..5) hostA.put("Notes/N$index.md", "Note $index\n".encodeToByteArray(), 1_000L + index)
            engineA.syncNow()
            // A download whose server stops answering, without a deadline in reach (60 s).
            val hung = kotlinx.coroutines.channels.Channel<Unit>(kotlinx.coroutines.channels.Channel.UNLIMITED)
            server.beforeRequestWith = { request ->
                if (request.method == "GET" && request.url.contains("/files/")) {
                    hung.trySend(Unit)
                    kotlinx.coroutines.awaitCancellation()
                }
            }
            engineB.login("ada@example.com", "correct horse")
            withTimeout(10_000) { hung.receive() }
            withTimeout(5_000) { engineB.switchVault() }
            assertTrue(!engineB.state.value.stopping)
            assertTrue(engineB.state.value.status != SyncStatus.ERROR && engineB.state.value.status != SyncStatus.OFFLINE, "a stop, not a failure: ${engineB.state.value}")
            // The cycle the switch scheduled hangs on the same download again; the logout gives up on it too.
            withTimeout(10_000) { hung.receive() }
            withTimeout(5_000) { engineB.logout() }
            assertEquals(SyncStatus.SIGNED_OUT, engineB.state.value.status)
            assertTrue(hostB.files.isEmpty(), "an aborted download writes nothing")
            server.beforeRequestWith = null
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            for (index in 1..5) assertEquals("Note $index\n", hostB.read("Notes/N$index.md").decodeToString())
        } finally {
            server.beforeRequestWith = null
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun aNoteWhoseWriteWasCutOffIsNeitherUploadedNorWrittenOverUntilTheWriteIsCompleted() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = engine(SyncApi(server), hostA, "Laptop")
        val engineB = engine(SyncApi(server), hostB, "Tablet")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            val full = "# Notiz\n\nein ganzer Absatz\n".encodeToByteArray()
            hostA.put("Notiz.md", full, 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            // The tablet's save of a longer version was cut off after a few bytes: small, so the size guard alone
            // would not catch it.
            val intended = "# Notiz\n\nein ganzer Absatz\nund noch einer\n".encodeToByteArray()
            hostB.put("Notiz.md", intended.copyOf(5), 2_000)
            hostB.unfinished += "Notiz.md"
            hostA.put("Notiz.md", "# Notiz\n\nvom Laptop\n".encodeToByteArray(), 3_000)
            engineA.syncNow()
            val mark = server.callCount()
            engineB.syncNow()
            assertEquals(0, server.callsSince(mark).count { it.method == "PUT" || it.method == "DELETE" }, "the short file is not sent")
            assertEquals(5, hostB.read("Notiz.md").size, "and not written over while the write is unfinished")
            engineA.syncNow()
            assertEquals("# Notiz\n\nvom Laptop\n", hostA.read("Notiz.md").decodeToString())
            // The journal completes the write; then the sync goes on and keeps both versions.
            hostB.put("Notiz.md", intended, 4_000)
            hostB.unfinished.clear()
            engineB.syncNow()
            engineB.syncNow()
            val versions = synchronized(hostB.files) { hostB.files.filterKeys { it.startsWith("Notiz") }.values.map { it.first.decodeToString() }.toSet() }
            assertEquals(setOf(intended.decodeToString(), "# Notiz\n\nvom Laptop\n"), versions)
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    /**
     * FANOTE-REVIEW-1 blockers 1 and 8: legacy files a conversion removed are neither downloaded again nor deleted on
     * the server, and archives stay here, until the account uses `.fanote`; then the archive goes up first and the
     * legacy copy is deleted, so the other device ends up with the archive alone.
     */
    @Test
    fun convertedLegacyFilesWaitForTheAccountAndAreDeletedOnlyAfterTheirArchive() = runBlocking {
        val server = MemorySyncServer()
        server.fanoteFormat = "none"
        val hostA = MemoryHost("a")
        val hostB = MemoryHost("b")
        val a = engine(SyncApi(server), hostA, "Tablet")
        val b = engine(SyncApi(server), hostB, "Kanti+")
        try {
            a.registerAndSettle("ada@example.com", "correct horse")
            b.loginAndSettle("ada@example.com", "correct horse")
            hostA.put("Bio/Zelle.md", "# Zelle\n".encodeToByteArray(), 1_000)
            a.syncNow()
            b.syncNow()
            assertContentEquals("# Zelle\n".encodeToByteArray(), hostB.read("Bio/Zelle.md"))
            // The conversion on the tablet (as FanoteMigration does it: the sync is told before the file goes).
            val archive = ch.fasrv.fanotes.vault.newMarkdownFanote("Zelle", "# Zelle\n".toByteArray(), ch.fasrv.fanotes.fanote.FanoteGenerator("FaNotes", "2026.12.3", "android"), "2026-12-01T00:00:00.000Z")
            hostA.put("Bio/Zelle.fanote", archive, 2_000)
            a.markConverted("Bio/Zelle.md", "Bio/Zelle.fanote")
            hostA.remove("Bio/Zelle.md")
            a.syncNow()
            assertFalse(hostA.files.containsKey("Bio/Zelle.md"), "not downloaded again")
            assertEquals(0, server.callCount { it.method == "DELETE" }, "the account does not use .fanote yet")
            b.syncNow()
            assertTrue(hostB.files.containsKey("Bio/Zelle.md"))
            assertFalse(hostB.files.containsKey("Bio/Zelle.fanote"), "no archive goes to an account in none")
            // The account converts.
            server.fanoteFormat = "converting"
            a.recheckFanoteState()
            a.syncNow()
            assertEquals(1, server.callCount { it.method == "DELETE" })
            b.syncNow()
            assertContentEquals(archive, hostB.read("Bio/Zelle.fanote"))
            assertFalse(hostB.files.containsKey("Bio/Zelle.md"))
            a.syncNow()
            assertFalse(hostA.files.containsKey("Bio/Zelle.md"))
        } finally {
            a.close()
            b.close()
        }
    }

    /**
     * The first session of a chosen folder kept its sync state under another name (VaultIds.kt). Converted notes (`X.md`
     * gone, `X.fanote` there, the mark in the state) must not come back beside their archive when that state is adopted.
     */
    @Test
    fun anAdoptedStateKeepsTheConversionMarksSoNoLegacyNoteComesBack() = runBlocking {
        val server = MemorySyncServer()
        server.fanoteFormat = "none"
        val hostA = MemoryHost("a")
        val a = engine(SyncApi(server), hostA, "Tablet")
        try {
            a.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Bio/Zelle.md", "# Zelle\n".encodeToByteArray(), 1_000)
            a.syncNow()
            val archive = ch.fasrv.fanotes.vault.newMarkdownFanote("Zelle", "# Zelle\n".toByteArray(), ch.fasrv.fanotes.fanote.FanoteGenerator("FaNotes", "2026.12.3", "android"), "2026-12-01T00:00:00.000Z")
            hostA.put("Bio/Zelle.fanote", archive, 2_000)
            a.markConverted("Bio/Zelle.md", "Bio/Zelle.fanote")
            hostA.remove("Bio/Zelle.md")
            a.syncNow()
            assertFalse(hostA.files.containsKey("Bio/Zelle.md"))
            val firstSessionState = hostA.state!!
            assertTrue(firstSessionState.contains("conversionDeletes"), "the first session recorded the mark")
            val dir = java.nio.file.Files.createTempDirectory("adopt").toFile()
            val old = java.io.File(dir, "old.json").also { it.writeText(firstSessionState) }

            suspend fun restartWith(state: String): MemoryHost {
                val host = MemoryHost("a")
                synchronized(hostA.files) { hostA.files.forEach { (path, value) -> host.put(path, value.first, value.second) } }
                host.writeSecrets(hostA.readSecrets())
                host.state = state
                val restarted = engine(SyncApi(server), host, "Tablet")
                try { assertTrue(restarted.startIfNeeded()); restarted.syncNow() } finally { restarted.close() }
                return host
            }

            // Control: the same state without the marks brings the legacy note back beside its archive (the gap).
            val without = (ch.fasrv.fanotes.json.parseJson(firstSessionState) as ch.fasrv.fanotes.json.JsonValue.Obj).also { it.put("conversionDeletes", null) }
            val gap = restartWith(without.stringify())
            assertTrue(gap.files.containsKey("Bio/Zelle.md"), "without the marks the note comes back")

            // The adopted state keeps the mark because the archive is in the vault.
            val current = java.io.File(dir, "current.json")
            assertTrue(ch.fasrv.fanotes.vault.adoptLegacySyncState(old, current) { path -> hostA.files.containsKey(path) })
            val host = restartWith(current.readText())
            assertFalse(host.files.containsKey("Bio/Zelle.md"), "no legacy note beside its archive")
            assertTrue(host.files.containsKey("Bio/Zelle.fanote"))
        } finally {
            a.close()
        }
    }

    /**
     * Re-review H1: the account was converting, another device reverted it to none. The cached account info (still
     * "converting") must not let this device upload the next archive and DELETE the legacy note it replaced.
     */
    @Test
    fun anAccountRevertedElsewhereStopsArchivesAndLegacyDeletes() = runBlocking {
        val server = MemorySyncServer()
        server.fanoteFormat = "converting"
        val host = MemoryHost("a")
        val other = MemoryHost("b")
        var clock = 1_000_000L
        val a = SyncEngine(SyncApi(server), SyncEngineOptions(platform = "android", deviceName = { "Tablet" }, automatic = { true }, now = { clock }))
        a.attach(host)
        val b = engine(SyncApi(server), other, "Kanti+")
        val generator = ch.fasrv.fanotes.fanote.FanoteGenerator("FaNotes", "2026.12.3", "android")
        suspend fun convert(name: String) {
            val archive = ch.fasrv.fanotes.vault.newMarkdownFanote(name, "# $name\n".toByteArray(), generator, "2026-12-01T00:00:00.000Z")
            host.put("Bio/$name.fanote", archive, clock)
            a.markConverted("Bio/$name.md", "Bio/$name.fanote")
            host.remove("Bio/$name.md")
        }
        /** What the server holds, as another device sees it. */
        suspend fun serverHas(path: String): Boolean {
            b.syncNow()
            return other.files.containsKey(path)
        }
        try {
            a.registerAndSettle("ada@example.com", "correct horse")
            b.loginAndSettle("ada@example.com", "correct horse")
            for (name in listOf("Zelle", "Atom", "Licht")) host.put("Bio/$name.md", "# $name\n".encodeToByteArray(), 1_000)
            a.syncNow()
            convert("Zelle")
            a.syncNow()
            assertTrue(serverHas("Bio/Zelle.fanote"), "the converting account takes the archive")
            assertFalse(serverHas("Bio/Zelle.md"))
            // Another device reverts the account; this one still holds "converting" from its last account answer.
            server.fanoteFormat = "none"
            clock += ARCHIVE_ALLOWED_REUSE_MS + 1
            convert("Atom")
            a.syncNow()
            assertFalse(serverHas("Bio/Atom.fanote"), "no archive goes up to a reverted account")
            assertEquals(1, a.state.value.heldNotes, "the held note shows in the status")
            assertTrue(syncStatusLabel(a.state.value).contains("1 Notiz wartet"), syncStatusLabel(a.state.value))
            assertTrue(serverHas("Bio/Atom.md"), "the legacy note is not deleted on the server")
            // Converting again: a recheck drops the "no" at once.
            server.fanoteFormat = "converting"
            a.recheckFanoteState()
            a.syncNow()
            assertTrue(serverHas("Bio/Atom.fanote"))
            assertFalse(serverHas("Bio/Atom.md"))
            // Reverted again and rechecked right away: the fresh "yes" is dropped too.
            server.fanoteFormat = "none"
            a.recheckFanoteState()
            convert("Licht")
            a.syncNow()
            assertFalse(serverHas("Bio/Licht.fanote"))
            assertTrue(serverHas("Bio/Licht.md"))
            assertTrue(host.files.containsKey("Bio/Licht.fanote"), "the archive stays local")
            assertFalse(host.files.containsKey("Bio/Licht.md"), "the legacy note is not downloaded again")
        } finally {
            a.close()
            b.close()
        }
    }

    /**
     * Desktop re-review 1: the legacy delete waits until the archive is on the server in its current version. An older
     * upload of the archive is not enough when the new one failed (507 here; a 413 or a refusal alike).
     */
    @Test
    fun aLegacyDeleteWaitsForTheArchivesCurrentVersion() = runBlocking {
        val server = MemorySyncServer()
        server.fanoteFormat = "converted"
        val hostA = MemoryHost("a")
        val hostB = MemoryHost("b")
        val a = engine(SyncApi(server), hostA, "Tablet")
        val b = engine(SyncApi(server), hostB, "Kanti+")
        val generator = ch.fasrv.fanotes.fanote.FanoteGenerator("FaNotes", "2026.12.3", "android")
        try {
            a.registerAndSettle("ada@example.com", "correct horse")
            b.loginAndSettle("ada@example.com", "correct horse")
            hostA.put("Bio/Zelle.md", "# Zelle\n\nalt\n".encodeToByteArray(), 1_000)
            hostA.put("Bio/Zelle.fanote", ch.fasrv.fanotes.vault.newMarkdownFanote("Zelle", "# Zelle\n".toByteArray(), generator, "2026-12-01T00:00:00.000Z"), 1_000)
            a.syncNow()
            b.syncNow()
            assertTrue(hostB.files.containsKey("Bio/Zelle.fanote"), "an older version of the archive is on the server")
            // The conversion rewrites the archive with the legacy note's text; its upload is refused (account full).
            val current = ch.fasrv.fanotes.vault.newMarkdownFanote("Zelle", "# Zelle\n\nalt\n".toByteArray(), generator, "2026-12-01T00:00:00.000Z")
            hostA.put("Bio/Zelle.fanote", current, 3_000)
            a.markConverted("Bio/Zelle.md", "Bio/Zelle.fanote")
            hostA.remove("Bio/Zelle.md")
            server.answerWith = { request ->
                if (request.method == "PUT") SyncHttpResponse(507, mapOf("content-type" to "application/json"), """{"error":"quota"}""".toByteArray()) else null
            }
            a.syncNow()
            assertEquals(0, server.callCount { it.method == "DELETE" }, "the old archive upload does not let the legacy delete go")
            assertEquals(1, a.state.value.heldNotes)
            b.syncNow()
            assertTrue(hostB.files.containsKey("Bio/Zelle.md"), "the legacy note with its text stays on the server")
            // The account has room again: the archive goes up, then the legacy delete.
            server.answerWith = { null }
            a.syncNow()
            assertEquals(1, server.callCount { it.method == "DELETE" })
            assertEquals(0, a.state.value.heldNotes)
            b.syncNow()
            assertContentEquals(current, hostB.read("Bio/Zelle.fanote"))
            assertFalse(hostB.files.containsKey("Bio/Zelle.md"))
        } finally {
            a.close()
            b.close()
        }
    }

    /** Desktop re-review 2: new notes become archives only for a converted account or a vault that never synced. */
    @Test
    fun newNotesAreArchivesOnlyForAConvertedAccountOrALocalVault() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("a")
        val engine = engine(SyncApi(server), host, "Tablet")
        try {
            assertTrue(archivesForNewNotes(engine), "a local vault")
            server.fanoteFormat = "converting"
            engine.registerAndSettle("ada@example.com", "correct horse")
            assertFalse(archivesForNewNotes(engine), "converting: new notes stay legacy until the account is converted")
            server.fanoteFormat = "converted"
            engine.recheckFanoteState()
            host.put("Bio/Neu.fanote", ch.fasrv.fanotes.vault.newMarkdownFanote("Neu", "# Neu\n".toByteArray(), ch.fasrv.fanotes.fanote.FanoteGenerator("FaNotes", "2026.12.3", "android"), "2026-12-01T00:00:00.000Z"), 1_000)
            engine.syncNow()
            assertTrue(archivesForNewNotes(engine))
            engine.logout()
            assertFalse(archivesForNewNotes(engine), "signed out, the vault is still the account's")
        } finally {
            engine.close()
        }
    }

    /** Blocker 8: a vault that synced once (now signed out) is known as such; the conversion then waits. */
    @Test
    fun aVaultThatSyncedOnceIsNeverTakenForALocalOne() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("a")
        val engine = engine(SyncApi(server), host, "Tablet")
        try {
            assertFalse(engine.vaultHadAccount())
            engine.registerAndSettle("ada@example.com", "correct horse")
            assertTrue(engine.vaultHadAccount())
            engine.logout()
            assertTrue(engine.vaultHadAccount(), "signed out: the marker remembers the account")
        } finally {
            engine.close()
        }
    }

    /** `.fanote` phase 2: every authenticated request names the client and its formats (FANOTE_FORMAT.md 11.2). */
    @Test
    fun everyAuthenticatedRequestSendsTheClientHeader() = runBlocking {
        val server = MemorySyncServer()
        val seen = java.util.Collections.synchronizedList(mutableListOf<String?>())
        server.beforeRequestWith = { request ->
            if (request.headers.containsKey("Authorization")) seen.add(request.headers["X-FaNotes-Client"])
        }
        var capable = false
        val api = SyncApi(server, clientHeader = { syncClientHeader("tablet", "2026.12.3", "android", if (capable) listOf(FANOTE_CAPABILITY) else emptyList()) })
        val host = MemoryHost("vault")
        val engine = engine(api, host, "Tablet")
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            host.put("Bio/Zelle.fanote", "PK".encodeToByteArray(), 1_000)
            engine.syncNow()
            assertTrue(seen.isNotEmpty())
            assertTrue(seen.all { it == "tablet/2026.12.3 (android)" }, seen.toString())
            capable = true
            seen.clear()
            host.put("Bio/Neu.md", "neu\n".encodeToByteArray(), 2_000)
            engine.syncNow()
            assertTrue(seen.isNotEmpty() && seen.all { it == "tablet/2026.12.3 (android); formats=fanote1" }, seen.toString())
        } finally {
            engine.close()
        }
    }

    @Test
    fun theClientHeaderOnlyHoldsWhatTheServerAccepts() {
        assertEquals("tablet/2026.12.3 (android); formats=fanote1", syncClientHeader("tablet", "2026.12.3", "android", listOf(FANOTE_CAPABILITY)))
        assertEquals("kantiplus/2.50.0-beta.2 (android)", syncClientHeader("kantiplus", "2.50.0-beta.2 (play)", "android", emptyList()))
        assertEquals("tablet/0 (android); formats=fanote1", syncClientHeader("tablet", "", "android", listOf("fanote1", "Bad Token!", "fanote1")))
        val pattern = Regex("""^([a-z][a-z-]{1,15})/(\S{1,64}) \(([a-z0-9]{2,12})\)((?:; ?[^;]{1,96}){0,8})$""")
        assertTrue(pattern.matches(syncClientHeader("tablet", "2026.12.3+build.7", "android", listOf(FANOTE_CAPABILITY))))
    }

    /** HTTP 426 (the account uses `.fanote`, this client does not): a clear message, files untouched, no fast retry. */
    @Test
    fun upgradeRequiredStopsTheCycleWithAClearMessage() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val engine = engine(SyncApi(server), host, "Tablet")
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            host.put("Notes/Hello.md", "Hello\n".encodeToByteArray(), 1_000)
            server.failWith(426)
            engine.syncNow()
            assertEquals(SyncStatus.ERROR, engine.state.value.status)
            assertEquals(SYNC_UPGRADE_REQUIRED_MESSAGE, engine.state.value.error)
            assertEquals("Hello\n", host.read("Notes/Hello.md").decodeToString())
        } finally {
            server.failWith(0, 0)
            engine.close()
        }
    }

    /**
     * Cloudflare in front of the server refuses bodies over 100 MB with its own HTML 413 (not JSON), although the server
     * advertises 256 MiB. The file is named to the user, stays on the device byte for byte with its base, is not sent
     * again (no retry loop), and the other files still sync. Once it changes, the new version is tried again.
     */
    @Test
    fun aBodyTheProxyRefusesWith413StaysLocalWithAClearMessageAndNoRetryLoop() = runBlocking {
        val server = MemorySyncServer()
        val edgeLimit = 4_000
        val bigPuts = java.util.concurrent.atomic.AtomicInteger()
        val cloudflare = SyncTransport { request ->
            val size = request.body?.size ?: 0
            if (request.method == "PUT" && size > edgeLimit) {
                bigPuts.incrementAndGet()
                SyncHttpResponse(
                    413,
                    mapOf("Content-Type" to "text/html", "Server" to "cloudflare"),
                    "<html><head><title>413 Request Entity Too Large</title></head><body><center><h1>413 Request Entity Too Large</h1></center><hr><center>cloudflare</center></body></html>".encodeToByteArray(),
                )
            } else {
                server.execute(request)
            }
        }
        val hostA = MemoryHost("a")
        val hostB = MemoryHost("b")
        val engineA = engine(SyncApi(cloudflare), hostA, "Tablet")
        val engineB = engine(SyncApi(server), hostB, "Kanti+")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            engineB.loginAndSettle("ada@example.com", "correct horse")
            val big = ByteArray(10_000) { (it % 251).toByte() }.also { "%PDF-1.7\n".encodeToByteArray().copyInto(it) }
            hostA.put("Bio/Skript.pdf", big, 1_000)
            hostA.put("Bio/Zelle.md", "# Zelle\n".encodeToByteArray(), 1_000)
            engineA.syncNow()
            assertEquals(1, bigPuts.get(), "the refused body was sent once")
            assertEquals(SyncStatus.IDLE, engineA.state.value.status, "one refused file does not fail the account")
            val message = assertNotNull(engineA.state.value.error)
            assertTrue("„Skript.pdf“" in message && "zu gross" in message, message)
            assertContentEquals(big, hostA.read("Bio/Skript.pdf"), "the local file is never dropped or overwritten")
            assertTrue(engineA.state.value.log.any { it.text.contains("Skript.pdf") && it.text.contains("zu gross") })

            // No retry loop: the next cycles leave the same bytes alone, and the message stays.
            engineA.syncNow()
            engineA.syncNow()
            assertEquals(1, bigPuts.get())
            assertNotNull(engineA.state.value.error)
            assertContentEquals(big, hostA.read("Bio/Skript.pdf"))

            // Nor after a restart (FANOTE-REVIEW-1): the refusal is kept in the sync state.
            val restarted = engine(SyncApi(cloudflare), hostA, "Tablet")
            try {
                restarted.start()
                restarted.syncNow()
                assertEquals(1, bigPuts.get(), "the refused version is not sent again after a restart")
                assertTrue(restarted.state.value.error.orEmpty().contains("Skript.pdf"), restarted.state.value.error.orEmpty())
            } finally {
                restarted.close()
            }

            engineB.syncNow()
            assertEquals("# Zelle\n", hostB.read("Bio/Zelle.md").decodeToString())
            assertFalse(hostB.files.containsKey("Bio/Skript.pdf"))

            // The user made it smaller: that version is sent and the message is gone.
            hostA.put("Bio/Skript.pdf", big.copyOf(2_000), 2_000)
            engineA.syncNow()
            assertNull(engineA.state.value.error)
            engineB.syncNow()
            assertContentEquals(big.copyOf(2_000), hostB.read("Bio/Skript.pdf"))
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    @Test
    fun aNonJson413IsReadAsFileTooLarge() = runBlocking {
        val transport = SyncTransport { SyncHttpResponse(413, mapOf("Content-Type" to "text/html"), "<html>413 Request Entity Too Large</html>".encodeToByteArray()) }
        val error = assertFailsWith<SyncApiError> {
            SyncApi(transport).upload(SyncSession("a", "d", "t", "", "e"), "f", 0, "m", "s", ByteArray(8))
        }
        assertTrue(error.tooLarge)
        assertFalse(error.transient, "a refused body is not retried soon")
        assertEquals(SYNC_FILE_TOO_LARGE_MESSAGE, error.message)
    }

    // --- Chunked (resumable) uploads, FANOTE-CHUNKED-UPLOAD.md -------------------------------------------------------

    /** Small numbers so a 5 000-byte file needs eight chunks of 700 bytes. */
    private val chunkLimits =
        """{"maxFileBytes":1000000,"maxSingleRequestBytes":3000,"chunkedUpload":{"minBytes":2000,"chunkBytes":700,"maxChunkBytes":4000,"maxBytes":1000000,"idleExpiryMs":86400000,"maxSessions":32}}"""

    private fun bigPdf(size: Int, seed: Int) = ByteArray(size) { ((it * 31 + seed * 7 + it / 97) % 251).toByte() }.also { "%PDF-1.7\n".encodeToByteArray().copyInto(it) }

    private fun MemorySyncServer.creates() = callCount { it.method == "POST" && it.fileId?.endsWith("/uploads") == true }
    private fun MemorySyncServer.patches() = callCount { it.method == "PATCH" }
    private fun MemorySyncServer.completes() = callCount { it.method == "POST" && it.fileId?.endsWith("/complete") == true }
    private fun MemorySyncServer.puts() = callCount { it.method == "PUT" }

    private class Pair2(val server: MemorySyncServer, val hostA: MemoryHost, val hostB: MemoryHost, val a: SyncEngine, val b: SyncEngine)

    private fun chunkedPair(streamingA: Boolean = true, limits: String? = chunkLimits, block: suspend Pair2.() -> Unit) = runBlocking {
        val server = MemorySyncServer()
        server.limitsJson = limits
        val hostA = MemoryHost("a").also { it.streaming = streamingA }
        val hostB = MemoryHost("b").also { it.streaming = true }
        val a = engine(SyncApi(server), hostA, "Tablet")
        val b = engine(SyncApi(server), hostB, "Kanti+")
        try {
            a.registerAndSettle("ada@example.com", "correct horse")
            b.loginAndSettle("ada@example.com", "correct horse")
            Pair2(server, hostA, hostB, a, b).block()
        } finally {
            a.close()
            b.close()
        }
    }

    /** FN-17: more than 500 deletions made offline. The oldest marks were dropped and those notes came back everywhere. */
    @Test
    fun everyNoteDeletedOfflineStaysDeletedAfterARestart() = chunkedPair(limits = null) {
        val paths = (0 until 620).map { "N/n%03d.md".format(it) }
        for ((i, path) in paths.withIndex()) hostA.put(path, "# Notiz $i\n".encodeToByteArray(), 1_000)
        a.syncNow()
        b.syncNow()
        server.failTransport = true
        for (path in paths) {
            hostA.remove(path)
            a.markDeleted(path)
        }
        a.close()
        // Edited on the other device meanwhile: that edit wins over the delete.
        server.failTransport = false
        hostB.put(paths[0], "# Notiz 0\n\nneuer Satz\n".encodeToByteArray(), 5_000)
        b.syncNow()
        val again = engine(SyncApi(server), hostA, "Tablet")
        try {
            again.start()
            again.syncNow()
            b.syncNow()
        } finally {
            again.close()
        }
        assertEquals(setOf(paths[0]), hostA.files.keys.toSet())
        assertEquals(setOf(paths[0]), hostB.files.keys.toSet())
        assertEquals("# Notiz 0\n\nneuer Satz\n", hostA.read(paths[0]).decodeToString())
    }

    /** The files of [host] as the apps' vault, for code that works on a vault. */
    private fun vaultOf(host: MemoryHost, mtime: Long): ch.fasrv.fanotes.vault.VaultIo {
        val unused = ch.fasrv.fanotes.vault.DirectoryVault(java.nio.file.Files.createTempDirectory("fanotes-host"))
        return object : ch.fasrv.fanotes.vault.VaultIo by unused {
            override fun read(path: String): ByteArray? = synchronized(host.files) { host.files[path]?.first }
            override fun exists(path: String): Boolean = synchronized(host.files) { path in host.files }
            override fun write(path: String, bytes: ByteArray) = host.put(path, bytes, mtime)
            override fun delete(path: String) { synchronized(host.files) { host.files.remove(path) } }
        }
    }

    /** One note edited on both devices with nothing in common: the note holds "Von A", the copy on both devices "Von B". */
    private suspend fun Pair2.conflictOnBoth(): String {
        hostA.put("N/Blatt.md", "Anfang\n".encodeToByteArray(), 1_000)
        a.syncNow()
        b.syncNow()
        hostA.put("N/Blatt.md", "Von A\n".encodeToByteArray(), 2_000)
        a.syncNow()
        hostB.put("N/Blatt.md", "Von B\n".encodeToByteArray(), 3_000)
        b.syncNow()
        a.syncNow()
        val copy = hostB.files.keys.single { it.startsWith("N/Blatt (Konflikt") }
        assertEquals("Von A\n", hostB.read("N/Blatt.md").decodeToString())
        assertEquals("Von B\n", hostA.read(copy).decodeToString())
        return copy
    }

    /** A resolved conflict copy was only missing for the sync, not deleted: the next cycle fetched it again. */
    @Test
    fun aResolvedConflictCopyStaysGoneOnEveryDevice() {
        for ((choice, text) in listOf("remote" to "Von A\n", "local" to "Von B\n", "both" to "Von A\n\nVon B\n")) chunkedPair(limits = null) {
            val copy = conflictOnBoth()
            ch.fasrv.fanotes.vault.resolveConflictFiles(vaultOf(hostB, 5_000), "N/Blatt.md", copy, choice) { runBlocking { b.markDeleted(it) } }
            b.dismissConflict(copy)
            repeat(3) { round ->
                b.syncNow()
                a.syncNow()
                for (host in listOf(hostA, hostB)) {
                    assertEquals(setOf("N/Blatt.md"), host.files.keys.toSet(), "$choice, round $round")
                    assertEquals(text, host.read("N/Blatt.md").decodeToString(), "$choice, round $round")
                }
                assertTrue(b.state.value.conflicts.isEmpty(), "$choice, round $round")
            }
        }
    }

    /** The copy was written on in between: that version was not part of the choice and stays on both devices. */
    @Test
    fun aConflictCopyEditedElsewhereSurvivesTheChoice() {
        for (choice in listOf("remote", "local", "both")) chunkedPair(limits = null) {
            val copy = conflictOnBoth()
            hostA.put(copy, "Von B\n\nneuer Satz\n".encodeToByteArray(), 4_000)
            a.syncNow()
            ch.fasrv.fanotes.vault.resolveConflictFiles(vaultOf(hostB, 5_000), "N/Blatt.md", copy, choice) { runBlocking { b.markDeleted(it) } }
            b.dismissConflict(copy)
            repeat(3) {
                b.syncNow()
                a.syncNow()
            }
            for (host in listOf(hostA, hostB)) assertEquals("Von B\n\nneuer Satz\n", host.read(copy).decodeToString(), choice)
        }
    }

    /** FN-08: more than 200 files that could not be read once. The oldest were forgotten and never arrived. */
    @Test
    fun everyFileThatFailedOnceArrivesLater() = chunkedPair(limits = null) {
        for (i in 0 until 260) hostA.put("N/n%03d.md".format(i), "# Notiz $i\n".encodeToByteArray(), 1_000)
        a.syncNow()
        server.damagedIds = server.callsSince(0).filter { it.method == "PUT" }.mapNotNull { it.fileId }.toSet()
        b.syncNow()
        assertEquals(0, hostB.files.size)
        server.damagedIds = emptySet()
        repeat(3) { b.syncNow() }
        assertEquals(260, hostB.files.size)
    }

    /** More failures than the list holds: the cursor waits, so the server lists the rest again. */
    @Test
    fun aFullSkipListHoldsTheCursor() = chunkedPair(limits = null) {
        for (i in 0 until 1_030) hostA.put("N/n%04d.md".format(i), "# $i\n".encodeToByteArray(), 1_000)
        a.syncNow()
        server.damagedIds = server.callsSince(0).filter { it.method == "PUT" }.mapNotNull { it.fileId }.toSet()
        b.syncNow()
        server.damagedIds = emptySet()
        repeat(3) { b.syncNow() }
        assertEquals(1_030, hostB.files.size)
    }

    /** FN-18: a long note cut down in the editor. The old text came back over it. */
    @Test
    fun aNoteTheUserCutDownInTheEditorIsUploaded() = chunkedPair(limits = null) {
        val long = "# Lang\n\n" + (1..400).joinToString("\n") { "Zeile $it mit etwas Text" } + "\n"
        val short = "# Lang\n\nNur noch das hier\n"
        hostA.put("Lang.md", long.encodeToByteArray(), 1_000)
        a.syncNow()
        b.syncNow()
        hostA.put("Lang.md", short.encodeToByteArray(), 2_000)
        a.markEdited("Lang.md")
        a.syncNow()
        b.syncNow()
        assertEquals(setOf("Lang.md"), hostA.files.keys.toSet())
        assertEquals(short, hostA.read("Lang.md").decodeToString())
        assertEquals(short, hostB.read("Lang.md").decodeToString())
    }

    /** The guard stays for a file no editor of this device wrote: the server's version comes back, the short one is kept. */
    @Test
    fun aNoteCutOffOutsideTheEditorIsStillNotUploaded() = chunkedPair(limits = null) {
        val long = "# Lang\n\n" + (1..400).joinToString("\n") { "Zeile $it mit etwas Text" } + "\n"
        hostA.put("Lang.md", long.encodeToByteArray(), 1_000)
        // An edit that was uploaded leaves no mark behind for a later loss.
        a.syncNow()
        hostA.put("Lang.md", (long + "Ende\n").encodeToByteArray(), 1_500)
        a.markEdited("Lang.md")
        a.syncNow()
        b.syncNow()
        hostA.put("Lang.md", "# Lang\n".encodeToByteArray(), 2_000)
        a.syncNow()
        b.syncNow()
        assertEquals(long + "Ende\n", hostB.read("Lang.md").decodeToString())
        assertEquals(long + "Ende\n", hostA.read("Lang.md").decodeToString())
    }

    /** FN-19: the key store does not answer once after a restart of the tablet. The sync stayed off until the next start. */
    @Test
    fun aSignInThatCannotBeReadOnceIsReadAgain() = runBlocking {
        val server = MemorySyncServer()
        val host = MemoryHost("vault")
        val first = engine(SyncApi(server), host, "Tablet")
        first.registerAndSettle("ada@example.com", "correct horse")
        first.close()
        for (byTheTimer in listOf(true, false)) {
            val reads = java.util.concurrent.atomic.AtomicInteger()
            val locked = object : SyncHost by host {
                override suspend fun readSecrets(): String? {
                    if (reads.incrementAndGet() == 1) throw java.io.IOException("key store")
                    return host.readSecrets()
                }
            }
            val tablet = SyncEngine(SyncApi(server), SyncEngineOptions(platform = "android", deviceName = { "Tablet" }, automatic = { true }, secretsRetryScale = if (byTheTimer) 0.02 else 1.0))
            tablet.attach(locked)
            try {
                tablet.start()
                assertEquals(SyncStatus.SIGNED_OUT, tablet.state.value.status)
                assertEquals(1, tablet.state.value.log.count { it.text.contains("could not be read") })
                // The user comes back to the app before the timer.
                if (!byTheTimer) tablet.resumeAutomaticSync()
                withTimeout(4_000) { while (tablet.completedCycles() == 0L) delay(20) }
                assertNotNull(host.readSecrets(), "the stored sign-in stays")
            } finally {
                tablet.close()
            }
        }
    }

    /** FN-75: the automatic key upgrade signed every other device out. A password change still does. */
    @Test
    fun theKeyUpgradeKeepsTheOtherDevicesSignedInAndAPasswordChangeDoesNot() = runBlocking {
        val server = MemorySyncServer()
        val tablet = engine(SyncApi(server), MemoryHost("a"), "Tablet")
        val laptop = engine(SyncApi(server), MemoryHost("b"), "Laptop")
        try {
            registerLegacy300k(server, "old@example.com")
            server.failPassword = true
            tablet.loginAndSettle("old@example.com", "correct horse")
            server.failPassword = false
            laptop.loginAndSettle("old@example.com", "correct horse")
            assertEquals(600_000, SyncApi(server).prelogin("old@example.com").iterations)
            tablet.syncNow()
            assertEquals(SyncStatus.IDLE, tablet.state.value.status)
            laptop.changePassword("correct horse", "brand new secret")
            assertEquals(listOf(true, false), server.keptSessions)
            runCatching { tablet.syncNow() }
            assertNotEquals(SyncStatus.IDLE, tablet.state.value.status)
        } finally {
            tablet.close()
            laptop.close()
        }
    }

    private fun inkJson(y: Double, extra: String = "") =
        """{"schemaVersion":1,"title":"Notiz","paperStyle":"dots","sourceWidth":900,"sourceHeight":1273,"createdAt":"2026-12-25T10:00:0${(y * 10).toInt()}.000Z","updatedAt":"2026-12-25T10:00:00.000Z","strokes":[{"points":[{"x":0.1,"y":$y,"t":0,"pressure":0.5},{"x":0.3,"y":$y,"t":9,"pressure":0.5}],"color":"#000000","baseWidth":2,"pressureEnabled":true}$extra]}"""

    /** Drawn on both sides alike: it counts once. */
    private val sameStroke = """,{"points":[{"x":0.5,"y":0.9,"t":0,"pressure":0.5},{"x":0.6,"y":0.9,"t":9,"pressure":0.5}],"color":"#000000","baseWidth":2,"pressureEnabled":true}"""

    private fun drawnNote(id: String, y: Double, text: String, box: String? = null) =
        ch.fasrv.fanotes.famd.serializeFamd("$text<!-- fanotes-ink:$id -->\n", emptyFamdPayload("2026-12-25T10:00:00.000Z").also { payload ->
            payload.fields["ink"] = parseJson(inkJson(y, sameStroke))
            if (box != null) payload.fields["textFields"] = parseJson("""[{"id":"$box","page":1,"x":0.1,"y":0.1,"w":0.3,"h":0.1,"text":"Feld $box","updatedAt":1000}]""")
        })

    private fun strokeRows(json: JsonValue.Obj?) = json?.array("strokes")?.items.orEmpty()
        .map { ((it as JsonValue.Obj).array("points")!!.items.first() as JsonValue.Obj).double("y")!! }.map { Math.round(it * 10) / 10.0 }.sorted()

    private fun packed(entries: Map<String, String>) = ch.fasrv.fanotes.fanote.writeFanote(
        ch.fasrv.fanotes.fanote.FanoteWriteInput(
            kind = "markdown", title = "Notiz", created = "2026-12-01T08:00:00.000Z", modified = "2026-12-01T08:00:00.000Z",
            generator = ch.fasrv.fanotes.fanote.FanoteGenerator("FaNotes", "1", "android"),
            entries = LinkedHashMap(entries.mapValues { it.value.encodeToByteArray() }),
        ),
    ).bytes

    /** FN-26: the first handwriting of a note on two devices became a conflict copy. From both directions. */
    @Test
    fun theFirstInkOfTwoDevicesIsUnitedInAnArchive() {
        for (tabletFirst in listOf(true, false)) chunkedPair(limits = null) {
            server.fanoteFormat = "converted"
            val common = "# Notiz\n\nText\n\nEnde\n"
            hostA.put("Notiz.fanote", packed(mapOf("note.md" to common)), 1_000)
            a.syncNow()
            b.syncNow()
            fun put(host: MemoryHost, id: String, y: Double, text: String) = host.put(
                "Notiz.fanote",
                packed(mapOf("note.md" to "$text<!-- fanotes-ink:$id -->\n", "note.famd" to drawnNote(id, y, text, "box$id"), "assets/$id.json" to inkJson(y, sameStroke))),
                2_000,
            )
            // Typed on both sides as well, in different places.
            put(hostA, "aaaa", 0.2, "# Notiz\n\nText vom Tablet\n\nEnde\n")
            put(hostB, "bbbb", 0.5, "# Notiz\n\nText\n\nEnde\n\nund mehr\n")
            val (first, second) = if (tabletFirst) a to b else b to a
            first.syncNow()
            second.syncNow()
            first.syncNow()
            val writes = server.puts()
            second.syncNow()
            first.syncNow()
            assertEquals(writes, server.puts(), "both devices are settled")
            val id = if (tabletFirst) "aaaa" else "bbbb"
            for (host in listOf(hostA, hostB)) {
                assertEquals(setOf("Notiz.fanote"), host.files.keys.toSet())
                val archive = ch.fasrv.fanotes.fanote.openFanote(host.read("Notiz.fanote"))
                assertEquals("# Notiz\n\nText vom Tablet\n\nEnde\n\nund mehr\n<!-- fanotes-ink:$id -->\n", archive.read("note.md").decodeToString())
                val note = ch.fasrv.fanotes.famd.parseFamd(archive.read("note.famd").decodeToString())
                assertEquals(id, ch.fasrv.fanotes.famd.noteInkId(note.markdown))
                assertEquals(listOf(0.2, 0.5, 0.9), strokeRows(note.payload?.obj("ink")))
                assertEquals(setOf("boxaaaa", "boxbbbb"), note.payload!!.array("textFields")!!.items.map { (it as JsonValue.Obj).string("id") }.toSet())
                // The web app reads only the record.
                assertEquals(listOf(0.2, 0.5, 0.9), strokeRows(parseJson(archive.read("assets/$id.json").decodeToString()) as JsonValue.Obj))
            }
        }
    }

    /** The same for a note as `.md`, `.famd` and record. */
    @Test
    fun theFirstInkOfTwoDevicesIsUnitedInSeparateFiles() {
        for (tabletFirst in listOf(true, false)) chunkedPair(limits = null) {
            hostA.put("Notiz.md", "# Notiz\n\nText\n\nEnde\n".encodeToByteArray(), 1_000)
            a.syncNow()
            b.syncNow()
            fun put(host: MemoryHost, id: String, y: Double, text: String) {
                host.put("Notiz.md", "$text<!-- fanotes-ink:$id -->\n".encodeToByteArray(), 2_000)
                host.put("Notiz.famd", drawnNote(id, y, text).encodeToByteArray(), 2_000)
                host.put(".fanotes/assets/$id.json", inkJson(y, sameStroke).encodeToByteArray(), 2_000)
            }
            put(hostA, "aaaa", 0.2, "# Notiz\n\nText vom Tablet\n\nEnde\n")
            put(hostB, "bbbb", 0.5, "# Notiz\n\nText\n\nEnde\n\nund mehr\n")
            val (first, second) = if (tabletFirst) a to b else b to a
            first.syncNow()
            second.syncNow()
            first.syncNow()
            val writes = server.puts()
            second.syncNow()
            first.syncNow()
            assertEquals(writes, server.puts(), "both devices are settled")
            val id = if (tabletFirst) "aaaa" else "bbbb"
            for (host in listOf(hostA, hostB)) {
                assertEquals(setOf("Notiz.md", "Notiz.famd", ".fanotes/assets/aaaa.json", ".fanotes/assets/bbbb.json"), host.files.keys.toSet())
                val text = "# Notiz\n\nText vom Tablet\n\nEnde\n\nund mehr\n<!-- fanotes-ink:$id -->"
                assertEquals(text + "\n", host.read("Notiz.md").decodeToString())
                val note = ch.fasrv.fanotes.famd.parseFamd(host.read("Notiz.famd").decodeToString())
                assertEquals(text, note.markdown.trimEnd())
                assertEquals(listOf(0.2, 0.5, 0.9), strokeRows(note.payload?.obj("ink")))
                assertEquals(listOf(0.2, 0.5, 0.9), strokeRows(parseJson(host.read(".fanotes/assets/$id.json").decodeToString()) as JsonValue.Obj))
            }
        }
    }

    /** The usual case: the computer's page has grown. One page, every stroke where it was on the paper. */
    @Test
    fun theFirstInkOnPagesOfDifferentSizesIsUnited() = chunkedPair(limits = null) {
        server.fanoteFormat = "converted"
        hostA.put("Notiz.fanote", packed(mapOf("note.md" to "# Notiz\n")), 1_000)
        a.syncNow()
        b.syncNow()
        fun entries(id: String, famd: String) = packed(mapOf("note.md" to "# Notiz\n<!-- fanotes-ink:$id -->\n", "note.famd" to famd))
        hostA.put("Notiz.fanote", entries("aaaa", drawnNote("aaaa", 0.2, "# Notiz\n")), 2_000)
        hostB.put("Notiz.fanote", entries("bbbb", drawnNote("bbbb", 0.5, "# Notiz\n").replace("\"sourceHeight\":1273", "\"sourceHeight\":2546")), 2_000)
        a.syncNow()
        b.syncNow()
        a.syncNow()
        val writes = server.puts()
        b.syncNow()
        a.syncNow()
        assertEquals(writes, server.puts())
        for (host in listOf(hostA, hostB)) {
            assertEquals(setOf("Notiz.fanote"), host.files.keys.toSet())
            val ink = ch.fasrv.fanotes.famd.parseFamd(ch.fasrv.fanotes.fanote.openFanote(host.read("Notiz.fanote")).read("note.famd").decodeToString()).payload!!.obj("ink")!!
            assertEquals(2546.0, ink.double("sourceHeight"))
            val rows = ink.array("strokes")!!.items.map { ((it as JsonValue.Obj).array("points")!!.items.first() as JsonValue.Obj).double("y")!! }.sorted()
            for ((want, got) in listOf(0.1, 0.45, 0.5, 0.9).zip(rows)) assertEquals(want, got, 1.0 / 65_535)
            assertEquals(4, rows.size)
        }
    }

    @Test
    fun theStreamedGcmIsByteForByteTheCipherOfEncryptBytes() {
        val keys = deriveSyncKeys(ByteArray(32) { it.toByte() })
        val id = "f".repeat(64)
        for (size in listOf(0, 1, 15, 16, 17, 255, 4096, 100_003)) {
            val plain = ByteArray(size) { (it * 13 + 5).toByte() }
            val iv = ByteArray(12) { (it + size).toByte() }
            val expected = encryptBytes(keys, id, plain, iv)
            val gcm = StreamingGcm(keys, id, iv)
            val sealed = gcm.seal(BytesUploadPlain(plain))
            assertEquals(expected.size.toLong(), sealed.size, "size $size")
            assertEquals(sha256Hex(expected), sealed.sha256, "sha $size")
            assertContentEquals(expected, gcm.range(BytesUploadPlain(plain), sealed.tag, 0, expected.size), "whole $size")
            // Any range, as a resumed upload asks for it.
            for ((from, length) in listOf(0 to minOf(5, expected.size), 3 to minOf(20, expected.size - 3), expected.size / 2 to expected.size - expected.size / 2, expected.size - 16 to 16)) {
                if (from < 0 || length < 0 || from + length > expected.size) continue
                assertContentEquals(expected.copyOfRange(from, from + length), gcm.range(BytesUploadPlain(plain), sealed.tag, from.toLong(), length), "range $from+$length of $size")
            }
            assertContentEquals(plain, decryptBytes(keys, id, expected))
        }
    }

    @Test
    fun aLargeFileGoesUpInChunksFromItsStreamAndArrivesWhole() = chunkedPair {
        val labels = java.util.Collections.synchronizedList(ArrayList<String>())
        server.beforeRequestWith = { request -> if (request.method == "PATCH") labels += syncStatusLabel(a.state.value) }
        val big = bigPdf(5_000, 1)
        hostA.put("Bio/Skript.pdf", big, 1_000)
        hostA.put("Bio/Zelle.md", "# Zelle\n".encodeToByteArray(), 1_000)
        a.syncNow()
        assertEquals(SyncStatus.IDLE, a.state.value.status, a.state.value.error.orEmpty())
        assertEquals(1, server.creates())
        assertEquals(8, server.patches(), "5 028 ciphertext bytes in chunks of 700")
        assertEquals(1, server.completes())
        assertEquals(1, server.puts(), "only the small note went by PUT")
        assertEquals(0, server.openUploads())
        assertTrue(labels.any { it.startsWith("Lädt hoch") && it.endsWith("%") }, labels.toString())
        b.syncNow()
        assertContentEquals(big, hostB.read("Bio/Skript.pdf"))
        // Unchanged: nothing is sent again.
        a.syncNow()
        assertEquals(8, server.patches())
    }

    @Test
    fun aChunkedUploadResumesAfterTheProcessWasKilled() = chunkedPair {
        val big = bigPdf(5_000, 2)
        hostA.put("Bio/Skript.pdf", big, 1_000)
        var sent = 0
        server.beforeRequestWith = { request -> if (request.method == "PATCH" && ++sent == 3) throw java.io.IOException("the process was killed") }
        a.syncNow()
        assertTrue(a.hasPendingUploads(), "the apps hand the rest to a WorkManager job")
        a.close()
        assertEquals(1, server.openUploads(), "the server keeps the two chunks it has")
        assertEquals(2, server.patches())
        server.beforeRequestWith = null
        // A new process: the same host (its sync state names the upload), a new engine.
        val restarted = engine(SyncApi(server), hostA, "Tablet")
        try {
            restarted.start()
            restarted.syncNow()
            assertEquals(SyncStatus.IDLE, restarted.state.value.status, restarted.state.value.error.orEmpty())
        } finally {
            restarted.close()
        }
        assertEquals(1, server.creates(), "resumed, not started again")
        assertEquals(8, server.patches(), "only the missing chunks were sent")
        assertEquals(0, server.openUploads())
        b.syncNow()
        assertContentEquals(big, hostB.read("Bio/Skript.pdf"))
    }

    @Test
    fun aLostChunkAnswerIsNotSentAgainAndTheUploadGoesOnFromTheServersOffset() = chunkedPair {
        val big = bigPdf(5_000, 3)
        hostA.put("Bio/Skript.pdf", big, 1_000)
        var patches = 0
        server.loseAnswer = { request -> request.method == "PATCH" && ++patches == 2 }
        a.syncNow()
        server.loseAnswer = { false }
        a.syncNow()
        assertEquals(SyncStatus.IDLE, a.state.value.status, a.state.value.error.orEmpty())
        assertEquals(1, server.creates())
        assertEquals(8, server.patches(), "the stored chunk was not sent twice")
        b.syncNow()
        assertContentEquals(big, hostB.read("Bio/Skript.pdf"))
    }

    @Test
    fun aChunkDamagedOnTheWayIsSentAgain() = chunkedPair {
        val big = bigPdf(5_000, 4)
        hostA.put("Bio/Skript.pdf", big, 1_000)
        var damaged = false
        server.transit = { request ->
            if (request.method == "PATCH" && !damaged) {
                damaged = true
                request.copy(body = request.body!!.copyOf().also { it[10] = (it[10].toInt() xor 1).toByte() })
            } else {
                request
            }
        }
        a.syncNow()
        assertEquals(SyncStatus.IDLE, a.state.value.status, a.state.value.error.orEmpty())
        assertEquals(9, server.patches(), "the damaged chunk once more")
        b.syncNow()
        assertContentEquals(big, hostB.read("Bio/Skript.pdf"))
    }

    @Test
    fun aLostCompleteAnswerAdoptsTheUploadInsteadOfUploadingAgain() = chunkedPair {
        val big = bigPdf(5_000, 5)
        hostA.put("Bio/Skript.pdf", big, 1_000)
        var lost = false
        server.loseAnswer = { request -> request.method == "POST" && request.url.endsWith("/complete") && !lost.also { lost = true } }
        a.syncNow()
        server.loseAnswer = { false }
        a.syncNow()
        assertEquals(SyncStatus.IDLE, a.state.value.status, a.state.value.error.orEmpty())
        assertEquals(1, server.creates())
        assertEquals(8, server.patches())
        assertTrue(hostA.files.keys.none { "Konflikt" in it }, hostA.files.keys.toString())
        b.syncNow()
        assertContentEquals(big, hostB.read("Bio/Skript.pdf"))
        a.syncNow()
        assertEquals(1, server.creates(), "nothing was uploaded again")
    }

    @Test
    fun aRepeatedCompleteAfterALostAnswerIsAdoptedByItsHash() = chunkedPair {
        val big = bigPdf(5_000, 6)
        hostA.put("Bio/Skript.pdf", big, 1_000)
        var lost = false
        server.loseAnswer = { request -> request.method == "POST" && request.url.endsWith("/complete") && !lost.also { lost = true } }
        a.syncNow()
        server.loseAnswer = { false }
        // The pull does not see the new revision yet, so the push repeats complete: 409 stale with this upload's hash.
        val fileId = server.callsSince(0).first { it.fileId?.endsWith("/complete") == true }.fileId!!.substringBefore("/")
        server.hiddenIds = setOf(fileId)
        a.syncNow()
        server.hiddenIds = emptySet()
        assertEquals(SyncStatus.IDLE, a.state.value.status, a.state.value.error.orEmpty())
        assertEquals(2, server.completes())
        assertEquals(1, server.creates())
        assertTrue(hostA.files.keys.none { "Konflikt" in it }, hostA.files.keys.toString())
        b.syncNow()
        assertContentEquals(big, hostB.read("Bio/Skript.pdf"))
    }

    @Test
    fun aStaleBaseAtCompleteNeverOverwritesTheOtherDevicesVersion() = chunkedPair {
        val first = bigPdf(5_000, 7)
        hostA.put("Bio/Skript.pdf", first, 1_000)
        a.syncNow()
        b.syncNow()
        assertContentEquals(first, hostB.read("Bio/Skript.pdf"))
        val ours = bigPdf(5_000, 8)
        val theirs = bigPdf(5_000, 9)
        hostA.put("Bio/Skript.pdf", ours, 2_000)
        var armed = true
        server.beforeRequestWith = { request ->
            if (armed && request.method == "PATCH") {
                // While the tablet's upload runs, Kanti+ saves another version of the same file.
                armed = false
                hostB.put("Bio/Skript.pdf", theirs, 3_000)
                b.syncNow()
            }
        }
        a.syncNow()
        server.beforeRequestWith = null
        assertEquals(0, server.openUploads(), "the useless upload was given up")
        assertContentEquals(theirs, hostA.read("Bio/Skript.pdf"), "the newer version from the other device is in place")
        val copy = hostA.files.keys.single { "Konflikt" in it }
        assertContentEquals(ours, hostA.read(copy), "this device's version is kept as a conflict copy")
        b.syncNow()
        assertContentEquals(theirs, hostB.read("Bio/Skript.pdf"), "nothing overwrote the other device's version")
    }

    @Test
    fun aFileChangedDuringTheUploadAbortsTheOldUploadAndSendsTheNewVersion() = chunkedPair {
        val old = bigPdf(5_000, 10)
        hostA.put("Bio/Skript.pdf", old, 1_000)
        var sent = 0
        server.beforeRequestWith = { request -> if (request.method == "PATCH" && ++sent == 2) throw java.io.IOException("connection lost") }
        a.syncNow()
        server.beforeRequestWith = null
        assertEquals(1, server.openUploads())
        val changed = bigPdf(6_000, 11)
        hostA.put("Bio/Skript.pdf", changed, 2_000)
        a.syncNow()
        assertEquals(SyncStatus.IDLE, a.state.value.status, a.state.value.error.orEmpty())
        assertEquals(1, server.callCount { it.method == "DELETE" && it.fileId?.contains("/uploads/") == true }, "the old upload was aborted")
        assertEquals(2, server.creates())
        assertEquals(0, server.openUploads())
        b.syncNow()
        assertContentEquals(changed, hostB.read("Bio/Skript.pdf"))
    }

    private fun MemorySyncServer.uploadAborts() = callCount { it.method == "DELETE" && it.fileId?.contains("/uploads/") == true }

    /** Re-review H2: an upload cut off midway, then the file is deleted. The upload is aborted, not kept for a day. */
    @Test
    fun anUnfinishedUploadOfADeletedFileIsAbortedAndForgotten() = chunkedPair {
        hostA.put("Bio/Skript.pdf", bigPdf(5_000, 20), 1_000)
        var sent = 0
        server.beforeRequestWith = { request -> if (request.method == "PATCH" && ++sent == 3) throw java.io.IOException("connection lost") }
        a.syncNow()
        server.beforeRequestWith = null
        assertTrue(a.hasPendingUploads())
        assertEquals(1, server.openUploads())
        hostA.remove("Bio/Skript.pdf")
        a.syncNow()
        assertFalse(a.hasPendingUploads(), "nothing is left for the background jobs")
        assertEquals(1, server.uploadAborts())
        assertEquals(0, server.openUploads(), "the reserved space is given back")
    }

    /** Re-review H2: the file went back to the version the server has: the half-sent upload of the other one goes. */
    @Test
    fun anUnfinishedUploadOfAFileRevertedToItsSyncedVersionIsAborted() = chunkedPair {
        val first = bigPdf(5_000, 21)
        hostA.put("Bio/Skript.pdf", first, 1_000)
        a.syncNow()
        hostA.put("Bio/Skript.pdf", bigPdf(5_000, 22), 2_000)
        var sent = 0
        server.beforeRequestWith = { request -> if (request.method == "PATCH" && ++sent == 3) throw java.io.IOException("connection lost") }
        a.syncNow()
        server.beforeRequestWith = null
        assertTrue(a.hasPendingUploads())
        hostA.put("Bio/Skript.pdf", first, 3_000)
        a.syncNow()
        assertFalse(a.hasPendingUploads())
        assertEquals(1, server.uploadAborts())
        assertEquals(0, server.openUploads())
        b.syncNow()
        assertContentEquals(first, hostB.read("Bio/Skript.pdf"))
    }

    /** Re-review H2: a file that grew past the per-file limit (never sent now) drops its unfinished upload too. */
    @Test
    fun anUnfinishedUploadOfAFileNowTooLargeIsAborted() = chunkedPair {
        hostA.put("Bio/Skript.pdf", bigPdf(5_000, 23), 1_000)
        var sent = 0
        server.beforeRequestWith = { request -> if (request.method == "PATCH" && ++sent == 3) throw java.io.IOException("connection lost") }
        a.syncNow()
        server.beforeRequestWith = null
        assertTrue(a.hasPendingUploads())
        // The file grew past the per-file limit: the scan no longer offers it for upload.
        hostA.put("Bio/Skript.pdf", bigPdf(5_000, 24), 2_000)
        hostA.reportedSizes["Bio/Skript.pdf"] = 4L * 1024 * 1024 * 1024
        a.syncNow()
        assertFalse(a.hasPendingUploads())
        assertEquals(1, server.uploadAborts())
        assertEquals(0, server.openUploads())
    }

    /** Re-review H2: a 507 at complete (the quota filled meanwhile) gives the upload up instead of keeping it. */
    @Test
    fun aFullAccountAtCompleteGivesTheUploadUp() = chunkedPair {
        hostA.put("Bio/Skript.pdf", bigPdf(5_000, 25), 1_000)
        server.answerWith = { request ->
            if (request.method == "POST" && request.url.endsWith("/complete")) {
                SyncHttpResponse(507, mapOf("content-type" to "application/json"), """{"error":"quota"}""".toByteArray())
            } else {
                null
            }
        }
        a.syncNow()
        server.answerWith = { null }
        assertFalse(a.hasPendingUploads(), "no job keeps coming back for it")
        assertEquals(1, server.uploadAborts())
        assertEquals(0, server.openUploads())
        assertTrue(hostA.files.containsKey("Bio/Skript.pdf"), "the local file stays")
    }

    /** Re-review H2: the background jobs chain only while a cycle moves an unfinished upload on. */
    @Test
    fun theJobsChainOnlyWhileTheUploadMovesOn() = chunkedPair {
        hostA.put("Bio/Skript.pdf", bigPdf(5_000, 26), 1_000)
        var sent = 0
        server.beforeRequestWith = { request -> if (request.method == "PATCH" && ++sent == 3) throw java.io.IOException("connection lost") }
        var mark = a.uploadProgress()
        a.syncNow()
        assertTrue(a.continueUploadsAfter(mark), "two chunks went up: the next job follows")
        // Every chunk now fails (a server that refuses them): the upload stays, but no further job is chained.
        server.beforeRequestWith = { request -> if (request.method == "PATCH" || request.method == "GET" && request.url.contains("/uploads/")) throw java.io.IOException("connection lost") }
        mark = a.uploadProgress()
        a.syncNow()
        assertTrue(a.hasPendingUploads())
        assertFalse(a.continueUploadsAfter(mark), "a job that sent nothing chains no other")
        server.beforeRequestWith = null
        mark = a.uploadProgress()
        a.syncNow()
        assertFalse(a.hasPendingUploads())
        assertFalse(a.continueUploadsAfter(mark), "finished")
    }

    /** Re-review M1: the file changes between the hash for the meta and the pass that seals it: nothing is sent. */
    @Test
    fun aFileChangedBetweenItsHashAndItsSealIsNotSent() = chunkedPair {
        val first = bigPdf(5_000, 27)
        val second = bigPdf(5_000, 28)
        hostA.put("Bio/Skript.pdf", first, 1_000)
        var opens = 0
        hostA.beforeOpenStream = { path ->
            // The second open is the seal: the file is swapped (same size and time) just before it.
            if (path == "Bio/Skript.pdf" && ++opens == 2) hostA.put("Bio/Skript.pdf", second, 1_000)
        }
        a.syncNow()
        hostA.beforeOpenStream = null
        assertEquals(0, server.creates(), "no upload whose meta names other bytes")
        assertEquals(0, server.patches())
        // The next cycle sends what is on disk, with matching meta.
        a.syncNow()
        assertEquals(SyncStatus.IDLE, a.state.value.status, a.state.value.error.orEmpty())
        b.syncNow()
        assertContentEquals(second, hostB.read("Bio/Skript.pdf"))
        assertEquals(SyncStatus.IDLE, b.state.value.status, b.state.value.error.orEmpty())
    }

    // --- "Is this file on the server yet?" (FileSyncStatus.kt) ---------------------------------------------------

    @Test
    fun aFilesStatusGoesFromWaitingOverTheBytesSentToDoneAndBackWhenItChanges() = chunkedPair {
        val path = "Bio/Skript.pdf"
        assertEquals(FileSyncProblem.MISSING, (a.fileSyncStatus(path) as FileSyncStatus.Failed).problem)
        hostA.put(path, bigPdf(5_000, 40), 1_000)
        assertEquals(FileSyncStatus.Waiting(FileSyncWait.QUEUED), a.fileSyncStatus(path))
        val sent = java.util.Collections.synchronizedList(mutableListOf<FileSyncStatus>())
        // The server sees the file's status as the app would while each chunk, and the last step, is on its way.
        server.beforeRequestWith = { request -> if (request.method == "PATCH" || request.url.endsWith("/complete")) sent += a.fileSyncStatus(path) }
        a.syncNow()
        server.beforeRequestWith = null
        val bytes = sent.map { it as FileSyncStatus.Uploading }
        assertEquals(listOf(0L, 700L, 1_400L, 2_100L, 2_800L, 3_500L, 4_200L, 4_900L, 5_028L), bytes.map { it.sentBytes }, "never ahead of what went out")
        assertTrue(bytes.all { it.totalBytes == 5_028L })
        val done = a.fileSyncStatus(path)
        assertTrue(done is FileSyncStatus.Done && done.revision > 0, done.toString())
        // A newer version of the same file is not the one on the server.
        hostA.put(path, bigPdf(5_100, 41), 2_000)
        assertEquals(FileSyncStatus.Waiting(FileSyncWait.QUEUED), a.fileSyncStatus(path))
        a.syncNow()
        assertTrue((a.fileSyncStatus(path) as FileSyncStatus.Done).revision > (done as FileSyncStatus.Done).revision)
        assertEquals(FileSyncProblem.NOT_SYNCED, (a.fileSyncStatus("Bio/.versteckt.pdf") as FileSyncStatus.Failed).problem)
    }

    @Test
    fun aFilesStatusIsKnownAgainAfterTheProcessWasKilled() = chunkedPair {
        hostA.put("Bio/Skript.pdf", bigPdf(5_000, 42), 1_000)
        a.syncNow()
        a.close()
        val restarted = engine(SyncApi(server), hostA, "Tablet")
        try {
            assertEquals(FileSyncStatus.Waiting(FileSyncWait.SIGNED_OUT), restarted.fileSyncStatus("Bio/Skript.pdf"), "not started yet")
            server.failTransport = true
            assertTrue(restarted.startIfNeeded())
            assertTrue(restarted.fileSyncStatus("Bio/Skript.pdf") is FileSyncStatus.Done, "answered without the network")
        } finally {
            restarted.close()
        }
    }

    @Test
    fun aFileThatCannotReachTheServerWaitsOfflineAndThenArrives() = chunkedPair {
        hostA.put("Bio/Foto.jpg", ByteArray(900) { 7 }, 1_000)
        server.failTransport = true
        a.syncNow()
        assertEquals(FileSyncStatus.Waiting(FileSyncWait.OFFLINE), a.fileSyncStatus("Bio/Foto.jpg"))
        server.failTransport = false
        a.syncNow()
        assertTrue(a.fileSyncStatus("Bio/Foto.jpg") is FileSyncStatus.Done)
    }

    /**
     * One file the server refuses (here a 400) used to end the cycle, and with it every upload after it, on every
     * cycle: files added later never reached the other devices. Now it is named with its reason and the rest goes on.
     */
    @Test
    fun oneRefusedFileDoesNotKeepTheOthersFromArriving() = chunkedPair {
        val photos = (1..12).map { "Fotos/Bild $it.jpg" }
        for ((index, path) in photos.withIndex()) hostA.put(path, ByteArray(600 + index) { (index + 1).toByte() }, 1_000)
        val refused = "Fotos/Bild 1.jpg"
        val voll = "Fotos/Bild 2.jpg"
        val gross = "Fotos/Bild 3.jpg"
        server.answerWith = { request ->
            fun answer(status: Int, text: String) = SyncHttpResponse(status, mapOf("content-type" to "application/json"), """{"error":"$text"}""".toByteArray())
            when (if (request.method == "PUT") request.body?.size else null) {
                600 + 28 -> answer(400, "Die Metadaten sind ungültig.")
                601 + 28 -> answer(507, "Der Speicher ist voll.")
                602 + 28 -> answer(413, "Zu gross.")
                else -> null
            }
        }
        a.syncNow()
        assertEquals(SyncStatus.IDLE, a.state.value.status, a.state.value.error.orEmpty())
        for (path in photos - setOf(refused, voll, gross)) assertTrue(a.fileSyncStatus(path) is FileSyncStatus.Done, path)
        assertEquals(FileSyncStatus.Failed(FileSyncProblem.REFUSED, "Die Metadaten sind ungültig."), a.fileSyncStatus(refused))
        assertEquals(FileSyncStatus.Failed(FileSyncProblem.QUOTA, "Der Speicher ist voll."), a.fileSyncStatus(voll))
        assertEquals(FileSyncProblem.TOO_LARGE, (a.fileSyncStatus(gross) as FileSyncStatus.Failed).problem)
        b.syncNow()
        assertEquals(9, hostB.files.keys.count { it.startsWith("Fotos/") })
        // The refusal is tried again by the next cycle, and the status follows.
        server.answerWith = { null }
        a.syncNow()
        assertTrue(a.fileSyncStatus(refused) is FileSyncStatus.Done)
        assertTrue(a.fileSyncStatus(voll) is FileSyncStatus.Done)
    }

    /**
     * A 507 means two things: the account is full, or the server's disk is short. The server says which with `reason`
     * (an older one only by its sentence). A short server disk must not read as a full account, and the files go up by
     * themselves once the server has room, without an edit.
     */
    @Test
    fun aFullServerDiskIsToldApartFromAFullAccountAndRetriedWithoutAnEdit() = chunkedPair {
        val photos = (1..6).map { "Fotos/Bild $it.jpg" }
        for ((index, path) in photos.withIndex()) hostA.put(path, ByteArray(600 + index) { (index + 1).toByte() }, 1_000)
        val serverFull = "Fotos/Bild 1.jpg"
        val olderServer = "Fotos/Bild 2.jpg"
        val accountFull = "Fotos/Bild 3.jpg"
        server.answerWith = { request ->
            fun answer(text: String, reason: String?) = SyncHttpResponse(
                507,
                mapOf("content-type" to "application/json"),
                (if (reason == null) """{"error":"$text"}""" else """{"error":"$text","reason":"$reason"}""").toByteArray(),
            )
            when (if (request.method == "PUT") request.body?.size else null) {
                600 + 28 -> answer("Der Speicher des Servers ist voll. Bitte später erneut versuchen.", "server-full")
                601 + 28 -> answer("Der Speicher des Servers ist voll. Bitte später erneut versuchen.", null)
                602 + 28 -> answer("Der Speicherplatz dieses Kontos ist voll.", "quota")
                else -> null
            }
        }
        a.syncNow()
        assertEquals(SyncStatus.IDLE, a.state.value.status, a.state.value.error.orEmpty())
        assertEquals(FileSyncProblem.SERVER_FULL, (a.fileSyncStatus(serverFull) as FileSyncStatus.Failed).problem)
        assertEquals(FileSyncProblem.SERVER_FULL, (a.fileSyncStatus(olderServer) as FileSyncStatus.Failed).problem)
        assertEquals(FileSyncProblem.QUOTA, (a.fileSyncStatus(accountFull) as FileSyncStatus.Failed).problem)
        // The server has room again: the next cycle uploads the files, nobody edited them.
        server.answerWith = { null }
        a.syncNow()
        for (path in photos) assertTrue(a.fileSyncStatus(path) is FileSyncStatus.Done, path)
        b.syncNow()
        assertEquals(6, hostB.files.keys.count { it.startsWith("Fotos/") })
    }

    @Test
    fun aSecondSpellingOfTheSameNameIsReportedAndNotSilentlyKeptBack() = chunkedPair {
        val composed = "Bio/\u00dcbung.pdf"
        val decomposed = "Bio/U\u0308bung.pdf"
        hostA.put(composed, bigPdf(700, 43), 1_000)
        a.syncNow()
        hostA.put(decomposed, bigPdf(800, 44), 1_000)
        a.syncNow()
        assertTrue(a.fileSyncStatus(composed) is FileSyncStatus.Done)
        assertEquals(FileSyncProblem.DUPLICATE_NAME, (a.fileSyncStatus(decomposed) as FileSyncStatus.Failed).problem)
    }

    @Test
    fun addedFilesStartTheirUploadAtOnceAndTheFlowFollowsThem() = chunkedPair {
        val path = "Bio/Skript.pdf"
        val seen = java.util.Collections.synchronizedList(mutableListOf<FileSyncStatus>())
        kotlinx.coroutines.coroutineScope {
            val watcher = launch { a.fileSyncStatuses(listOf(path)).collect { seen += it.getValue(path) } }
            hostA.put(path, bigPdf(900, 45), 1_000)
            val before = System.nanoTime()
            a.notifyFilesAdded(listOf(path))
            withTimeout(LOCAL_DEBOUNCE_MS) { a.fileSyncStatuses(listOf(path)).first { it[path] is FileSyncStatus.Done } }
            val took = (System.nanoTime() - before) / 1_000_000
            assertTrue(took < LOCAL_DEBOUNCE_MS, "no debounce: $took ms")
            withTimeout(2_000) { while (seen.lastOrNull() !is FileSyncStatus.Done) delay(10) }
            watcher.cancelAndJoin()
        }
        assertEquals(seen.distinct(), seen.toList(), "only changes are emitted")
    }

    /** The owner's report: a file added on the phone waits behind whatever the sync is busy with. */
    @Test
    fun aSmallAddedFileGoesUpBesideABigUploadThatIsStillRunning() = chunkedPair {
        val release = kotlinx.coroutines.CompletableDeferred<Unit>()
        val bigRunning = kotlinx.coroutines.CompletableDeferred<Unit>()
        hostA.put("Film/Gross.mp4", ByteArray(5_000) { (it * 7).toByte() }, 1_000)
        server.beforeRequestWith = { request ->
            if (request.method == "PATCH") {
                bigRunning.complete(Unit)
                release.await()
            }
        }
        kotlinx.coroutines.coroutineScope {
            val cycle = launch { a.syncNow() }
            withTimeout(5_000) { bigRunning.await() }
            hostA.put("Bio/Blatt.pdf", bigPdf(800, 50), 2_000)
            a.notifyFilesAdded(listOf("Bio/Blatt.pdf"))
            withTimeout(2_000) { a.fileSyncStatuses(listOf("Bio/Blatt.pdf")).first { it["Bio/Blatt.pdf"] is FileSyncStatus.Done } }
            assertTrue(a.fileSyncStatus("Film/Gross.mp4") is FileSyncStatus.Uploading, "the big one is still on its way")
            b.syncNow()
            assertContentEquals(hostA.read("Bio/Blatt.pdf"), hostB.read("Bio/Blatt.pdf"))
            release.complete(Unit)
            cycle.join()
        }
        server.beforeRequestWith = null
        a.syncNow()
        assertTrue(a.fileSyncStatus("Film/Gross.mp4") is FileSyncStatus.Done)
        val uploads = server.callsSince(0).filter { it.method == "PUT" }
        assertEquals(uploads.mapNotNull { it.fileId }.distinct().size, uploads.size, "nothing is sent twice: $uploads")
        assertTrue(a.state.value.conflicts.isEmpty())
    }

    @Test
    fun anAddedFileGoesUpBesideALongPull() = chunkedPair {
        hostB.put("Archiv/Notiz.md", "# Notiz\n\nText\n".encodeToByteArray(), 1_000)
        b.syncNow()
        val release = kotlinx.coroutines.CompletableDeferred<Unit>()
        val pulling = kotlinx.coroutines.CompletableDeferred<Unit>()
        server.beforeRequestWith = { request ->
            if (request.method == "GET" && "/files/" in request.url) {
                pulling.complete(Unit)
                release.await()
            }
        }
        kotlinx.coroutines.coroutineScope {
            val cycle = launch { a.syncNow() }
            withTimeout(5_000) { pulling.await() }
            hostA.put("Bio/Blatt.pdf", bigPdf(800, 51), 2_000)
            a.notifyFilesAdded(listOf("Bio/Blatt.pdf"))
            withTimeout(2_000) { a.fileSyncStatuses(listOf("Bio/Blatt.pdf")).first { it["Bio/Blatt.pdf"] is FileSyncStatus.Done } }
            assertFalse(hostA.files.containsKey("Archiv/Notiz.md"), "the pull is still waiting")
            release.complete(Unit)
            cycle.join()
        }
        server.beforeRequestWith = null
        a.syncNow()
        b.syncNow()
        assertTrue(hostA.files.containsKey("Archiv/Notiz.md"))
        assertTrue(hostB.files.containsKey("Bio/Blatt.pdf"))
        assertTrue(a.state.value.conflicts.isEmpty() && b.state.value.conflicts.isEmpty())
    }

    /** Both devices add another file under one name at the same time: the express upload decides nothing, both stay. */
    @Test
    fun anAddedFileThatClashesKeepsBothVersions() = chunkedPair {
        hostB.put("Bio/Blatt.pdf", bigPdf(900, 52), 1_000)
        b.syncNow()
        hostA.put("Bio/Blatt.pdf", bigPdf(800, 53), 2_000)
        val mine = hostA.read("Bio/Blatt.pdf")
        a.notifyFilesAdded(listOf("Bio/Blatt.pdf"))
        withTimeout(5_000) { while (a.state.value.status != SyncStatus.IDLE || hostA.files.keys.count { it.startsWith("Bio/") } < 2) delay(10) }
        a.syncNow()
        b.syncNow()
        for (host in listOf(hostA, hostB)) {
            val versions = host.files.keys.filter { it.startsWith("Bio/") }.map { host.read(it).toList() }.toSet()
            assertEquals(2, versions.size, host.files.keys.toString())
            assertTrue(mine.toList() in versions, "the added file is on both devices")
        }
    }

    /** A name that was deleted everywhere is free: uploading it again must arrive (the server still has its tombstone). */
    @Test
    fun aFileAddedUnderADeletedNameArrives() = chunkedPair {
        hostA.put("Bio/Blatt.pdf", bigPdf(800, 54), 1_000)
        a.syncNow()
        b.syncNow()
        hostB.remove("Bio/Blatt.pdf")
        b.markDeleted("Bio/Blatt.pdf")
        b.syncNow()
        a.syncNow()
        assertFalse(hostA.files.containsKey("Bio/Blatt.pdf"))
        hostA.put("Bio/Blatt.pdf", bigPdf(850, 55), 3_000)
        a.notifyFilesAdded(listOf("Bio/Blatt.pdf"))
        withTimeout(5_000) { a.fileSyncStatuses(listOf("Bio/Blatt.pdf")).first { it["Bio/Blatt.pdf"] is FileSyncStatus.Done } }
        b.syncNow()
        assertContentEquals(hostA.read("Bio/Blatt.pdf"), hostB.read("Bio/Blatt.pdf"))
    }

    @Test
    fun aPushSendsNewSmallFilesFirst() = chunkedPair {
        hostA.put("Alt.md", "# Alt\n\nText\n".encodeToByteArray(), 1_000)
        a.syncNow()
        hostA.put("Alt.md", "# Alt\n\nMehr Text als vorher\n".encodeToByteArray(), 2_000)
        for (index in 1..20) hostA.put("Neu $index.jpg", ByteArray(1_000 + index) { index.toByte() }, 3_000L + index)
        val order = java.util.Collections.synchronizedList(mutableListOf<Int>())
        server.beforeRequestWith = { request -> if (request.method == "PUT") order += request.body!!.size - 28 }
        a.syncNow()
        server.beforeRequestWith = null
        assertEquals(21, order.size)
        assertTrue(order.indexOfFirst { it < 1_000 } >= 14, "the edited old note comes after the new files: $order")
        // Uploads run side by side: the newest is among the first ones on the wire.
        assertTrue(1_020 in order.take(6), "the newest first: $order")
    }

    /**
     * Desktop re-review 1: a server without the chunked upload takes one request at most (`maxSingleRequestBytes`). A
     * larger archive is refused before any request, and the legacy note it replaced stays on the server.
     */
    @Test
    fun anArchiveTooLargeForOneRequestIsRefusedUpFrontAndKeepsItsLegacyNote() = chunkedPair(limits = """{"maxFileBytes":1000000,"maxSingleRequestBytes":3000}""") {
        server.fanoteFormat = "converted"
        val big = mutableListOf<Int>()
        server.beforeRequestWith = { request -> if ((request.body?.size ?: 0) > 3000) big += request.body!!.size }
        val random = java.util.Random(7)
        val text = "# Gross\n\n" + (1..20_000).map { ('a' + random.nextInt(26)) }.joinToString("") + "\n"
        hostA.put("Bio/Gross.md", text.encodeToByteArray(), 1_000)
        a.syncNow()
        val archive = ch.fasrv.fanotes.vault.newMarkdownFanote("Gross", text.toByteArray(), ch.fasrv.fanotes.fanote.FanoteGenerator("FaNotes", "2026.12.3", "android"), "2026-12-01T00:00:00.000Z")
        assertTrue(archive.size > 3000, "archive ${archive.size} bytes")
        hostA.put("Bio/Gross.fanote", archive, 2_000)
        a.markConverted("Bio/Gross.md", "Bio/Gross.fanote")
        hostA.remove("Bio/Gross.md")
        big.clear()
        a.syncNow()
        assertEquals(emptyList(), big, "no request above the single-request limit")
        assertEquals(0, server.callCount { it.method == "DELETE" }, "the legacy note stays")
        assertTrue(a.state.value.log.any { "Gross.fanote" in it.text }, a.state.value.log.toString())
        b.syncNow()
        assertTrue(hostB.files.containsKey("Bio/Gross.md"))
        assertFalse(hostB.files.containsKey("Bio/Gross.fanote"))
    }

    /** A server whose limits name no `chunkedUpload` (deployed before the upload routes) gets a single PUT, as before. */
    @Test
    fun aServerWithoutChunkedUploadsGetsAPutAsBefore() = chunkedPair(limits = """{"maxFileBytes":1000000,"maxSingleRequestBytes":1000000}""") {
        val big = bigPdf(5_000, 14)
        hostA.put("Bio/Skript.pdf", big, 1_000)
        a.syncNow()
        assertEquals(SyncStatus.IDLE, a.state.value.status, a.state.value.error.orEmpty())
        assertEquals(0, server.creates())
        b.syncNow()
        assertContentEquals(big, hostB.read("Bio/Skript.pdf"))
    }

    /** Limits that promise chunks while the routes are not there yet (404): the file still goes up by PUT. */
    @Test
    fun missingUploadRoutesFallBackToAPut() = chunkedPair {
        server.uploadRoutes = false
        val big = bigPdf(5_000, 15)
        hostA.put("Bio/Skript.pdf", big, 1_000)
        a.syncNow()
        assertEquals(SyncStatus.IDLE, a.state.value.status, a.state.value.error.orEmpty())
        assertEquals(1, server.puts())
        b.syncNow()
        assertContentEquals(big, hostB.read("Bio/Skript.pdf"))
    }

    @Test
    fun cloudflaresHtml413OnAPutSwitchesToTheChunkedUpload() = chunkedPair(
        streamingA = false,
        limits = """{"maxFileBytes":1000000,"maxSingleRequestBytes":1000000,"chunkedUpload":{"minBytes":1000000,"chunkBytes":700,"maxChunkBytes":4000}}""",
    ) {
        server.proxyLimit = 3_000
        val puts = java.util.concurrent.atomic.AtomicInteger()
        server.beforeRequestWith = { request -> if (request.method == "PUT" && request.url.contains("/files/")) puts.incrementAndGet() }
        val big = bigPdf(5_000, 12)
        hostA.put("Bio/Skript.pdf", big, 1_000)
        a.syncNow()
        assertEquals(SyncStatus.IDLE, a.state.value.status, a.state.value.error.orEmpty())
        assertNull(a.state.value.error, "no 'too large' message: the file went up in chunks")
        assertEquals(1, puts.get(), "the one PUT the proxy refused")
        assertEquals(8, server.patches())
        b.syncNow()
        assertContentEquals(big, hostB.read("Bio/Skript.pdf"))
        // The next version goes in chunks straight away.
        val next = bigPdf(5_000, 13)
        hostA.put("Bio/Skript.pdf", next, 2_000)
        a.syncNow()
        assertEquals(1, puts.get(), "the next version goes in chunks straight away")
        b.syncNow()
        assertContentEquals(next, hostB.read("Bio/Skript.pdf"))
    }

    /** An unreadable `.fanote` is never uploaded (the guard of 8.2); a readable one syncs as one file. */
    @Test
    fun aFanoteSyncsAsOneFileAndAnUnreadableOneStaysLocal() = runBlocking {
        val server = MemorySyncServer()
        // Archives go up only to an account that uses `.fanote` (FANOTE-REVIEW-1 blocker 8).
        server.fanoteFormat = "converted"
        val hostA = MemoryHost("a")
        val hostB = MemoryHost("b")
        val engineA = engine(SyncApi(server), hostA, "A")
        val engineB = engine(SyncApi(server), hostB, "B")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            engineB.loginAndSettle("ada@example.com", "correct horse")
            val good = ch.fasrv.fanotes.vault.newMarkdownFanote("Zelle", "# Zelle\n".encodeToByteArray(), ch.fasrv.fanotes.fanote.FanoteGenerator("FaNotes", "1", "android"), "2026-12-01T00:00:00.000Z")
            hostA.put("Bio/Zelle.fanote", good, 1_000)
            hostA.put("Bio/Kaputt.fanote", good.copyOf(good.size / 2), 1_000)
            engineA.syncNow()
            engineB.syncNow()
            assertContentEquals(good, hostB.read("Bio/Zelle.fanote"))
            assertFalse(hostB.files.containsKey("Bio/Kaputt.fanote"))
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    // ---- A power cut left zeros in place of the content (ZeroedFile.kt) ------------------------------------------

    private val zeroable = listOf("Bio/Notiz.md", "Bio/Skizze.famd", ".fanotes/pdf-side/Bio/Blatt.pdf.famd", "Roman.story/scenes/abc123.json", "Roman.story/bible/notes/note01.md", "Bio/Blatt.pdf")
        .associateWith { "Inhalt von $it, der bleiben muss. ".repeat(20).encodeToByteArray() }

    /** What an older version of the app did: the bytes go up as they are, over the version both devices have. */
    private suspend fun sendAsItIs(engine: SyncEngine, api: SyncApi, path: String, bytes: ByteArray, revision: Long) {
        fun secret(name: String) = SyncEngine::class.java.getDeclaredField(name).apply { isAccessible = true }.get(engine)
        val keys = secret("keys") as SyncKeys
        val id = fileIdFor(keys, path)
        val blob = encryptBytes(keys, id, bytes)
        api.upload(secret("session") as SyncSession, id, revision, encryptMeta(keys, id, SyncFileMeta(path, 9_000, bytes.size.toLong(), sha256Hex(bytes))), sha256Hex(blob), blob, clear = true)
    }

    @Test
    fun aFileOfZerosIsNeverSentAndTheGoodVersionComesBack() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("a")
        val hostB = MemoryHost("b")
        val a = engine(SyncApi(server), hostA, "A")
        val b = engine(SyncApi(server), hostB, "B")
        try {
            a.registerAndSettle("ada@example.com", "correct horse")
            b.loginAndSettle("ada@example.com", "correct horse")
            for ((path, bytes) in zeroable) hostA.put(path, bytes, 1_000)
            a.syncNow()
            b.syncNow()
            for ((path, bytes) in zeroable) assertContentEquals(bytes, hostB.read(path), path)
            // Nothing but zeros: the good version comes back, no copy of nothing.
            for ((path, bytes) in zeroable) hostA.put(path, ByteArray(bytes.size), 2_000)
            repeat(2) { a.syncNow(); b.syncNow() }
            for ((path, bytes) in zeroable) {
                assertContentEquals(bytes, hostB.read(path), "$path on the other device")
                assertContentEquals(bytes, hostA.read(path), "$path is back here")
            }
            assertEquals(zeroable.keys, hostA.files.keys.toSet())
            // The beginning is still there: it stays as a copy, and the copy goes nowhere.
            val half = zeroable.filterKeys { !it.endsWith(".pdf") }
            for ((path, bytes) in half) hostA.put(path, bytes.copyOf(bytes.size / 2).copyOf(bytes.size), 3_000)
            repeat(2) { a.syncNow(); b.syncNow() }
            for ((path, bytes) in half) {
                assertContentEquals(bytes, hostB.read(path), "$path on the other device")
                assertContentEquals(bytes, hostA.read(path), "$path is back here")
            }
            val copies = hostA.files.keys - zeroable.keys
            assertEquals(half.size, copies.size, copies.toString())
            assertEquals(zeroable.keys, hostB.files.keys.toSet())
            // The server never had these: they stay as they are and are reported.
            for ((path, bytes) in zeroable) hostA.put("Neu/$path".replace("Neu/.fanotes/pdf-side", ".fanotes/pdf-side/Neu"), ByteArray(bytes.size), 4_000)
            val fresh = hostA.files.keys - zeroable.keys - copies
            repeat(2) { a.syncNow(); b.syncNow() }
            for (path in fresh) {
                assertTrue(isOnlyZeros(hostA.read(path)), path)
                assertFalse(hostB.files.containsKey(path), path)
                assertEquals(FileSyncProblem.UNREADABLE, (a.fileSyncStatus(path) as FileSyncStatus.Failed).problem, path)
            }
        } finally {
            a.close()
            b.close()
        }
    }

    @Test
    fun zerosOnTheServerNeverReplaceAGoodFile() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("a")
        val hostB = MemoryHost("b")
        val a = engine(SyncApi(server), hostA, "A")
        val b = engine(SyncApi(server), hostB, "B")
        try {
            a.registerAndSettle("ada@example.com", "correct horse")
            for ((path, bytes) in zeroable) hostA.put(path, bytes, 1_000)
            a.syncNow()
            for ((path, bytes) in zeroable) sendAsItIs(a, SyncApi(server), path, ByteArray(bytes.size), (a.fileSyncStatus(path) as FileSyncStatus.Done).revision)
            repeat(2) { a.syncNow() }
            for ((path, bytes) in zeroable) assertContentEquals(bytes, hostA.read(path), path)
            assertEquals(zeroable.keys, hostA.files.keys.toSet())
            // A new device writes no file of zeros either.
            b.loginAndSettle("ada@example.com", "correct horse")
            b.syncNow()
            assertEquals(emptySet<String>(), hostB.files.keys.toSet())
        } finally {
            a.close()
            b.close()
        }
    }

    /** Put together with the server's version, a damaged list would be damaged again, and be put back again without end. */
    private fun aDamagedListComesBackFromTheServer(path: String, block: String, damage: (whole: ByteArray, afterBlock: Int) -> ByteArray) {
        val whole = (block + "\nEigener Text unter der Liste. ".repeat(12) + "\n").encodeToByteArray()
        val damaged = damage(whole, block.encodeToByteArray().size)
        val server = MemorySyncServer()
        val hostA = MemoryHost("a")
        val hostB = MemoryHost("b")
        val a = engine(SyncApi(server), hostA, "A")
        val b = engine(SyncApi(server), hostB, "B")
        try {
            org.junit.jupiter.api.Assertions.assertTimeoutPreemptively(java.time.Duration.ofSeconds(30)) {
                runBlocking {
                    a.registerAndSettle("ada@example.com", "correct horse")
                    b.loginAndSettle("ada@example.com", "correct horse")
                    hostA.put(path, whole, 1_000)
                    a.syncNow()
                    b.syncNow()
                    assertContentEquals(whole, hostB.read(path))
                    hostA.put(path, damaged, 2_000)
                    repeat(2) { a.syncNow(); b.syncNow() }
                }
            }
            assertContentEquals(whole, hostA.files.getValue(path).first, "$path is back here")
            assertContentEquals(whole, hostB.files.getValue(path).first, "$path on the other device")
            val copy = hostA.files.filterKeys { it != path }
            assertEquals(1, copy.size, copy.keys.toString())
            assertContentEquals(damaged, copy.values.single().first)
            assertEquals(setOf(path), hostB.files.keys.toSet())
        } finally {
            a.close()
            b.close()
        }
    }

    private val damagedListBlocks = mapOf(
        HOMEWORK_NOTE_PATH to serializeHomeworkMarkdown(HomeworkDocument(List(5) { HomeworkTask("t$it", "Aufgabe $it", createdAt = "2026-10-01T00:00:00Z", updatedAt = "2026-10-01T00:00:00Z") })),
        ch.fasrv.fanotes.desk.CALENDAR_NOTE_PATH to ch.fasrv.fanotes.desk.serializeCalendarMarkdown(
            ch.fasrv.fanotes.desk.emptyCalendar().copy(events = List(5) { ch.fasrv.fanotes.desk.CalendarEvent("e$it", "school", "Probe $it", "2026-10-2$it", "2026-10-2$it") }),
        ),
    )

    @Test
    fun aListWhoseTextAfterTheBlockIsZerosComesBackOnce() {
        for ((path, block) in damagedListBlocks) aDamagedListComesBackFromTheServer(path, block) { whole, end -> whole.copyOf(end + 40).copyOf(whole.size) }
    }

    @Test
    fun aListWithADamagedPayloadAfterTheBlockComesBackOnce() {
        val cut = "\n<!-- fanotes-famd:v2 chars=900 crc=00c0ffee -->\n{\"schema\":\"fanotes-famd-v2\",\"ink".encodeToByteArray()
        for ((path, block) in damagedListBlocks) aDamagedListComesBackFromTheServer(path, block) { whole, _ -> whole + cut }
    }

    /** A large file goes up from its stream and comes back in the background. */
    @Test
    fun aLargeFileOfZerosIsNotSentAndComesBackInTheBackground() = runBlocking {
        val server = MemorySyncServer()
        server.limitsJson = """{"maxFileBytes":10000000,"maxSingleRequestBytes":10000000,"chunkedUpload":{"minBytes":2000,"chunkBytes":100000,"maxChunkBytes":400000}}"""
        val directory = java.nio.file.Files.createTempDirectory("fanotes-zeroed-").toFile()
        val phone = MemoryHost("phone").apply { streaming = true }
        val engine = largeEngine(server, phone, "Phone", directory)
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            val pdf = syntheticPdf(300_000, 1)
            phone.put("Docs/Big.pdf", pdf, 1_000)
            engine.syncNow()
            assertTrue(engine.fileSyncStatus("Docs/Big.pdf") is FileSyncStatus.Done)
            phone.put("Docs/Big.pdf", ByteArray(pdf.size), 2_000)
            phone.put("Docs/New.pdf", ByteArray(pdf.size), 2_000)
            engine.syncNow()
            engine.awaitBackground()
            engine.syncNow()
            assertContentEquals(pdf, phone.read("Docs/Big.pdf"))
            assertTrue(isOnlyZeros(phone.read("Docs/New.pdf")))
            assertEquals(FileSyncProblem.UNREADABLE, (engine.fileSyncStatus("Docs/New.pdf") as FileSyncStatus.Failed).problem)
            assertEquals(setOf("Docs/Big.pdf", "Docs/New.pdf"), phone.files.keys.toSet())
        } finally {
            engine.close()
            directory.deleteRecursively()
        }
    }

    @Test
    fun theAccountCarriesTheServerFileLimitAndTheFormatState() = runBlocking {
        val transport = SyncTransport { request ->
            SyncHttpResponse(200, emptyMap(), """{"accountId":"a","email":"e","revision":3,"usage":{"files":1,"bytes":2,"quotaBytes":3,"maxFileBytes":268435456},"devices":[],"formats":{"fanote":{"state":"converting","leader":"d1","leaseUntil":"2026-12-02T10:15:00.000Z"}}}""".encodeToByteArray())
        }
        val info = SyncApi(transport).account(SyncSession("a", "d", "t", "", "e"))
        assertEquals(268435456L, info.maxFileBytes)
        assertEquals("converting", info.fanote?.state)
        assertTrue(info.fanote!!.active)
    }

    // ---- Large files: never in memory, never inside the cycle, never downloaded again on every cycle ----------------

    private fun largeEngine(link: SyncTransport, host: MemoryHost, name: String, directory: java.io.File?, largeBytes: Long = 64 * 1024L, waitingLimit: Int = LARGE_WAITING_LIMIT): SyncEngine {
        val engine = SyncEngine(
            SyncApi(link),
            SyncEngineOptions(
                platform = "android-phone", deviceName = { name }, automatic = { false },
                downloadDirectory = { directory },
                largeDownloadBytes = largeBytes,
                largeWaitingLimit = waitingLimit,
            ),
        )
        engine.attach(host)
        return engine
    }

    private fun syntheticPdf(size: Int, seed: Int): ByteArray {
        val random = java.util.Random(seed.toLong())
        return ByteArray(size).also { random.nextBytes(it) }.also { "%PDF-1.7\n".toByteArray().copyInto(it) }
    }

    /** A tablet that put [large] (path to bytes) and a few small notes on the server. */
    private suspend fun seedLargeFiles(server: MemorySyncServer, large: Map<String, ByteArray>, notes: Int = 5): MemoryHost {
        val tablet = MemoryHost("tablet").apply { streaming = true }
        val engine = engine(SyncApi(server), tablet, "Tablet")
        try {
            engine.registerAndSettle("ada@example.com", "correct horse")
            for (index in 0 until notes) tablet.put("Notes/n$index.md", "Note $index\n".encodeToByteArray(), 1_000L + index)
            for ((path, bytes) in large) tablet.put(path, bytes, 5_000)
            engine.syncNow()
            assertEquals(SyncStatus.IDLE, engine.state.value.status, engine.state.value.error.orEmpty())
        } finally {
            engine.close()
        }
        return tablet
    }

    private suspend fun SyncEngine.awaitBackground(timeoutMs: Long = 20_000) {
        withTimeout(timeoutMs) { while (state.value.backgroundDownloads > 0) delay(5) }
        withTimeout(timeoutMs) { awaitBackgroundDownloads(timeoutMs) }
    }

    /**
     * Waits until the background lane asked for download number [held] + 1 and is held at the gate there. The lane runs
     * one file at a time, so every file before it is written and recorded in the sync state by then: a restart after
     * this never cuts a write short (a slow CI runner did, between the vault write and the saved state).
     */
    private suspend fun awaitLaneHeld(passed: java.util.concurrent.atomic.AtomicInteger, held: Int) {
        withTimeout(120_000) { while (passed.get() <= held) delay(5) }
    }

    /**
     * The phone in the server log (2026-12-10): a file larger than the download memory budget was refused when its
     * headers arrived (SyncDocumentLimitException), put on the skip list, and the skip list was retried on every cycle,
     * so the same three files were requested (and cut off) every minute and never arrived.
     */
    @Test
    fun aFileOverTheMemoryBudgetIsNotRequestedAgainOnEveryCycle() = runBlocking {
        val server = MemorySyncServer()
        val pdf = syntheticPdf(300_000, 1)
        seedLargeFiles(server, mapOf("Docs/Big.pdf" to pdf))
        val link = PhoneLink(server, memoryBudget = 100_000)
        val phone = MemoryHost("phone").apply { streaming = true }
        // Without a download directory: the old in-memory path, which refuses the file as before.
        val engine = largeEngine(link, phone, "Phone", directory = null)
        try {
            engine.loginAndSettle("ada@example.com", "correct horse")
            assertEquals(1, link.refused.get(), "the first cycle tried it once")
            repeat(5) { engine.syncNow("timer") }
            assertEquals(1, link.refused.get(), "later cycles wait instead of downloading it again")
            assertEquals(5, phone.files.keys.count { it.startsWith("Notes/") })
            assertEquals(SyncStatus.IDLE, engine.state.value.status)
            // A manual sync tries it at once.
            engine.syncNow("manual")
            assertEquals(2, link.refused.get())
        } finally {
            engine.close()
        }
    }

    @Test
    fun largeFilesArriveInTheBackgroundAfterTheCycleReportsSynced() = runBlocking {
        val server = MemorySyncServer()
        val large = mapOf("Docs/A.pdf" to syntheticPdf(400_000, 2), "Docs/B.pdf" to syntheticPdf(150_000, 3), "Docs/C.pdf" to syntheticPdf(900_000, 4))
        seedLargeFiles(server, large)
        val link = PhoneLink(server, memoryBudget = 100_000)
        val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
        link.beforeStream = { gate.await() }
        val phone = MemoryHost("phone").apply { streaming = true }
        val directory = kotlin.io.path.createTempDirectory("sync-large").toFile()
        val applied = java.util.Collections.synchronizedList(mutableListOf<String>())
        val engine = SyncEngine(
            SyncApi(link),
            SyncEngineOptions(platform = "android-phone", deviceName = { "Phone" }, automatic = { false }, downloadDirectory = { directory },
                largeDownloadBytes = 64 * 1024L, onApplied = { written, _ -> applied += written }),
        ).also { it.attach(phone) }
        try {
            engine.loginAndSettle("ada@example.com", "correct horse")
            // Synced: every note is here while the large files are still held on the line.
            assertEquals(SyncStatus.IDLE, engine.state.value.status)
            assertNotNull(engine.state.value.lastSyncAt)
            assertEquals(5, phone.files.keys.count { it.startsWith("Notes/") })
            assertTrue(phone.files.keys.none { it.startsWith("Docs/") })
            assertEquals(3, engine.state.value.backgroundDownloads)
            assertEquals(0, link.refused.get(), "nothing large goes through memory")
            // Another cycle meanwhile does not download them (nor wait for them).
            engine.syncNow("timer")
            assertEquals(SyncStatus.IDLE, engine.state.value.status)
            gate.complete(Unit)
            engine.awaitBackground()
            for ((path, bytes) in large) assertContentEquals(bytes, phone.read(path), path)
            assertEquals(listOf("Docs/B.pdf", "Docs/A.pdf", "Docs/C.pdf"), applied.filter { it.startsWith("Docs/") }, "smallest first")
            assertEquals(3, link.streamed.get())
            // Once in place, no cycle requests them again, and nothing is uploaded back.
            val mark = server.callCount()
            repeat(3) { engine.syncNow("timer") }
            assertTrue(server.callsSince(mark).none { it.fileId != null }, server.callsSince(mark).toString())
            assertTrue(directory.listFiles().orEmpty().isEmpty(), "no temp files stay behind")
        } finally {
            engine.close()
            directory.deleteRecursively()
        }
    }

    /** A file that still waits counts for its name (FANOTE_FORMAT.md 11.3) as soon as the app runs again, before it pulls. */
    @Test
    fun aLargeFileStillWaitingAfterARestartCountsForItsNameBeforeTheFirstPull() = runBlocking {
        val server = MemorySyncServer()
        seedLargeFiles(server, mapOf("Docs/A.pdf" to syntheticPdf(200_000, 7)))
        val link = PhoneLink(server, memoryBudget = 100_000)
        val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
        link.beforeStream = { gate.await() }
        val phone = MemoryHost("phone").apply { streaming = true }
        val directory = kotlin.io.path.createTempDirectory("sync-large").toFile()
        val first = largeEngine(link, phone, "Phone", directory)
        try {
            first.loginAndSettle("ada@example.com", "correct horse")
            assertEquals(listOf("Docs/A.pdf"), first.awaitedPaths().toList())
        } finally {
            first.close()
        }
        val restarted = largeEngine(link, phone, "Phone", directory)
        try {
            restarted.start(syncNow = false)
            assertEquals(listOf("Docs/A.pdf"), restarted.awaitedPaths().toList(), "nothing was pulled yet")
            gate.complete(Unit)
            restarted.syncNow("timer")
            restarted.awaitBackground()
            assertEquals(emptyList(), restarted.awaitedPaths().toList())
        } finally {
            restarted.close()
            directory.deleteRecursively()
        }
    }

    /** A restore that leaves the background lane, done or dropped, is not on its way any more: its name is not left unclear. */
    @Test
    fun aRestoreThatIsDoneOrDroppedDoesNotStayAwaited() = runBlocking {
        val server = MemorySyncServer()
        val large = mapOf("Docs/A.pdf" to syntheticPdf(150_000, 8), "Docs/B.pdf" to syntheticPdf(400_000, 9))
        seedLargeFiles(server, large)
        val link = PhoneLink(server, memoryBudget = 100_000)
        val phone = MemoryHost("phone").apply { streaming = true }
        val directory = kotlin.io.path.createTempDirectory("sync-large").toFile()
        val engine = largeEngine(link, phone, "Phone", directory)
        try {
            engine.loginAndSettle("ada@example.com", "correct horse")
            engine.awaitBackground()
            assertEquals(emptyList(), engine.awaitedPaths().toList())
            val passed = java.util.concurrent.atomic.AtomicInteger()
            val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
            link.beforeStream = { passed.incrementAndGet(); gate.await() }
            // Gone without a word of the user: the sync brings both back, the smaller one first.
            synchronized(phone.files) { large.keys.forEach { phone.files.remove(it) } }
            engine.syncNow("timer")
            kotlinx.coroutines.withTimeout(30_000) { while (passed.get() == 0) kotlinx.coroutines.delay(10) }
            assertEquals(large.keys, engine.awaitedPaths().toSet())
            // The second one is back before its turn, so its restore is dropped.
            phone.put("Docs/B.pdf", large.getValue("Docs/B.pdf"), 6_000)
            gate.complete(Unit)
            engine.awaitBackground()
            assertContentEquals(large.getValue("Docs/A.pdf"), phone.read("Docs/A.pdf"))
            assertEquals(1, passed.get(), "the dropped one was not downloaded")
            assertEquals(emptyList(), engine.awaitedPaths().toList())
        } finally {
            engine.close()
            directory.deleteRecursively()
        }
    }

    private fun manyLargeFiles(count: Int): Map<String, ByteArray> =
        (0 until count).associate { "Docs/F$it.pdf" to syntheticPdf(2_000 + it, 1_000 + it) }

    private fun MemoryHost.docs() = synchronized(files) { files.keys.count { it.startsWith("Docs/") } }

    /**
     * Hunt before beta.10: a large file waiting for its background download was kept on the skip list, which is trimmed
     * to 200, while the pull cursor had passed it already; a trimmed one was never pulled again (and the lane dropped it
     * as no longer wanted). A first sync of a vault with many PDFs lost every one beyond 200. They now have their own
     * persisted list, and a process killed in the middle loses none.
     */
    @Test
    fun moreThan200LargeFilesAllArriveAndARestartInTheMiddleLosesNone() = runBlocking {
        val server = MemorySyncServer()
        val large = manyLargeFiles(260)
        seedLargeFiles(server, large, notes = 1)
        val link = PhoneLink(server, memoryBudget = 1_000_000)
        val passed = java.util.concurrent.atomic.AtomicInteger()
        val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
        link.beforeStream = { if (passed.incrementAndGet() > 40) gate.await() }
        val phone = MemoryHost("phone").apply { streaming = true }
        val directory = kotlin.io.path.createTempDirectory("sync-large").toFile()
        val first = largeEngine(link, phone, "Phone", directory, largeBytes = 1024L)
        try {
            first.loginAndSettle("ada@example.com", "correct horse")
            assertEquals(SyncStatus.IDLE, first.state.value.status)
            assertTrue(first.state.value.backgroundDownloads > 200, "every large file waits for the lane: ${first.state.value.backgroundDownloads}")
            awaitLaneHeld(passed, 40)
        } finally {
            // The process dies with 220 files still waiting.
            first.close()
        }
        assertEquals(40, phone.docs(), "the restart came in the middle")
        link.beforeStream = null
        gate.complete(Unit)
        val restarted = largeEngine(link, phone, "Phone", directory, largeBytes = 1024L)
        try {
            restarted.start()
            restarted.syncNow("timer")
            restarted.awaitBackground(120_000)
            for ((path, bytes) in large) assertContentEquals(bytes, phone.read(path), path)
            assertTrue(link.streamed.get() in 260..261, "each file streamed once (plus the one cut off by the restart): ${link.streamed.get()}")
            assertTrue(directory.listFiles().orEmpty().isEmpty(), "no temp files stay behind")
            // Settled: no later cycle requests any of them again.
            val mark = server.callCount()
            repeat(2) { restarted.syncNow("timer") }
            assertTrue(server.callsSince(mark).none { it.fileId != null }, server.callsSince(mark).toString())
        } finally {
            restarted.close()
            directory.deleteRecursively()
        }
    }

    /** Beyond the list's limit a large file holds the pull cursor, so the server lists it again: none is forgotten. */
    @Test
    fun aFullLargeFileListHoldsTheCursorInsteadOfForgettingFiles() = runBlocking {
        val server = MemorySyncServer()
        val large = manyLargeFiles(60)
        seedLargeFiles(server, large, notes = 1)
        val link = PhoneLink(server, memoryBudget = 1_000_000)
        val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
        link.beforeStream = { gate.await() }
        val phone = MemoryHost("phone").apply { streaming = true }
        val directory = kotlin.io.path.createTempDirectory("sync-large").toFile()
        val engine = largeEngine(link, phone, "Phone", directory, largeBytes = 1024L, waitingLimit = 25)
        try {
            engine.loginAndSettle("ada@example.com", "correct horse")
            assertEquals(SyncStatus.IDLE, engine.state.value.status)
            assertEquals(25, engine.state.value.backgroundDownloads, "only as many wait as the list holds")
            gate.complete(Unit)
            engine.awaitBackground(120_000)
            var rounds = 0
            while (phone.docs() < 60 && rounds < 6) {
                rounds += 1
                engine.syncNow("timer")
                engine.awaitBackground(120_000)
            }
            for ((path, bytes) in large) assertContentEquals(bytes, phone.read(path), path)
            assertEquals(60, link.streamed.get(), "each file downloaded once")
        } finally {
            engine.close()
            directory.deleteRecursively()
        }
    }

    /**
     * A state an older build wrote: its large files on the skip list, which reached its cap of 200 and dropped the rest.
     * They move to the large-file list, and a large-only rescan from the start brings back the dropped ones. Nothing
     * else is touched by it (review of #1979):
     * (a) a tracked note edited here keeps the edit (no overwrite, no conflict copy) and is uploaded as usual;
     * (b) old tombstones of ids this device no longer tracks never delete an untracked local file at the same path;
     * (c) files tracked at the server's revision are never downloaded: only the waiting and lost large files are.
     */
    @Test
    fun largeFilesOnAnOldFullSkipListAreMigratedAndTheRescanTouchesNothingElse() = runBlocking {
        val server = MemorySyncServer()
        val large = manyLargeFiles(240)
        val tablet = seedLargeFiles(server, large, notes = 3)
        // The tablet only syncs when this test says so. With its 60 s timer on, a slow machine let the tablet pull the
        // phone's three uploaded notes (n0, Gone, Later) in the middle of the phone's cycle, and `server.callsSince(mark)`
        // counted those three GETs as phone downloads (233 instead of 230).
        val tabletEngine = SyncEngine(SyncApi(server), SyncEngineOptions(platform = "android", deviceName = { "Tablet" }, automatic = { false })).also { it.attach(tablet) }
        val link = PhoneLink(server, memoryBudget = 1_000_000)
        val passed = java.util.concurrent.atomic.AtomicInteger()
        val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
        link.beforeStream = { if (passed.incrementAndGet() > 10) gate.await() }
        val phone = MemoryHost("phone").apply { streaming = true }
        val directory = kotlin.io.path.createTempDirectory("sync-large").toFile()
        val first = largeEngine(link, phone, "Phone", directory, largeBytes = 1024L)
        try {
            tabletEngine.loginAndSettle("ada@example.com", "correct horse")
            // (b) A note made and deleted before the phone ever saw it, and one the phone had and then lost to a delete.
            tablet.put("Notes/Gone.md", "made on the tablet\n".encodeToByteArray(), 2_000)
            tablet.put("Notes/Later.md", "made on the tablet\n".encodeToByteArray(), 2_000)
            tabletEngine.syncNow()
            tablet.remove("Notes/Gone.md")
            tabletEngine.markDeleted("Notes/Gone.md")
            tabletEngine.syncNow()
            first.loginAndSettle("ada@example.com", "correct horse")
            assertContentEquals("made on the tablet\n".encodeToByteArray(), phone.read("Notes/Later.md"))
            tablet.remove("Notes/Later.md")
            tabletEngine.markDeleted("Notes/Later.md")
            tabletEngine.syncNow()
            first.syncNow("timer")
            assertFalse(phone.files.containsKey("Notes/Later.md"), "the delete reached the phone")
            awaitLaneHeld(passed, 10)
        } finally {
            first.close()
        }
        val before = phone.docs()
        assertEquals(10, before)
        // Rewritten as the old build kept it: the newest 200 of the waiting files on the skip list, no large-file list.
        val stored = parseJson(phone.state!!) as JsonValue.Obj
        val waiting = (stored.fields.remove("largeWaiting") as JsonValue.Arr).items
        assertEquals(240 - before, waiting.size)
        assertTrue(waiting.size > 200)
        stored.fields["skipped"] = JsonValue.Arr(waiting.takeLast(200).toMutableList())
        phone.state = stored.stringify()

        // (a) A local edit of a tracked note, based on the revision the server has; (b) new untracked local files.
        val edit = "Note 0, edited on the phone\n".encodeToByteArray()
        phone.put("Notes/n0.md", edit, 9_000)
        val mine = "the phone's own note\n".encodeToByteArray()
        phone.put("Notes/Gone.md", mine, 9_000)
        phone.put("Notes/Later.md", mine, 9_000)

        link.beforeStream = null
        gate.complete(Unit)
        val mark = server.callCount()
        val restarted = largeEngine(link, phone, "Phone", directory, largeBytes = 1024L)
        try {
            restarted.start()
            restarted.syncNow("timer")
            restarted.awaitBackground(120_000)
            for ((path, bytes) in large) assertContentEquals(bytes, phone.read(path), path)
            // (a) and (b): kept, uploaded, no conflict copies.
            assertContentEquals(edit, phone.read("Notes/n0.md"))
            assertContentEquals(mine, phone.read("Notes/Gone.md"))
            assertContentEquals(mine, phone.read("Notes/Later.md"))
            assertTrue(restarted.state.value.conflicts.isEmpty(), restarted.state.value.conflicts.toString())
            assertEquals(setOf("Notes/n0.md", "Notes/n1.md", "Notes/n2.md", "Notes/Gone.md", "Notes/Later.md"), phone.files.keys.filter { !it.startsWith("Docs/") }.toSet())
            // (c) Only the large files still waiting were downloaded, each once; nothing already tracked.
            val downloads = server.callsSince(mark).filter { it.method == "GET" && it.fileId != null }
            assertEquals(240 - before, downloads.size, downloads.toString())
            assertEquals(downloads.size, downloads.map { it.fileId }.toSet().size, "each once")
            val after = parseJson(phone.state!!) as JsonValue.Obj
            assertTrue(after.array("skipped")!!.items.isEmpty(), "nothing stays on the skip list")
            assertTrue(after.array("largeWaiting")!!.items.isEmpty(), "nothing waits any more")
            assertTrue(after.bool("largeRescan") != true, "the rescan ran once and is done")
            tabletEngine.syncNow()
            assertContentEquals(edit, tablet.read("Notes/n0.md"), "the edit went up as usual")
            assertContentEquals(mine, tablet.read("Notes/Gone.md"))
        } finally {
            restarted.close()
            tabletEngine.close()
            directory.deleteRecursively()
        }
    }

    @Test
    fun anInterruptedLargeDownloadContinuesWhereItStopped() = runBlocking {
        val server = MemorySyncServer()
        val pdf = syntheticPdf(700_000, 5)
        seedLargeFiles(server, mapOf("Docs/Big.pdf" to pdf))
        val link = PhoneLink(server, memoryBudget = 100_000)
        link.cutAfter = 300_000
        val phone = MemoryHost("phone").apply { streaming = true }
        val directory = kotlin.io.path.createTempDirectory("sync-large").toFile()
        val engine = largeEngine(link, phone, "Phone", directory)
        try {
            engine.loginAndSettle("ada@example.com", "correct horse")
            engine.awaitBackgroundDownloads(20_000)
            assertFalse(phone.files.containsKey("Docs/Big.pdf"), "a cut-off download never reaches the vault")
            assertTrue(directory.listFiles().orEmpty().any { it.name.endsWith(".part") && it.length() == 300_000L }, "what arrived is kept")
            link.cutAfter = Long.MAX_VALUE
            engine.syncNow("manual")
            engine.awaitBackground()
            assertContentEquals(pdf, phone.read("Docs/Big.pdf"))
            assertEquals("bytes=300000-", link.ranges.lastOrNull(), "continued with a range")
            assertEquals(pdf.size + SYNC_ENCRYPTION_OVERHEAD_BYTES, link.streamBytes.get(), "the first 300 kB are not downloaded twice")
        } finally {
            engine.close()
            directory.deleteRecursively()
        }
    }

    /**
     * Review of #1957: a vault write that failed (the SAF vault ran out of memory) came after the part was deleted,
     * so every retry downloaded the whole file again. The checked part now stays until the vault holds the file.
     */
    @Test
    fun aFailedVaultWriteIsTriedAgainFromTheKeptDownload() = runBlocking {
        val server = MemorySyncServer()
        val pdf = syntheticPdf(600_000, 31)
        seedLargeFiles(server, mapOf("Docs/Big.pdf" to pdf))
        val link = PhoneLink(server, memoryBudget = 100_000)
        val phone = MemoryHost("phone").apply { streaming = true; failVerifiedWrites = 2 }
        val directory = kotlin.io.path.createTempDirectory("sync-large").toFile()
        val engine = largeEngine(link, phone, "Phone", directory)
        try {
            engine.loginAndSettle("ada@example.com", "correct horse")
            engine.awaitBackgroundDownloads(20_000)
            assertFalse(phone.files.containsKey("Docs/Big.pdf"))
            assertTrue(directory.listFiles().orEmpty().any { it.name.endsWith(".part") && it.length() == pdf.size + SYNC_ENCRYPTION_OVERHEAD_BYTES })
            repeat(2) {
                engine.syncNow("manual")
                engine.awaitBackgroundDownloads(20_000)
            }
            assertContentEquals(pdf, phone.read("Docs/Big.pdf"))
            assertEquals(3, phone.verifiedWrites.get())
            assertEquals(1, link.streamed.get(), "downloaded once, written from the kept part twice more")
            assertEquals(pdf.size + SYNC_ENCRYPTION_OVERHEAD_BYTES, link.streamBytes.get())
            assertTrue(directory.listFiles().orEmpty().isEmpty(), "the part goes once the file is in place")
        } finally {
            engine.close()
            directory.deleteRecursively()
        }
    }

    /**
     * Review of #1963: the SAF write of a large download killed between its two renames (target -> backup, staging ->
     * target). The next cycle's scan renames the backup back before the push looks at the folder, so the file is never
     * taken for a local delete; the download then completes normally.
     */
    @Test
    fun aDownloadKilledBetweenItsRenamesIsPutBackBeforeTheNextScan() = runBlocking {
        val server = MemorySyncServer()
        val tablet = MemoryHost("tablet").apply { streaming = true }
        val tabletEngine = engine(SyncApi(server), tablet, "Tablet")
        val link = PhoneLink(server, memoryBudget = 100_000)
        val memory = MemoryHost("phone").apply { streaming = true }
        val swaps = kotlin.io.path.createTempDirectory("sync-swaps").toFile()
        val phone = StagedHost(memory, swaps)
        val directory = kotlin.io.path.createTempDirectory("sync-large").toFile()
        val engine = SyncEngine(
            SyncApi(link),
            SyncEngineOptions(platform = "android", deviceName = { "Tablet SAF" }, automatic = { false }, downloadDirectory = { directory }, largeDownloadBytes = 64 * 1024L),
        ).also { it.attach(phone) }
        try {
            tabletEngine.registerAndSettle("ada@example.com", "correct horse")
            val first = syntheticPdf(300_000, 41)
            tablet.put("Docs/Big.pdf", first, 1_000)
            tabletEngine.syncNow()
            engine.loginAndSettle("ada@example.com", "correct horse")
            engine.awaitBackground()
            assertContentEquals(first, memory.read("Docs/Big.pdf"))
            val second = syntheticPdf(320_000, 42)
            tablet.put("Docs/Big.pdf", second, 2_000)
            tabletEngine.syncNow()

            // The process died between the renames of a write: the target is missing, its backup and a staging document stay.
            phone.simulateKillBetweenRenames("Docs/Big.pdf", ByteArray(1234))
            assertFalse(memory.files.containsKey("Docs/Big.pdf"))
            val gate = kotlinx.coroutines.CompletableDeferred<Unit>()
            link.beforeStream = { gate.await() }
            val mark = server.callCount()
            engine.syncNow("timer")
            assertContentEquals(first, memory.read("Docs/Big.pdf"), "the previous file is back, byte for byte")
            assertTrue(server.callsSince(mark).none { it.method == "DELETE" }, "no delete is pushed: ${server.callsSince(mark)}")
            assertTrue(server.callsSince(mark).none { it.method == "PUT" || it.method == "POST" }, "nothing is uploaded")
            assertEquals(listOf("Docs/Big.pdf"), memory.files.keys.filter { it.startsWith("Docs/") }, "no staging or backup stays")
            assertTrue(phone.swaps.pending().isEmpty())
            assertTrue(phone.settled > 0, "settled first thing in the cycle, before the pull and the scan")

            gate.complete(Unit)
            engine.awaitBackground()
            assertContentEquals(second, memory.read("Docs/Big.pdf"), "the download then completes normally")
            assertEquals(listOf("Docs/Big.pdf"), memory.files.keys.filter { it.startsWith("Docs/") })
            tabletEngine.syncNow()
            assertContentEquals(second, tablet.read("Docs/Big.pdf"), "the server still has the file")
        } finally {
            tabletEngine.close()
            engine.close()
            directory.deleteRecursively()
            swaps.deleteRecursively()
        }
    }

    @Test
    fun downloadPartsOfFilesNoLongerWaitingAreSweptEachCycle() = runBlocking {
        val server = MemorySyncServer()
        seedLargeFiles(server, emptyMap())
        val link = PhoneLink(server, memoryBudget = 100_000)
        val phone = MemoryHost("phone").apply { streaming = true }
        val directory = kotlin.io.path.createTempDirectory("sync-large").toFile()
        val orphan = java.io.File(directory, "ab".repeat(32) + ".7.part").apply { writeBytes(ByteArray(10_000)) }
        val record = java.io.File(directory, "ab".repeat(32) + ".7.done").apply { writeText("7") }
        val engine = largeEngine(link, phone, "Phone", directory)
        try {
            engine.loginAndSettle("ada@example.com", "correct horse")
            engine.syncNow("timer")
            assertFalse(orphan.exists())
            assertFalse(record.exists())
        } finally {
            engine.close()
            directory.deleteRecursively()
        }
    }

    @Test
    fun aServerWithoutRangesStartsTheLargeDownloadOver() = runBlocking {
        val server = MemorySyncServer()
        server.ranges = false
        val pdf = syntheticPdf(500_000, 6)
        seedLargeFiles(server, mapOf("Docs/Big.pdf" to pdf))
        val link = PhoneLink(server, memoryBudget = 100_000)
        link.cutAfter = 200_000
        val phone = MemoryHost("phone").apply { streaming = true }
        val directory = kotlin.io.path.createTempDirectory("sync-large").toFile()
        val engine = largeEngine(link, phone, "Phone", directory)
        try {
            engine.loginAndSettle("ada@example.com", "correct horse")
            engine.awaitBackgroundDownloads(20_000)
            link.cutAfter = Long.MAX_VALUE
            engine.syncNow("manual")
            engine.awaitBackground()
            assertContentEquals(pdf, phone.read("Docs/Big.pdf"))
        } finally {
            engine.close()
            directory.deleteRecursively()
        }
    }

    @Test
    fun aDamagedLargeDownloadNeverReplacesTheFileAndWaitsBeforeTheNextTry() = runBlocking {
        val server = MemorySyncServer()
        val tablet = MemoryHost("tablet").apply { streaming = true }
        val tabletEngine = engine(SyncApi(server), tablet, "Tablet")
        val link = PhoneLink(server, memoryBudget = 100_000)
        val phone = MemoryHost("phone").apply { streaming = true }
        val directory = kotlin.io.path.createTempDirectory("sync-large").toFile()
        val engine = largeEngine(link, phone, "Phone", directory)
        try {
            tabletEngine.registerAndSettle("ada@example.com", "correct horse")
            val first = syntheticPdf(200_000, 7)
            tablet.put("Docs/Big.pdf", first, 1_000)
            tabletEngine.syncNow()
            engine.loginAndSettle("ada@example.com", "correct horse")
            engine.awaitBackground()
            assertContentEquals(first, phone.read("Docs/Big.pdf"))
            val second = syntheticPdf(260_000, 8)
            tablet.put("Docs/Big.pdf", second, 2_000)
            tabletEngine.syncNow()
            server.damagedIds = server.callsSince(0).mapNotNull { it.fileId }.toSet()
            engine.syncNow("timer")
            engine.awaitBackgroundDownloads(20_000)
            assertContentEquals(first, phone.read("Docs/Big.pdf"), "the damaged download never replaced the good file")
            val tries = link.streamed.get()
            repeat(3) { engine.syncNow("timer"); engine.awaitBackgroundDownloads(20_000) }
            assertEquals(tries, link.streamed.get(), "it waits before it is tried again")
            server.damagedIds = emptySet()
            engine.syncNow("manual")
            engine.awaitBackground()
            assertContentEquals(second, phone.read("Docs/Big.pdf"))
        } finally {
            tabletEngine.close()
            engine.close()
            directory.deleteRecursively()
        }
    }

    @Test
    fun aLargeFileChangedOnBothDevicesKeepsBothCopies() = runBlocking {
        val server = MemorySyncServer()
        val tablet = MemoryHost("tablet").apply { streaming = true }
        val tabletEngine = engine(SyncApi(server), tablet, "Tablet")
        // The budget fits the file here, so the in-memory path settles the clash as before.
        val link = PhoneLink(server, memoryBudget = 10_000_000)
        val phone = MemoryHost("phone").apply { streaming = true }
        val directory = kotlin.io.path.createTempDirectory("sync-large").toFile()
        val engine = largeEngine(link, phone, "Phone", directory)
        try {
            tabletEngine.registerAndSettle("ada@example.com", "correct horse")
            tablet.put("Docs/Big.pdf", syntheticPdf(200_000, 9), 1_000)
            tabletEngine.syncNow()
            engine.loginAndSettle("ada@example.com", "correct horse")
            engine.awaitBackground()
            val tabletVersion = syntheticPdf(210_000, 10)
            tablet.put("Docs/Big.pdf", tabletVersion, 2_000)
            tabletEngine.syncNow()
            val phoneVersion = syntheticPdf(220_000, 11)
            phone.put("Docs/Big.pdf", phoneVersion, 3_000)
            engine.syncNow("timer")
            engine.awaitBackgroundDownloads(20_000)
            engine.syncNow("timer")
            engine.awaitBackgroundDownloads(20_000)
            val all = phone.files.filterKeys { it.startsWith("Docs/") }.values.map { it.first }
            assertTrue(all.any { it.contentEquals(phoneVersion) }, "the phone's version is kept")
            assertTrue(all.any { it.contentEquals(tabletVersion) }, "the tablet's version arrived")
        } finally {
            tabletEngine.close()
            engine.close()
            directory.deleteRecursively()
        }
    }

    @Test
    fun aLargeFileThePhoneHasAlreadyIsAdoptedWithoutADownload() = runBlocking {
        val server = MemorySyncServer()
        val pdf = syntheticPdf(300_000, 12)
        seedLargeFiles(server, mapOf("Docs/Big.pdf" to pdf))
        val link = PhoneLink(server, memoryBudget = 100_000)
        val phone = MemoryHost("phone").apply { streaming = true }
        phone.put("Docs/Big.pdf", pdf.copyOf(), 4_000)
        val directory = kotlin.io.path.createTempDirectory("sync-large").toFile()
        val engine = largeEngine(link, phone, "Phone", directory)
        try {
            engine.loginAndSettle("ada@example.com", "correct horse")
            engine.awaitBackground()
            assertEquals(0, link.streamed.get())
            val mark = server.callCount()
            engine.syncNow("timer")
            assertTrue(server.callsSince(mark).none { it.fileId != null }, "not uploaded back, not downloaded")
        } finally {
            engine.close()
            directory.deleteRecursively()
        }
    }

    @Test
    fun aLargeFileThatVanishedHereIsRestoredInTheBackground() = runBlocking {
        val server = MemorySyncServer()
        val pdf = syntheticPdf(300_000, 13)
        seedLargeFiles(server, mapOf("Docs/Big.pdf" to pdf))
        val link = PhoneLink(server, memoryBudget = 100_000)
        val phone = MemoryHost("phone").apply { streaming = true }
        val directory = kotlin.io.path.createTempDirectory("sync-large").toFile()
        val engine = largeEngine(link, phone, "Phone", directory)
        try {
            engine.loginAndSettle("ada@example.com", "correct horse")
            engine.awaitBackground()
            synchronized(phone.files) { phone.files.remove("Docs/Big.pdf") }
            engine.syncNow("timer")
            assertEquals(0, link.refused.get(), "the restore does not go through memory")
            engine.awaitBackground()
            assertContentEquals(pdf, phone.read("Docs/Big.pdf"))
        } finally {
            engine.close()
            directory.deleteRecursively()
        }
    }

    /**
     * Before/after of opening the app with three large files on the server (the phone in the server log), scaled
     * down 100x in size with the link scaled to match: 20 notes, files of 1.45, 4.26 and 1.42 MB (145, 426, 142 MB),
     * a 1 MB download budget (the phone's heap/4) and a link of 1.25 MB/s with 30 ms per request. An over-budget
     * download is refused at its headers, but what was in flight (OkHttp's HTTP/2 window, up to 16 MiB, here 160 kB)
     * still crosses the link. Prints the time to "synced" and the large requests per cycle.
     */
    @Test
    fun openingTheAppWithLargeFilesOnTheServerReachesSyncedQuickly() = runBlocking {
        val server = MemorySyncServer()
        val large = mapOf(
            "Docs/Skript.pdf" to syntheticPdf(1_450_000, 21),
            "Docs/Aufnahme.pdf" to syntheticPdf(4_260_000, 22),
            "Docs/Buch.pdf" to syntheticPdf(1_420_000, 23),
        )
        seedLargeFiles(server, large, notes = 20)
        val link = PhoneLink(server, memoryBudget = 1_000_000, bytesPerMs = 1_250.0, latencyMs = 30, window = 160_000)
        val phone = MemoryHost("phone").apply { streaming = true }
        val directory = kotlin.io.path.createTempDirectory("sync-large").toFile()
        val engine = largeEngine(link, phone, "Phone", directory, largeBytes = 80_000)
        try {
            val started = System.nanoTime()
            engine.login("ada@example.com", "correct horse")
            engine.settleInitialCycle()
            val firstSynced = (System.nanoTime() - started) / 1_000_000
            val notesHere = phone.files.keys.count { it.startsWith("Notes/") }
            val cycles = mutableListOf<Long>()
            val largeRequests = mutableListOf<Int>()
            repeat(3) {
                val before = link.largeRequests.get()
                val at = System.nanoTime()
                engine.syncNow("resume")
                cycles += (System.nanoTime() - at) / 1_000_000
                largeRequests += link.largeRequests.get() - before
            }
            engine.awaitBackground()
            val allHere = (System.nanoTime() - started) / 1_000_000
            val arrived = large.count { (path, bytes) -> phone.files[path]?.first?.contentEquals(bytes) == true }
            println("SYNC-TIMING first-synced-ms=$firstSynced notes=$notesHere resume-cycles-ms=$cycles large-requests-per-cycle=$largeRequests large-arrived=$arrived/${large.size} all-in-place-ms=$allHere")
            assertEquals(20, notesHere)
            assertEquals(listOf(0, 0, 0), largeRequests, "no cycle requests a large file")
            assertEquals(large.size, arrived)
        } finally {
            engine.close()
            directory.deleteRecursively()
        }
    }

    /** For the journal of the device: fixed words and numbers, and the name of a note only in [SyncEvent.path]. */
    @Test
    fun aListenerHearsFixedWordsAndNeverASentence() = runBlocking {
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val heard = java.util.Collections.synchronizedList(mutableListOf<SyncEvent>())
        val engineA = engine(SyncApi(server), hostA, "Tablet A")
        val engineB = SyncEngine(SyncApi(server), SyncEngineOptions(platform = "android", deviceName = { "Tablet B" }, automatic = { true }, onEvent = { heard += it }))
        engineB.attach(hostB)
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Notes/Secret plan.md", "Hello from A\n".encodeToByteArray(), 1_000)
            engineA.syncNow()
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            hostA.put("Notes/Secret plan.md", "Hello from A revised\n".encodeToByteArray(), 2_000)
            hostB.put("Notes/Secret plan.md", "Hello from B\n".encodeToByteArray(), 3_000)
            engineA.syncNow()
            engineB.syncNow()
            server.failTransport = true
            engineB.syncNow()
            server.failTransport = false

            val events = heard.toList()
            val words = events.map { it.word }
            assertTrue("signed-in" in words, "$words")
            assertTrue("round" in words, "$words")
            assertTrue("offline" in words, "$words")
            val conflict = events.first { it.word == "conflict" }
            assertEquals("Notes/Secret plan.md", conflict.path)
            assertEquals("warn", conflict.level)
            assertTrue(events.any { it.word == "round" && it.numbers["conflicts"] == 1 && it.ms != null }, "$events")
            for (event in events) {
                val written = listOfNotNull(event.level, event.word, event.code) + event.numbers.keys
                assertTrue(written.all { Regex("[A-Za-z0-9_-]{1,64}").matches(it) }, "only words: $written")
                assertTrue(written.none { it.contains("ada") || it.contains("Secret") || it.contains("Tablet") }, "no name: $written")
            }
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    /** Kanti+ and every other user of the engine that sets no listener gets the same sync, and a broken one harms nobody. */
    @Test
    fun aListenerThatThrowsChangesNothingAboutTheSync() = runBlocking {
        assertNull(SyncEngineOptions(platform = "android", deviceName = { "Tablet" }, automatic = { true }).onEvent)
        val server = MemorySyncServer()
        val hostA = MemoryHost("vault-a")
        val hostB = MemoryHost("vault-b")
        val engineA = SyncEngine(SyncApi(server), SyncEngineOptions(platform = "android", deviceName = { "Tablet A" }, automatic = { true }, onEvent = { error("the journal is broken") }))
        engineA.attach(hostA)
        val engineB = engine(SyncApi(server), hostB, "Tablet B")
        try {
            engineA.registerAndSettle("ada@example.com", "correct horse")
            hostA.put("Notes/Hello.md", "Hello\n".encodeToByteArray(), 1_000)
            engineA.syncNow()
            assertEquals(SyncStatus.IDLE, engineA.state.value.status)
            assertNull(engineA.state.value.error)
            engineB.loginAndSettle("ada@example.com", "correct horse")
            engineB.syncNow()
            assertEquals("Hello\n", hostB.read("Notes/Hello.md").decodeToString())
        } finally {
            engineA.close()
            engineB.close()
        }
    }

    private fun engine(api: SyncApi, host: SyncHost, name: String): SyncEngine {
        val engine = SyncEngine(api, SyncEngineOptions(platform = "android", deviceName = { name }, automatic = { true }))
        engine.attach(host)
        return engine
    }
}

/**
 * The phone's line to [server]: a request takes [latencyMs] plus its bytes at [bytesPerMs]. A file download read into
 * memory that is larger than [memoryBudget] is refused when its headers arrive, like `readSyncResponseBody` on a phone
 * (heap/4); what was already in flight ([window] bytes at most) still crosses the line. Streamed downloads
 * ([SyncTransport.executeTo]) have no budget; [cutAfter] cuts one off after that many bytes like a lost connection.
 */
private class PhoneLink(
    private val server: SyncTransport,
    private val memoryBudget: Long,
    private val bytesPerMs: Double = 0.0,
    private val latencyMs: Long = 0,
    private val window: Long = 16L * 1024 * 1024,
) : SyncTransport {
    val refused = java.util.concurrent.atomic.AtomicInteger()
    val streamed = java.util.concurrent.atomic.AtomicInteger()
    val largeRequests = java.util.concurrent.atomic.AtomicInteger()
    val bodyBytes = java.util.concurrent.atomic.AtomicLong()
    val streamBytes = java.util.concurrent.atomic.AtomicLong()
    val ranges: MutableList<String?> = java.util.Collections.synchronizedList(mutableListOf())
    @Volatile var cutAfter: Long = Long.MAX_VALUE
    @Volatile var beforeStream: (suspend () -> Unit)? = null

    private suspend fun cross(bytes: Long) {
        bodyBytes.addAndGet(bytes)
        if (bytesPerMs > 0) delay((bytes / bytesPerMs).toLong())
    }

    private fun isFileGet(request: SyncHttpRequest) = request.method == "GET" && Regex("/files/[0-9a-f]{64}$").containsMatchIn(request.url)

    override suspend fun execute(request: SyncHttpRequest): SyncHttpResponse {
        if (latencyMs > 0) delay(latencyMs)
        val response = server.execute(request)
        if (isFileGet(request) && response.body.size > 64 * 1024) largeRequests.incrementAndGet()
        if (isFileGet(request) && response.status == 200 && response.body.size > memoryBudget) {
            refused.incrementAndGet()
            cross(minOf(response.body.size.toLong(), window))
            throw ch.fasrv.fanotes.famd.SyncDocumentLimitException()
        }
        cross(response.body.size.toLong() + (request.body?.size ?: 0))
        return response
    }

    override suspend fun executeTo(request: SyncHttpRequest, open: (status: Int, headers: Map<String, String>) -> java.io.OutputStream?): SyncHttpResponse {
        if (latencyMs > 0) delay(latencyMs)
        beforeStream?.invoke()
        ranges += request.headers.entries.firstOrNull { it.key.equals("Range", true) }?.value
        val response = server.execute(request)
        if (response.status !in 200..299) return response
        val sink = open(response.status, response.headers) ?: return response
        streamed.incrementAndGet()
        sink.use { out ->
            var at = 0
            while (at < response.body.size) {
                val count = minOf(64 * 1024, response.body.size - at)
                if (at + count > cutAfter) {
                    val rest = (cutAfter - at).toInt().coerceAtLeast(0)
                    out.write(response.body, at, rest)
                    cross(rest.toLong())
                    streamBytes.addAndGet(rest.toLong())
                    throw java.io.IOException("synthetic: connection lost")
                }
                out.write(response.body, at, count)
                cross(count.toLong())
                streamBytes.addAndGet(count.toLong())
                at += count
            }
        }
        return response.copy(body = ByteArray(0))
    }
}

/**
 * The SAF vault's write of a large download ([ch.fasrv.fanotes.vault.writeStaged]: staging document, check, then
 * renames) over [inner]'s files, with its swap journal settled by every scan as `SafVault.walkFiles` does.
 */
private class StagedHost(private val inner: MemoryHost, journal: java.io.File) : SyncHost by inner {
    val swaps = ch.fasrv.fanotes.vault.StagedSwapJournal(journal)

    private inner class Target(private val path: String) : ch.fasrv.fanotes.vault.StagedDocumentTarget {
        private val folder = path.substringBeforeLast('/', "")
        private val name = path.substringAfterLast('/')
        private fun sibling(child: String) = if (folder.isEmpty()) child else "$folder/$child"
        val stagingPath = sibling(ch.fasrv.fanotes.vault.stagedDocumentName(name, true))
        val backupPath = sibling(ch.fasrv.fanotes.vault.stagedDocumentName(name, false))
        private fun has(key: String) = synchronized(inner.files) { key in inner.files }
        private fun move(from: String, to: String): Boolean = synchronized(inner.files) {
            val value = inner.files.remove(from) ?: return false
            inner.files[to] = value
            true
        }

        override fun deleteStaging() { synchronized(inner.files) { inner.files.remove(stagingPath) } }
        override fun openStaging(): java.io.OutputStream = object : java.io.ByteArrayOutputStream() {
            override fun close() {
                super.close()
                inner.put(stagingPath, toByteArray(), 1)
            }
        }
        override fun readStaging(): java.io.InputStream = synchronized(inner.files) { inner.files.getValue(stagingPath).first }.inputStream()
        override fun targetExists() = has(path)
        override fun backupExists() = has(backupPath)
        override fun deleteBackup() {
            check(has(path)) { "a backup whose target is missing was deleted" }
            synchronized(inner.files) { inner.files.remove(backupPath) }
        }
        override fun moveTargetToBackup() = move(path, backupPath)
        override fun restoreBackup() = move(backupPath, path)
        override fun promoteStaging() = move(stagingPath, path)
        override fun swapStarted() = swaps.begin(path)
        override fun swapFinished() = swaps.finish(path)
    }

    fun simulateKillBetweenRenames(path: String, partialStaging: ByteArray) {
        val target = Target(path)
        swaps.begin(path)
        synchronized(inner.files) { inner.files[target.backupPath] = inner.files.remove(path)!! }
        inner.put(target.stagingPath, partialStaging, 1)
    }

    override fun unfinishedWrite(path: String): Boolean = swaps.isPending(path) || inner.unfinishedWrite(path)

    var settled = 0

    override suspend fun settleInterruptedWrites() {
        settled++
        for (path in swaps.pending()) ch.fasrv.fanotes.vault.recoverStaged(Target(path))
    }

    override suspend fun scan(): List<SyncScanEntry> {
        for (path in swaps.pending()) ch.fasrv.fanotes.vault.recoverStaged(Target(path))
        return inner.scan()
    }

    override suspend fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String, mtimeMs: Long): SyncScanEntry {
        check(ch.fasrv.fanotes.vault.writeStaged(Target(path), open, size, sha256) == ch.fasrv.fanotes.vault.StagedWrite.WRITTEN)
        val stored = synchronized(inner.files) { inner.files.getValue(path) }
        return SyncScanEntry(path, stored.first.size.toLong(), stored.second)
    }

    override suspend fun writeVerifiedIfUnchanged(path: String, open: () -> java.io.InputStream, size: Long, sha256: String, mtimeMs: Long, expectedSha256: String?): SyncScanEntry? {
        val now = synchronized(inner.files) { inner.files[path]?.first }?.let { sha256Hex(it) }
        return if (now == expectedSha256) writeVerified(path, open, size, sha256, mtimeMs) else null
    }
}

/** A user-picked (SAF) folder: [MemoryHost] that refuses the names the shared storage would rename. */
private class SafLikeHost : SyncHost {
    private val inner = MemoryHost("saf-files")
    val files get() = inner.files
    override suspend fun vaultId() = "saf"
    override suspend fun scan() = inner.scan()
    override suspend fun read(path: String) = inner.read(path)
    override suspend fun write(path: String, bytes: ByteArray, mtimeMs: Long): SyncScanEntry {
        check(fitsSharedStorageNames(path)) { "the provider would rename $path" }
        return inner.write(path, bytes, mtimeMs)
    }
    override suspend fun remove(path: String) = inner.remove(path)
    override suspend fun readState(vaultId: String) = inner.readState(vaultId)
    override suspend fun writeState(vaultId: String, json: String?) = inner.writeState(vaultId, json)
    override suspend fun readSecrets() = inner.readSecrets()
    override suspend fun writeSecrets(json: String?) = inner.writeSecrets(json)
    override fun holdsName(path: String) = fitsSharedStorageNames(path)
}

private class MemoryHost(private val id: String) : SyncHost {
    val files = linkedMapOf<String, Pair<ByteArray, Long>>()
    val reportedSizes = mutableMapOf<String, Long>()
    /** Paths whose last write was cut off and is not completed yet (SafVault's write journal). */
    val unfinished: MutableSet<String> = java.util.Collections.synchronizedSet(mutableSetOf())
    var failWritesWithOom = false
    var failWritesWithIo = false
    private var secrets: String? = null
    /** The stored sync state; a test rewrites it as an older build left it. */
    var state: String? = null
    val mergeBases = linkedMapOf<String, String>()

    override suspend fun readMergeBase(slot: String): String? = synchronized(mergeBases) { mergeBases[slot] }
    override suspend fun writeMergeBase(slot: String, json: String?) {
        synchronized(mergeBases) { if (json == null) mergeBases.remove(slot) else mergeBases[slot] = json }
    }

    fun put(path: String, bytes: ByteArray, mtime: Long) = synchronized(files) {
        files[path] = bytes to mtime
    }

    /** Serves files as streams, like the apps' hosts: a large file then goes up without being read whole. */
    @Volatile var streaming = false
    override val streams: Boolean get() = streaming
    /** Runs before each stream is opened (a test changes the file between two reads of one upload). */
    @Volatile var beforeOpenStream: ((String) -> Unit)? = null
    override fun openStream(path: String): java.io.InputStream? {
        beforeOpenStream?.invoke(path)
        return synchronized(files) { files[path]?.first }?.inputStream()
    }
    override fun openSource(path: String): ch.fasrv.fanotes.fanote.FanoteSource? =
        synchronized(files) { files[path]?.first }?.let { ch.fasrv.fanotes.fanote.ByteArrayFanoteSource(it) }

    override suspend fun vaultId() = id
    override suspend fun scan() = synchronized(files) {
        files.map { (path, value) -> SyncScanEntry(path, reportedSizes[path] ?: value.first.size.toLong(), value.second) }
    }
    override suspend fun read(path: String) = synchronized(files) {
        files[path]?.first ?: throw NoSuchElementException(path)
    }
    override suspend fun write(path: String, bytes: ByteArray, mtimeMs: Long): SyncScanEntry = synchronized(files) {
        if (failWritesWithOom) throw OutOfMemoryError("synthetic")
        if (failWritesWithIo) throw java.io.IOException("write failed: ENOSPC (No space left on device)")
        files[path] = bytes to mtimeMs
        SyncScanEntry(path, bytes.size.toLong(), mtimeMs)
    }
    override suspend fun remove(path: String) {
        synchronized(files) { files.remove(path) }
    }
    override suspend fun readState(vaultId: String) = state
    override suspend fun writeState(vaultId: String, json: String?) { state = json }
    override suspend fun readSecrets() = secrets
    override suspend fun writeSecrets(json: String?) { secrets = json }
    override fun unfinishedWrite(path: String) = path in unfinished

    /** The next this many large (verified) writes fail like a vault that ran out of memory (SAF before it streamed). */
    @Volatile var failVerifiedWrites = 0
    val verifiedWrites = java.util.concurrent.atomic.AtomicInteger()

    override suspend fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String, mtimeMs: Long): SyncScanEntry {
        verifiedWrites.incrementAndGet()
        if (failVerifiedWrites > 0) {
            failVerifiedWrites -= 1
            throw OutOfMemoryError("synthetic")
        }
        return super.writeVerified(path, open, size, sha256, mtimeMs)
    }
}

/**
 * In-memory stand-in for `fanotes-site/sync-api.mjs`: revisions, If-Match and tombstones.
 * The auth key is compared directly; the real server scrypts it again, which does not change the client.
 */
private class MemorySyncServer : SyncTransport {
    /** Makes prelogin report this iteration count (a server that lowers the key derivation). */
    @Volatile var preloginIterations: Int? = null

    /** Makes the password-change endpoint answer 503 (the key-derivation upgrade must then change nothing). */
    @Volatile var failPassword = false
    @Volatile var passwordRequests = 0
    /** Per password change: did it ask to keep the other sessions? Without that they end, as on the real server. */
    val keptSessions = mutableListOf<Boolean>()

    private val accounts = linkedMapOf<String, Account>()
    private val sessions = linkedMapOf<String, String>()
    private val calls = mutableListOf<Call>()

    /** A server from before `reason` and `X-FaNotes-Rejected`: the 409 carries only the entry. */
    @Volatile var legacyConflicts = false

    /** The size guard refuses every PUT over a live entry, as for a blank or collapsed body. */
    @Volatile var refuseOverwrites = false

    /** As sync-api.mjs: a short body over a deleted name is judged against the version that was deleted, before the revision is. */
    @Volatile var guardTombstones = false

    /** `/changes` leaves these files out but still moves `nextSince` past them, as for a lost entry. */
    @Volatile var hiddenIds: Set<String> = emptySet()

    /** Downloads of these files arrive with one flipped byte, so the blob fails its checksum. */
    @Volatile var damagedIds: Set<String> = emptySet()

    data class Call(val method: String, val fileId: String?, val ifMatch: String?, val status: Int)

    fun callCount() = synchronized(this) { calls.size }

    fun callCount(filter: (Call) -> Boolean) = synchronized(this) { calls.count(filter) }

    fun callsSince(mark: Int) = synchronized(this) { calls.drop(mark) }

    /** Runs before each request; a test suspends in here to hold a cycle mid-flight. */
    @Volatile var beforeRequest: (suspend () -> Unit)? = null

    /** Like [beforeRequest] but sees the request, so a test can hold or gate one kind of call without wall-clock sleeps. */
    @Volatile var beforeRequestWith: (suspend (SyncHttpRequest) -> Unit)? = null

    /** The next [times] requests (all when negative) answer [status], as an edge or origin failure. */
    fun failWith(status: Int, times: Int = -1) = synchronized(this) { failStatus = status; failTimes = times }

    private var failStatus = 0
    private var failTimes = 0

    /** Every request fails like a lost connection. */
    @Volatile var failTransport = false

    /** A canned answer instead of the server's (null: the server handles the request). Not recorded as a call. */
    @Volatile var answerWith: (SyncHttpRequest) -> SyncHttpResponse? = { null }

    /** The account's `.fanote` state in `GET /account` (`formats.fanote.state`); null: `/account` answers 404. */
    @Volatile var fanoteFormat: String? = null

    override suspend fun execute(request: SyncHttpRequest): SyncHttpResponse {
        beforeRequest?.invoke()
        beforeRequestWith?.invoke(request)
        if (failTransport) throw java.io.IOException("synthetic transport failure")
        synchronized(this) {
            if (failStatus != 0 && failTimes != 0) {
                if (failTimes > 0) failTimes -= 1
                return json(failStatus, """{"error":"synthetic"}""")
            }
        }
        answerWith(request)?.let { return it }
        if ((request.body?.size ?: 0) > proxyLimit) {
            // Cloudflare in front of fanotes.fasrv.ch: its own HTML page, before the server sees anything.
            return SyncHttpResponse(
                413,
                mapOf("content-type" to "text/html"),
                "<html><head><title>413 Request Entity Too Large</title></head><body><center><h1>413 Request Entity Too Large</h1></center><hr><center>cloudflare</center></body></html>".toByteArray(),
            )
        }
        val response = handle(transit(request))
        if (loseAnswer(request)) throw java.io.IOException("synthetic: the answer was lost on the way back")
        return response
    }

    /** `GET /limits`; null answers 404 like a server from before the chunked upload (everything goes by PUT). */
    @Volatile var limitsJson: String? = null

    /** False: a server from before the chunked upload (its routes answer 404). */
    @Volatile var uploadRoutes = true

    /** Request bodies above this many bytes get Cloudflare's HTML 413. */
    @Volatile var proxyLimit: Int = Int.MAX_VALUE

    /** The request was handled, but its answer never arrives (a dropped connection). */
    @Volatile var loseAnswer: (SyncHttpRequest) -> Boolean = { false }

    /** What arrives at the server (a test damages a chunk on the way). */
    @Volatile var transit: (SyncHttpRequest) -> SyncHttpRequest = { it }

    private class Upload(
        val id: String,
        val token: String,
        val fileId: String,
        val size: Long,
        val sha256: String,
        val base: Long,
        val meta: String?,
        val blank: Boolean?,
        val clear: Boolean,
        val body: java.io.ByteArrayOutputStream = java.io.ByteArrayOutputStream(),
    )

    private val uploads = linkedMapOf<String, Upload>()
    private val finishedUploads = linkedMapOf<String, Upload>()

    fun openUploads(): Int = synchronized(this) { uploads.size }

    /** The live (newest, not deleted) blob of a file, by its id. */
    fun blobOf(fileId: String): ByteArray? = synchronized(this) { accounts.values.firstNotNullOfOrNull { it.files[fileId] }?.takeIf { !it.deleted }?.blob }

    private fun uploadJson(upload: Upload) =
        """{"uploadId":"${upload.id}","fileId":"${upload.fileId}","offset":${upload.body.size()},"size":${upload.size},"chunkBytes":700,"maxChunkBytes":4000,"expiresAt":"2099-01-01T00:00:00.000Z"}"""

    private fun ownUpload(request: SyncHttpRequest, fileId: String, uploadId: String): Upload? {
        val token = header(request, "Authorization")?.removePrefix("Bearer ")?.trim()
        return uploads[uploadId]?.takeIf { it.fileId == fileId && it.token == token }
    }

    private fun uploadRoute(account: Account, path: String, request: SyncHttpRequest): SyncHttpResponse? {
        val create = Regex("^/files/([0-9a-f]+)/uploads$").find(path)
        if (create != null && request.method == "POST") {
            val fileId = create.groupValues[1]
            val base = header(request, "If-Match")?.trim('"')?.toLongOrNull() ?: return json(400, """{"error":"if-match"}""")
            val sha = header(request, "X-FaNotes-Sha256") ?: return json(400, """{"error":"sha"}""")
            val size = (parseJson(request.body!!.decodeToString()) as JsonValue.Obj).double("size")!!.toLong()
            if (size < 28) return json(400, """{"error":"size"}""")
            val blank = when (header(request, "X-FaNotes-Blank")) { "1" -> true; "0" -> false; else -> null }
            val upload = Upload(
                UUID.randomUUID().toString().replace("-", ""),
                header(request, "Authorization")!!.removePrefix("Bearer ").trim(),
                fileId, size, sha, base, header(request, "X-FaNotes-Meta"), blank, header(request, "X-FaNotes-Clear") == "1",
            )
            uploads[upload.id] = upload
            return json(201, uploadJson(upload))
        }
        val complete = Regex("^/files/([0-9a-f]+)/uploads/([0-9a-f]+)/complete$").find(path)
        if (complete != null && request.method == "POST") {
            val (fileId, uploadId) = complete.destructured
            val current = account.files[fileId]
            finishedUploads[uploadId]?.let { done ->
                // A repeated complete (its answer was lost): the same answers a PUT of these bytes would get now.
                val ifMatch = header(request, "If-Match")?.trim('"')?.toLongOrNull()
                if (current != null && ifMatch == current.revision && current.sha256 == done.sha256) return json(200, """{"revision":${current.revision},"tableRevision":${account.revision},"uploadId":"$uploadId"}""")
                return conflict(current, fileId, "stale")
            }
            val upload = ownUpload(request, fileId, uploadId) ?: return json(404, """{"error":"upload"}""")
            if (upload.body.size().toLong() != upload.size) return json(409, """{"error":"incomplete","reason":"incomplete","offset":${upload.body.size()},"size":${upload.size}}""")
            val body = upload.body.toByteArray()
            if (sha256Hex(body) != upload.sha256) return json(400, """{"error":"checksum"}""")
            // The base revision and flags stored at create win.
            if ((current?.revision ?: 0L) != upload.base) return conflict(current, fileId, "stale")
            val refused = refuseOverwrites && !upload.clear && current != null && !current.deleted
            if (refused || rejectsBlank(current, body.size, upload.blank, upload.clear)) {
                uploads.remove(uploadId)
                return conflict(current, fileId, "guard")
            }
            account.revision += 1
            account.files[fileId] = FileEntry(fileId, account.revision, false, body.size.toLong(), upload.sha256, header(request, "X-FaNotes-Meta") ?: upload.meta, body)
            uploads.remove(uploadId)
            finishedUploads[uploadId] = upload
            return json(200, """{"revision":${account.revision},"tableRevision":${account.revision},"uploadId":"$uploadId"}""")
        }
        val one = Regex("^/files/([0-9a-f]+)/uploads/([0-9a-f]+)$").find(path) ?: return null
        val (fileId, uploadId) = one.destructured
        val upload = ownUpload(request, fileId, uploadId) ?: return json(404, """{"error":"upload"}""")
        return when (request.method) {
            "GET" -> json(200, uploadJson(upload))
            "DELETE" -> {
                uploads.remove(uploadId)
                SyncHttpResponse(204, emptyMap(), ByteArray(0))
            }
            "PATCH" -> {
                val offset = header(request, "Upload-Offset")?.toLongOrNull() ?: return json(400, """{"error":"offset"}""")
                val chunk = request.body ?: ByteArray(0)
                val declared = header(request, "X-FaNotes-Chunk-Sha256")
                if (declared != null && declared != sha256Hex(chunk)) return json(400, """{"error":"chunk","reason":"chunk-hash"}""")
                val stored = upload.body.size().toLong()
                if (offset != stored) {
                    val stored = upload.body.toByteArray()
                    val resend = offset < stored.size && offset + chunk.size <= stored.size &&
                        chunk.contentEquals(stored.copyOfRange(offset.toInt(), offset.toInt() + chunk.size))
                    if (resend) return json(200, uploadJson(upload))
                    return json(409, """{"error":"offset","reason":"offset","offset":${stored.size},"size":${upload.size}}""")
                }
                if (stored + chunk.size > upload.size) return json(400, """{"error":"past the end"}""")
                upload.body.write(chunk)
                SyncHttpResponse(200, mapOf("content-type" to "application/json", "Upload-Offset" to upload.body.size().toString()), uploadJson(upload).toByteArray())
            }
            else -> json(405, """{"error":"method"}""")
        }
    }

    private fun handle(request: SyncHttpRequest): SyncHttpResponse = synchronized(this) {
        val path = request.url.substringAfter("/api/v1/sync")
        val response = route(path, request)
        calls += Call(
            request.method,
            path.takeIf { it.startsWith("/files/") }?.removePrefix("/files/"),
            header(request, "If-Match"),
            response.status,
        )
        response
    }

    private fun route(path: String, request: SyncHttpRequest): SyncHttpResponse {
        val account = accountFor(request)
        return try {
            if (path.contains("/uploads") && account != null) {
                if (!uploadRoutes) return json(404, """{"error":"not found"}""")
                uploadRoute(account, path, request)?.let { return it }
            }
            when {
                path == "/prelogin" && request.method == "POST" -> prelogin(request)
                path == "/register" && request.method == "POST" -> register(request)
                path == "/login" && request.method == "POST" -> login(request)
                path == "/password" && request.method == "POST" -> changePassword(requireNotNull(account), request)
                path == "/account" && request.method == "DELETE" -> deleteAccount(requireNotNull(account), request)
                path == "/changes" || path.startsWith("/changes?") -> {
                    val since = path.substringAfter("since=", "0").toLong()
                    changes(requireNotNull(account), since)
                }
                path == "/limits" && request.method == "GET" -> limitsJson?.let { json(200, it) } ?: json(404, """{"error":"not found"}""")
                path == "/account" && request.method == "GET" && fanoteFormat != null ->
                    json(200, """{"accountId":"${requireNotNull(account).id}","email":"${account.email}","revision":${account.revision},"usage":{"files":0,"bytes":0,"quotaBytes":0},"devices":[],"formats":{"fanote":{"state":"$fanoteFormat"}}}""")
                path.startsWith("/files/") && request.method == "GET" -> download(requireNotNull(account), path.removePrefix("/files/"), request)
                path.startsWith("/files/") && request.method == "PUT" -> upload(requireNotNull(account), path.removePrefix("/files/"), request)
                path.startsWith("/files/") && request.method == "DELETE" -> remove(requireNotNull(account), path.removePrefix("/files/"), request)
                else -> json(404, """{"error":"not found"}""")
            }
        } catch (error: Exception) {
            json(500, """{"error":${ch.fasrv.fanotes.json.escapeJson(error.message ?: "error")}}""")
        }
    }

    /** As the real server (`parseIdentifier`): `email` must be an address; `username` names the account otherwise. */
    private fun identifierOf(body: JsonValue.Obj): String? {
        val email = body.string("email")
        if (email != null) {
            if (!email.contains('@')) throw BadRequest("Bitte eine gültige E-Mail-Adresse angeben.")
            return email
        }
        return body.string("username")?.lowercase()
    }

    private class BadRequest(message: String) : Exception(message)

    private fun prelogin(request: SyncHttpRequest): SyncHttpResponse {
        val email = try {
            identifierOf(parseJson(request.body!!.decodeToString()) as JsonValue.Obj)
        } catch (error: BadRequest) {
            return json(400, """{"error":${ch.fasrv.fanotes.json.escapeJson(error.message.orEmpty())}}""")
        }
        val account = accounts.values.firstOrNull { it.email == email }
        val kdf = (account?.kdf ?: SyncKdf(KDF_ALGORITHM, 600_000, "BwcHBwcHBwcHBwcHBwcHBw==")).let { known ->
            preloginIterations?.let { known.copy(iterations = it) } ?: known
        }
        return json(200, """{"kdf":{"algorithm":"${kdf.algorithm}","iterations":${kdf.iterations},"salt":${ch.fasrv.fanotes.json.escapeJson(kdf.salt)}}}""")
    }

    private fun register(request: SyncHttpRequest): SyncHttpResponse {
        val body = parseJson(request.body!!.decodeToString()) as JsonValue.Obj
        val email = body.string("email") ?: error("email")
        if (accounts.values.any { it.email == email }) return json(409, """{"error":"exists"}""")
        val kdf = body.obj("kdf")!!
        val wrap = body.obj("vaultKeyWrap")!!
        val account = Account(
            id = UUID.randomUUID().toString(),
            email = email,
            authKey = body.string("authKey")!!,
            kdf = SyncKdf(kdf.string("algorithm")!!, kdf.double("iterations")!!.toInt(), kdf.string("salt")!!),
            wrap = SyncKeyWrap(wrap.string("iv")!!, wrap.string("data")!!),
        )
        accounts[account.id] = account
        val device = openDevice(account, body.obj("device")?.string("name") ?: "device")
        return json(201, """{"accountId":"${account.id}","deviceId":"${device.id}","token":"${device.token}","expiresAt":"2099-01-01T00:00:00.000Z","revision":0}""")
    }

    private fun changePassword(account: Account, request: SyncHttpRequest): SyncHttpResponse {
        passwordRequests += 1
        if (failPassword) return json(503, """{"error":"down"}""")
        val body = parseJson(request.body!!.decodeToString()) as JsonValue.Obj
        if (body.string("authKey") != account.authKey) return json(401, """{"error":"unauthorized"}""")
        val kdf = body.obj("kdf") ?: return json(400, """{"error":"kdf"}""")
        val wrap = body.obj("vaultKeyWrap") ?: return json(400, """{"error":"wrap"}""")
        account.authKey = body.string("newAuthKey") ?: return json(400, """{"error":"auth"}""")
        account.kdf = SyncKdf(kdf.string("algorithm") ?: "", kdf.double("iterations")?.toInt() ?: 0, kdf.string("salt") ?: "")
        account.wrap = SyncKeyWrap(wrap.string("iv") ?: "", wrap.string("data") ?: "")
        val keep = body.bool("keepSessions") == true
        synchronized(keptSessions) { keptSessions += keep }
        if (!keep) {
            val own = header(request, "Authorization")?.removePrefix("Bearer ")?.trim()
            sessions.entries.removeAll { it.value == account.id && it.key != own }
        }
        return json(200, "{}")
    }

    private fun deleteAccount(account: Account, request: SyncHttpRequest): SyncHttpResponse {
        val body = parseJson(request.body!!.decodeToString()) as JsonValue.Obj
        if (body.string("authKey") != account.authKey) return json(401, """{"error":"unauthorized"}""")
        accounts.remove(account.id)
        sessions.entries.removeAll { it.value == account.id }
        return json(200, "{}")
    }

    private fun login(request: SyncHttpRequest): SyncHttpResponse {
        val body = parseJson(request.body!!.decodeToString()) as JsonValue.Obj
        val email = try {
            identifierOf(body)
        } catch (error: BadRequest) {
            return json(400, """{"error":${ch.fasrv.fanotes.json.escapeJson(error.message.orEmpty())}}""")
        }
        val account = accounts.values.firstOrNull { it.email == email && it.authKey == body.string("authKey") }
            ?: return json(401, """{"error":"unauthorized"}""")
        val device = openDevice(account, body.obj("device")?.string("name") ?: "device")
        return json(200, """{"accountId":"${account.id}","deviceId":"${device.id}","token":"${device.token}","expiresAt":"2099-01-01T00:00:00.000Z","kdf":{"algorithm":"${account.kdf.algorithm}","iterations":${account.kdf.iterations},"salt":${ch.fasrv.fanotes.json.escapeJson(account.kdf.salt)}},"vaultKeyWrap":{"iv":${ch.fasrv.fanotes.json.escapeJson(account.wrap.iv)},"data":${ch.fasrv.fanotes.json.escapeJson(account.wrap.data)}},"revision":${account.revision}}""")
    }

    private fun changes(account: Account, since: Long): SyncHttpResponse {
        val entries = account.files.values.filter { it.revision > since }.sortedBy { it.revision }
        val page = entries.take(500)
        val next = page.lastOrNull()?.revision ?: account.revision
        val body = page.filter { it.id !in hiddenIds }.joinToString(",", prefix = "[", postfix = "]") { entryJson(it).removePrefix("\"entry\":") }
        return json(200, """{"revision":${account.revision},"entries":$body,"more":${entries.size > page.size},"nextSince":$next}""")
    }

    /** False: a server from before `Range` support (every GET answers 200 with the whole blob). */
    @Volatile var ranges = true

    private fun download(account: Account, id: String, request: SyncHttpRequest): SyncHttpResponse {
        val entry = account.files[id] ?: return json(404, """{"error":"missing"}""")
        if (entry.deleted) {
            return SyncHttpResponse(204, mapOf("x-fanotes-revision" to entry.revision.toString(), "x-fanotes-deleted" to "1"), ByteArray(0))
        }
        val headers = mapOf(
            "x-fanotes-revision" to entry.revision.toString(),
            "x-fanotes-meta" to entry.meta.orEmpty(),
            "x-fanotes-sha256" to entry.sha256.orEmpty(),
            "etag" to "\"${entry.revision}\"",
        )
        val blob = if (id in damagedIds) entry.blob.copyOf().also { it[it.size / 2] = (it[it.size / 2].toInt() xor 0x5a).toByte() } else entry.blob
        // `Range: bytes=N-` with a matching `If-Range`, as sync-api.mjs answers it.
        val range = header(request, "Range")?.let { Regex("""bytes=(\d+)-""").matchEntire(it.trim()) }
        val ifRange = header(request, "If-Range")
        if (ranges && range != null && (ifRange == null || ifRange == "\"${entry.revision}\"")) {
            val start = range.groupValues[1].toLong()
            if (start >= blob.size) return SyncHttpResponse(416, headers + ("content-range" to "bytes */${blob.size}"), ByteArray(0))
            return SyncHttpResponse(206, headers + ("content-range" to "bytes $start-${blob.size - 1}/${blob.size}"), blob.copyOfRange(start.toInt(), blob.size))
        }
        return SyncHttpResponse(200, headers, blob)
    }

    private fun upload(account: Account, id: String, request: SyncHttpRequest): SyncHttpResponse {
        val base = header(request, "If-Match")?.trim('"')?.toLongOrNull() ?: return json(428, """{"error":"if-match"}""")
        val current = account.files[id]
        val currentRevision = current?.revision ?: 0L
        if (guardTombstones && current?.deleted == true && current.archived >= 4096L && header(request, "X-FaNotes-Clear") != "1") {
            val size = request.body?.size ?: 0
            if (size <= 1024 || size * 4 < current.archived) return conflict(current, id, "guard")
        }
        if (currentRevision != base) return conflict(current, id, "stale")
        val declared = header(request, "X-FaNotes-Sha256") ?: return json(400, """{"error":"sha"}""")
        val body = request.body ?: ByteArray(0)
        if (sha256Hex(body) != declared) return json(400, """{"error":"checksum"}""")
        val blank = when (header(request, "X-FaNotes-Blank")) {
            "1" -> true
            "0" -> false
            else -> null
        }
        val clear = header(request, "X-FaNotes-Clear") == "1"
        val refused = refuseOverwrites && !clear && current != null && !current.deleted
        if (refused || rejectsBlank(current, body.size, blank, clear)) return conflict(current, id, "guard")
        account.revision += 1
        val entry = FileEntry(id, account.revision, false, body.size.toLong(), declared, header(request, "X-FaNotes-Meta"), body)
        account.files[id] = entry
        return json(200, """{"revision":${entry.revision}}""")
    }

    private fun remove(account: Account, id: String, request: SyncHttpRequest): SyncHttpResponse {
        if (header(request, "X-FaNotes-Delete") != "1") return json(428, """{"error":"explicit"}""")
        val base = header(request, "If-Match")?.trim('"')?.toLongOrNull() ?: return json(428, """{"error":"if-match"}""")
        val current = account.files[id]
        if ((current?.revision ?: 0L) != base) return conflict(current, id, "stale")
        account.revision += 1
        account.files[id] = FileEntry(id, account.revision, true, 0, null, null, ByteArray(0), current?.size ?: 0L)
        return json(200, """{"revision":${account.revision}}""")
    }

    /** Same body as fanotes-site: the current entry, and `reason` plus a header on a guard refusal. */
    private fun conflict(current: FileEntry?, id: String, reason: String): SyncHttpResponse {
        val entry = current ?: FileEntry(id, 0, true, 0, null, null, ByteArray(0))
        val entryBody = entryJson(entry).removePrefix("\"entry\":")
        if (legacyConflicts) return json(409, """{"error":"conflict","entry":$entryBody}""")
        val headers = mutableMapOf("content-type" to "application/json")
        if (reason == "guard") headers["X-FaNotes-Rejected"] = "guard"
        return SyncHttpResponse(409, headers, """{"error":"conflict","reason":"$reason","entry":$entryBody}""".toByteArray(StandardCharsets.UTF_8))
    }

    private fun openDevice(account: Account, name: String): Device {
        val device = Device(UUID.randomUUID().toString(), name, UUID.randomUUID().toString())
        account.devices += device
        sessions[device.token] = account.id
        return device
    }

    private fun accountFor(request: SyncHttpRequest): Account? {
        val token = header(request, "Authorization")?.removePrefix("Bearer ")?.trim() ?: return null
        val id = sessions[token] ?: return null
        return accounts[id]
    }

    private fun entryJson(entry: FileEntry): String {
        val sha = entry.sha256?.let { ch.fasrv.fanotes.json.escapeJson(it) } ?: "null"
        val meta = entry.meta?.let { ch.fasrv.fanotes.json.escapeJson(it) } ?: "null"
        return """"entry":{"id":"${entry.id}","revision":${entry.revision},"deleted":${entry.deleted},"size":${entry.size},"sha256":$sha,"meta":$meta,"updatedAt":null,"deviceId":null}"""
    }

    private fun json(status: Int, body: String) = SyncHttpResponse(status, mapOf("content-type" to "application/json"), body.toByteArray(StandardCharsets.UTF_8))

    private fun header(request: SyncHttpRequest, name: String) =
        request.headers.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value

    /**
     * Same rule as `rejectsBlankOverwrite` in fanotes-site: a blank, empty, or collapsed body does
     * not replace a real note unless the editor cleared it. Short notes are not judged by size.
     */
    private fun rejectsBlank(current: FileEntry?, nextSize: Int, blank: Boolean?, clear: Boolean): Boolean {
        if (clear || current == null || current.deleted || current.size <= 28L) return false
        if (blank == true) return true
        if (nextSize <= 28) return true
        return current.size >= 4096L && (nextSize <= 1024 || nextSize * 4 < current.size)
    }

    private class Account(
        val id: String,
        val email: String,
        var authKey: String,
        var kdf: SyncKdf,
        var wrap: SyncKeyWrap,
        var revision: Long = 0,
        val files: LinkedHashMap<String, FileEntry> = linkedMapOf(),
        val devices: MutableList<Device> = mutableListOf(),
    )

    private class Device(val id: String, val name: String, val token: String)
    private class FileEntry(
        val id: String,
        val revision: Long,
        val deleted: Boolean,
        val size: Long,
        val sha256: String?,
        val meta: String?,
        val blob: ByteArray,
        /** Of a deleted one: how large the last version was. */
        val archived: Long = 0L,
    )
}

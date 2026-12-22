package ch.fasrv.fanotes

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import ch.fasrv.fanotes.recognition.InkModelFile
import ch.fasrv.fanotes.recognition.InkModelManifest
import ch.fasrv.fanotes.recognition.InkModelState
import java.io.File
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.util.concurrent.CopyOnWriteArrayList
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.asResponseBody
import okio.buffer
import okio.source
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The first reading after an app start creates the store: it must wait for the look at the files, not read without the line model. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class InkModelStoreTest {
    private val context = ApplicationProvider.getApplicationContext<Application>()

    private fun store() = InkModelStore(context, CoroutineScope(Dispatchers.Default)).also { it.refresh() }

    @Test
    fun aModelOnTheTabletCountsForTheFirstReading() = runBlocking {
        val manifest = InkModelStore(context, this).manifest
        val directory = File(context.filesDir, "recognition/fanotes-ink").apply { mkdirs() }
        manifest.files.forEach { entry -> RandomAccessFile(File(directory, entry.file), "rw").use { it.setLength(entry.size) } }
        File(directory, "verified.txt").writeText(manifest.files.joinToString("\n") { "${it.file} ${it.size} ${it.sha256}" })
        assertTrue(withTimeout(20_000) { store().installedWhenChecked() })
    }

    @Test
    fun withoutAModelTheReadingDoesNotWaitForOne() = runBlocking {
        File(context.filesDir, "recognition/fanotes-ink").deleteRecursively()
        assertFalse(withTimeout(20_000) { store().installedWhenChecked() })
    }

    // The download that comes by itself, with a small model and no network.

    private val contents = listOf("model.onnx", "de.bin", "en.bin").mapIndexed { at, name -> name to ByteArray(MB) { (it + at).toByte() } }.toMap()
    private val small = contents.map { (name, bytes) ->
        InkModelFile(name, name, bytes.size.toLong(), MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) })
    }.let { InkModelManifest("test", "1", it.first(), it.drop(1)) }
    private val asked = CopyOnWriteArrayList<String>()
    private val directory = File(context.filesDir, "recognition/fanotes-ink")
    private val scope = CoroutineScope(Dispatchers.Default)

    @After
    fun end() = scope.cancel()

    private fun small(freeSpace: () -> Long = { 1L shl 40 }, body: (ByteArray) -> InputStream = { it.inputStream() }) = InkModelStore(
        context, scope, small,
        { chain ->
            val name = chain.request().url.pathSegments.last()
            asked += name
            val source = body(contents.getValue(name)).source().buffer()
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(200).message("OK").body(source.asResponseBody(null, MB.toLong())).build()
        },
        freeSpace, networkLookMs = 20,
    ).also { it.refresh() }

    private suspend fun until(what: String, holds: () -> Boolean) {
        withTimeoutOrNull(20_000) { while (!holds()) delay(5) } ?: throw AssertionError("Not reached: $what; asked for $asked; files ${directory.list()?.toList()}")
    }

    private fun parts() = directory.list().orEmpty().filter { it.endsWith(".part") }

    @Test
    fun withoutRoomForTheNotesNothingIsWritten() = runBlocking {
        var free = 3L * MB + RESERVE - 1
        val store = small({ free })
        val waiting = scope.launch { store.awaitForSearch { true } }
        delay(400)
        assertEquals(emptyList<String>(), asked.toList())
        assertFalse(directory.exists())
        free += 1
        withTimeout(20_000) { waiting.join() }
        assertTrue(store.installed)
        assertEquals(emptyList<String>(), parts())
    }

    @Test
    fun aStorageThatFillsUpEndsTheDownload() = runBlocking {
        var free = 1L shl 40
        val store = small({ free }) { bytes -> Watched(bytes) { free = RESERVE - 1 } }
        scope.launch { store.awaitForSearch { true } }
        until("the first request") { asked.isNotEmpty() }
        until("the end") { store.state.value == InkModelState.Missing && parts().isEmpty() }
        delay(300)
        assertEquals("one try", listOf("model.onnx"), asked.toList())
        assertEquals(emptyList<String>(), directory.list().orEmpty().toList())
    }

    @Test
    fun aFailedDownloadLeavesNothingHalfDone() = runBlocking {
        val store = small { bytes -> Watched(bytes) { throw IOException("write failed: ENOSPC") } }
        scope.launch { store.awaitForSearch { true } }
        until("the failure") { store.state.value is InkModelState.Failed }
        assertEquals(emptyList<String>(), directory.list().orEmpty().toList())
    }

    @Test
    fun aCancelledDownloadLeavesNothingHalfDone() = runBlocking {
        val started = CompletableDeferred<Unit>()
        val store = small { bytes -> Watched(bytes) { started.complete(Unit); Thread.sleep(20) } }
        scope.launch { store.awaitForSearch { true } }
        started.await()
        assertEquals(listOf("model.onnx.part"), parts())
        store.cancel()
        until("the end") { store.state.value == InkModelState.Missing && parts().isEmpty() }
    }

    @Test
    fun whatAnEndedAppLeftBehindGoesAtTheNextStart() = runBlocking {
        directory.mkdirs()
        File(directory, "model.onnx.part").writeBytes(ByteArray(10))
        small().installedWhenChecked()
        assertEquals(emptyList<String>(), parts())
    }

    /** From Wi-Fi to mobile data between two files. */
    @Test
    fun everyFileNeedsAFreeNetwork() = runBlocking {
        var wifi = true
        val store = small { bytes -> Watched(bytes, atEnd = true) { if (asked.size == 1) wifi = false } }
        val waiting = scope.launch { store.awaitForSearch { wifi } }
        until("the first file") { File(directory, "model.onnx").exists() }
        until("the end") { store.state.value == InkModelState.Missing }
        delay(300)
        assertEquals(listOf("model.onnx"), asked.toList())
        wifi = true
        withTimeout(20_000) { waiting.join() }
        assertEquals("the first file is not loaded again", listOf("model.onnx", "de.bin", "en.bin"), asked.toList())
        assertTrue(store.installed)
    }

    /** Tells once half of the bytes ([atEnd]: all of them) were handed out, and at every read from there on. */
    private class Watched(bytes: ByteArray, atEnd: Boolean = false, private val tell: () -> Unit) : FilterInputStream(bytes.inputStream()) {
        private var left = if (atEnd) bytes.size else bytes.size / 4
        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (left <= 0) tell()
            return super.read(b, off, minOf(len, 8 * 1024)).also { if (it > 0) left -= it }
        }
    }

    private companion object {
        const val MB = 1024 * 1024
        const val RESERVE = 300L * 1024 * 1024
    }
}

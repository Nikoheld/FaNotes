package ch.fasrv.fanotes

import android.content.Context
import android.net.ConnectivityManager
import ch.fasrv.fanotes.net.httpsOnly
import ch.fasrv.fanotes.recognition.INK_MODEL_BASE_URL
import ch.fasrv.fanotes.recognition.InkModelFile
import ch.fasrv.fanotes.recognition.InkModelManifest
import ch.fasrv.fanotes.recognition.InkModelState
import ch.fasrv.fanotes.recognition.inkModelFileValid
import ch.fasrv.fanotes.recognition.parseInkModelManifest
import java.io.File
import java.io.IOException
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The desktop ink recognizer's files in app storage (`files/recognition/fanotes-ink/`), downloaded
 * on demand, or by itself when the search needs it ([awaitForSearch]), from the repository commit the
 * APK pins ([INK_MODEL_BASE_URL]) and accepted only when every file matches the size and SHA-256 of
 * the manifest shipped in the APK. Nothing about the writer's ink is sent anywhere; the download is the only network use of recognition.
 */
class InkModelStore(
    context: Context,
    private val scope: CoroutineScope,
    /** For tests: another manifest, another answer to the requests, another size of the storage, no minute between two looks at the network. */
    private val ownManifest: InkModelManifest? = null,
    private val answers: okhttp3.Interceptor? = null,
    private val freeSpace: () -> Long = { context.applicationContext.filesDir.usableSpace },
    private val networkLookMs: Long = 60_000,
) {
    private val appContext = context.applicationContext
    val directory: File = File(appContext.filesDir, "recognition/fanotes-ink")
    private val marker = File(directory, "verified.txt")
    /** The user removed the model or stopped its download: from then on only they start it. */
    private val byHand = File(appContext.filesDir, "recognition/ink-model-by-hand")
    @Volatile private var triedForSearch = false
    /** The user asked for the running download: it needs no free network and no room for the notes beside it. */
    @Volatile private var askedByUser = false
    val manifestText: String by lazy {
        appContext.assets.open("recognition/fanotes-ink-manifest.json").use { it.readBytes().decodeToString() }
    }
    val manifest: InkModelManifest by lazy { ownManifest ?: parseInkModelManifest(manifestText) }
    private val _state = MutableStateFlow<InkModelState>(InkModelState.Missing)
    val state: StateFlow<InkModelState> = _state
    private var job: Job? = null
    private val firstCheck = CompletableDeferred<Unit>()

    /** Cheap check for app start: the digest was verified when the files arrived. */
    fun refresh() {
        scope.launch(Dispatchers.IO) {
            try {
                if (job?.isActive == true) return@launch
                // The app was ended during a download.
                directory.listFiles().orEmpty().filter { it.name.endsWith(PART) }.forEach { it.delete() }
                _state.value = if (installedQuickly()) InkModelState.Installed(manifest.version, manifest.totalBytes) else InkModelState.Missing
            } finally {
                firstCheck.complete(Unit)
            }
        }
    }

    /**
     * [installed] once the check of the app start is through. The first reading after a start creates this store, so
     * asking [installed] right away said "missing" and the page went to the glyph recognizer.
     */
    suspend fun installedWhenChecked(): Boolean {
        firstCheck.await()
        return installed
    }

    val installed: Boolean get() = _state.value is InkModelState.Installed

    fun modelFile(): File? = if (installed) File(directory, manifest.model.file) else null

    /** A file the recognition WebView may read: only the manifest's own files, once verified. */
    fun servedFile(name: String): File? {
        if (!installed) return null
        val entry = manifest.files.firstOrNull { it.file == name } ?: return null
        return File(directory, entry.file).takeIf { it.isFile && it.length() == entry.size }
    }

    private fun markerText() = manifest.files.joinToString("\n") { "${it.file} ${it.size} ${it.sha256}" }

    private fun installedQuickly(): Boolean =
        marker.isFile && marker.readText() == markerText() && manifest.files.all { inkModelFileValid(directory, it, checkDigest = false) }

    /**
     * Returns once the model is here. Handwriting waits to be read for the search: the model comes by itself then, on a
     * network that costs nothing, once per start of the app, and never after the user removed it. The notes lie in the
     * same storage and need room to be saved: it only comes when [RESERVE_BYTES] stay free beside it.
     */
    suspend fun awaitForSearch(unmetered: () -> Boolean = ::onUnmeteredNetwork) {
        firstCheck.await()
        while (!installed) {
            if (!triedForSearch && !byHand.exists() && unmetered() && freeSpace() >= missingBytes() + RESERVE_BYTES) {
                triedForSearch = true
                fetchAll(unmetered)
            }
            withTimeoutOrNull(networkLookMs) { state.first { it is InkModelState.Installed } }
        }
    }

    private fun missingBytes() = manifest.files.filterNot { inkModelFileValid(directory, it, checkDigest = false) }.sumOf { it.size }

    /** The network or the storage no longer allows a download nobody asked for. */
    private class Stopped : IOException()

    /** Asked before every file and every half megabyte of a download that came by itself. */
    private fun checkMayGoOn(unmetered: (() -> Boolean)?) {
        if (unmetered == null || askedByUser) return
        if (!unmetered()) {
            // Mobile data: the rest comes with the next free network.
            triedForSearch = false
            throw Stopped()
        }
        if (freeSpace() < RESERVE_BYTES) throw Stopped()
    }

    private fun onUnmeteredNetwork(): Boolean = runCatching {
        val manager = appContext.getSystemService(ConnectivityManager::class.java)
        manager.activeNetwork != null && !manager.isActiveNetworkMetered
    }.getOrDefault(false)

    fun download() {
        byHand.delete()
        askedByUser = true
        fetchAll(null)
    }

    /** [unmetered]: set for a download that came by itself. */
    private fun fetchAll(unmetered: (() -> Boolean)?) {
        if (job?.isActive == true) return
        askedByUser = unmetered == null
        job = scope.launch(Dispatchers.IO) {
            try {
                directory.mkdirs()
                marker.delete()
                val total = manifest.totalBytes
                var done = 0L
                _state.value = InkModelState.Downloading(0, total)
                for (entry in manifest.files) {
                    if (inkModelFileValid(directory, entry)) {
                        done += entry.size
                        _state.value = InkModelState.Downloading(done, total)
                        continue
                    }
                    checkMayGoOn(unmetered)
                    fetch(entry) { read ->
                        checkMayGoOn(unmetered)
                        _state.value = InkModelState.Downloading(done + read, total)
                    }
                    done += entry.size
                }
                _state.value = InkModelState.Verifying
                if (!manifest.files.all { inkModelFileValid(directory, it) }) throw IOException("Das heruntergeladene Handschriftmodell hat die Integritätsprüfung nicht bestanden.")
                marker.writeText(markerText())
                _state.value = InkModelState.Installed(manifest.version, total)
            } catch (error: kotlinx.coroutines.CancellationException) {
                _state.value = InkModelState.Missing
                throw error
            } catch (_: Stopped) {
                _state.value = InkModelState.Missing
            } catch (error: Exception) {
                val fallback = "Das Handschriftmodell konnte nicht geladen werden."
                _state.value = InkModelState.Failed(ch.fasrv.fanotes.desk.userVisibleFailure(error, fallback) ?: fallback)
            }
        }
    }

    fun cancel() {
        onlyByHand()
        job?.cancel()
    }

    private fun onlyByHand() {
        runCatching { byHand.parentFile?.mkdirs(); byHand.createNewFile() }
    }

    suspend fun remove(onRemoved: () -> Unit = {}) {
        job?.cancel()
        withContext(Dispatchers.IO) {
            onlyByHand()
            directory.deleteRecursively()
        }
        _state.value = InkModelState.Missing
        onRemoved()
    }

    private suspend fun fetch(entry: InkModelFile, progress: (Long) -> Unit) {
        val client = okhttp3.OkHttpClient.Builder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .httpsOnly()
            .apply { answers?.let { addInterceptor(it) } }
            .build()
        val request = okhttp3.Request.Builder().url(INK_MODEL_BASE_URL + entry.file).get().build()
        val part = File(directory, "${entry.file}$PART")
        try {
            receive(client, request, entry, part, progress)
            val target = File(directory, entry.file)
            target.delete()
            if (!part.renameTo(target)) throw IOException("Das Handschriftmodell konnte nicht gespeichert werden.")
        } finally {
            // Nothing half done stays: failed, cancelled or on a full disk.
            part.delete()
        }
    }

    private suspend fun receive(client: okhttp3.OkHttpClient, request: okhttp3.Request, entry: InkModelFile, part: File, progress: (Long) -> Unit) {
        client.newCall(request).execute().use { response ->
            // Like `assertModelDownloadUrl` on the desktop: a redirect must stay on the host we asked.
            if (response.request.url.host != request.url.host || !response.request.url.isHttps) throw IOException("Unsicheres Downloadziel abgelehnt.")
            if (!response.isSuccessful) throw IOException("Das Handschriftmodell ist nicht verfügbar (${response.code}).")
            val body = response.body ?: throw IOException("Das Handschriftmodell ist nicht verfügbar.")
            if (body.contentLength() > 0 && body.contentLength() != entry.size) throw IOException("Das Handschriftmodell ist unvollständig.")
            val digest = MessageDigest.getInstance("SHA-256")
            var read = 0L
            body.byteStream().use { input ->
                part.outputStream().use { output ->
                    val buffer = ByteArray(64 * 1024)
                    var lastReport = 0L
                    while (true) {
                        kotlin.coroutines.coroutineContext.ensureActive()
                        val count = input.read(buffer)
                        if (count < 0) break
                        read += count
                        if (read > entry.size) throw IOException("Das Handschriftmodell ist grösser als erwartet.")
                        digest.update(buffer, 0, count)
                        output.write(buffer, 0, count)
                        if (read - lastReport > 512 * 1024) {
                            lastReport = read
                            progress(read)
                        }
                    }
                }
            }
            val hex = digest.digest().joinToString("") { "%02x".format(it) }
            if (read != entry.size || hex != entry.sha256) throw IOException("Das Handschriftmodell hat die Integritätsprüfung nicht bestanden.")
        }
    }

    private companion object {
        const val RESERVE_BYTES = 300L * 1024 * 1024
        const val PART = ".part"
    }
}

package ch.fasrv.fanotes.sync

import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import ch.fasrv.fanotes.net.httpsOnly
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/**
 * The sync transport of both Android apps (FaNotes and Kanti+). The whole exchange has a deadline in [SyncApi]
 * (60 s plus 1 s per 32 KiB, as on desktop); these timeouts only bound each connect, read and write step.
 *
 * [defaultHeaders] are added unless the request sets the same header itself (Kanti+ sends its UI language).
 */
class OkHttpSyncTransport(
    private val client: OkHttpClient = defaultSyncHttpClient(),
    /** Sent with every request that does not set them itself. No default: an app must say its `Accept-Language`. */
    private val defaultHeaders: () -> Map<String, String>,
) : SyncTransport {
    override suspend fun execute(request: SyncHttpRequest): SyncHttpResponse = run(request, null)

    /** The 2xx body is copied to the stream as it arrives (64 KiB at a time), never held whole. */
    override suspend fun executeTo(request: SyncHttpRequest, open: (status: Int, headers: Map<String, String>) -> java.io.OutputStream?): SyncHttpResponse =
        run(request, open)

    private suspend fun run(request: SyncHttpRequest, open: ((Int, Map<String, String>) -> java.io.OutputStream?)?): SyncHttpResponse = suspendCancellableCoroutine { continuation ->
        val call = client.newCall(buildSyncRequest(request, defaultHeaders()))
        continuation.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (continuation.isActive) continuation.resumeWithException(e)
            }

            override fun onResponse(call: Call, response: Response) {
                // Every outcome resumes the caller. A body that fails half way (a reset connection, a cancelled call,
                // the memory budget) must not leave the cycle, and with it a logout, waiting for good, and must
                // never kill OkHttp's callback thread.
                val result = try {
                    Result.success(readSyncResponse(response, open))
                } catch (error: OutOfMemoryError) {
                    Result.failure(error)
                } catch (error: Exception) {
                    Result.failure(error)
                }
                if (!continuation.isActive) return
                result.fold({ continuation.resume(it) }, { continuation.resumeWithException(it) })
            }
        })
    }
}

fun defaultSyncHttpClient(): OkHttpClient = OkHttpClient.Builder()
    .connectTimeout(20, TimeUnit.SECONDS)
    .readTimeout(60, TimeUnit.SECONDS)
    .writeTimeout(60, TimeUnit.SECONDS)
    .httpsOnly()
    .build()

private val OCTET_STREAM = "application/octet-stream".toMediaType()

/** The bytes in 64 KiB steps, reporting each one once the connection took it. A repeated write starts at zero again. */
private class ProgressBody(private val bytes: ByteArray, private val onSent: (Long) -> Unit) : okhttp3.RequestBody() {
    override fun contentType() = OCTET_STREAM
    override fun contentLength() = bytes.size.toLong()
    override fun writeTo(sink: okio.BufferedSink) {
        var at = 0
        while (at < bytes.size) {
            val step = minOf(64 * 1024, bytes.size - at)
            sink.write(bytes, at, step)
            sink.flush()
            at += step
            onSent(at.toLong())
        }
    }
}

/**
 * Only GET and HEAD go without a body. DELETE carries one: account deletion sends the `authKey` in it, and the
 * server refuses the request without it (desktop fetch sends it the same way).
 */
internal fun buildSyncRequest(request: SyncHttpRequest, defaultHeaders: Map<String, String> = emptyMap()): Request {
    val body = when (request.method) {
        "GET", "HEAD" -> null
        else -> request.body.let { bytes ->
            val sent = request.onSent
            if (bytes == null || bytes.isEmpty() || sent == null) (bytes ?: ByteArray(0)).toRequestBody(OCTET_STREAM) else ProgressBody(bytes, sent)
        }
    }
    val builder = Request.Builder().url(request.url).method(request.method, body)
    request.headers.forEach { (name, value) -> builder.header(name, value) }
    for ((name, value) in defaultHeaders) {
        if (request.headers.keys.none { it.equals(name, ignoreCase = true) }) builder.header(name, value)
    }
    return builder.build()
}

/** Status, headers and the body read under the sync memory budget ([readSyncResponseBody]). Closes the response. */
internal fun readSyncResponse(response: Response, open: ((Int, Map<String, String>) -> java.io.OutputStream?)? = null): SyncHttpResponse = response.use {
    val headers = linkedMapOf<String, String>()
    for (index in 0 until it.headers.size) headers[it.headers.name(index)] = it.headers.value(index)
    val body = it.body
    val sink = if (body != null && it.code in 200..299) open?.invoke(it.code, headers) else null
    if (sink != null) {
        // Streamed: each piece is flushed, so a download cut off half way keeps what arrived (it is continued later).
        sink.use { out ->
            body!!.byteStream().use { input ->
                val buffer = ByteArray(64 * 1024)
                while (true) {
                    val read = input.read(buffer)
                    if (read < 0) break
                    out.write(buffer, 0, read)
                }
                out.flush()
            }
        }
        return@use SyncHttpResponse(it.code, headers, ByteArray(0))
    }
    val bytes = if (body == null) ByteArray(0) else readSyncResponseBody(body.byteStream(), body.contentLength())
    SyncHttpResponse(it.code, headers, bytes)
}

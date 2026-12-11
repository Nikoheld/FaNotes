package ch.fasrv.fanotes.companion

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.LruCache
import ch.fasrv.fanotes.net.httpsOnly
import ch.fasrv.fanotes.schulnetz.portraitThumbUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * Commons thumbnails can take a few seconds when Wikimedia renders them first, so each request gets a generous
 * timeout. The screen shows a spinner meanwhile.
 */
private val portraitClient: OkHttpClient = OkHttpClient.Builder()
    .connectTimeout(8, TimeUnit.SECONDS)
    .readTimeout(12, TimeUnit.SECONDS)
    .callTimeout(20, TimeUnit.SECONDS)
    .followRedirects(false)
    .followSslRedirects(false)
    .httpsOnly()
    .build()

private const val PORTRAIT_CAP = 2_000_000

/** Wikimedia's user-agent policy asks for a client name and a way to reach the operator. */
private const val PORTRAIT_USER_AGENT = "KantiPlus/1.0 (https://fasrv.ch) celebrity-portrait"

/** Hosts a portrait may come from. Wikimedia serves thumbnails from thumb.wikimedia.org since 2026. */
internal val PORTRAIT_HOSTS = setOf("commons.wikimedia.org", "upload.wikimedia.org", "thumb.wikimedia.org")

/** The last few decoded portraits, so the reveal step and a second look need no network. */
private val portraitCache = object : LruCache<String, Bitmap>(12 * 1024 * 1024) {
    override fun sizeOf(key: String, value: Bitmap): Int = value.allocationByteCount
}

/**
 * Loads one Commons portrait. The thumbnail is asked for directly (one request); when that fails, the Commons
 * FilePath redirect is followed instead. Redirects may land only on https Wikimedia hosts in [PORTRAIT_HOSTS].
 * A failure returns null so the caller can retry or pick another person of the same age, never a different
 * picture. [maxEdge] keeps the decoded bitmap small enough for a notification.
 */
fun fetchCelebrityPortrait(pageUrl: String, maxEdge: Int = 960): Bitmap? {
    if (!pageUrl.startsWith("https://commons.wikimedia.org/wiki/Special:FilePath/")) return null
    val edge = maxEdge.coerceIn(64, 960)
    val key = "$edge|$pageUrl"
    synchronized(portraitCache) { portraitCache.get(key) }?.let { return it }
    val file = pageUrl.toHttpUrlOrNull()?.pathSegments?.lastOrNull().orEmpty()
    // Wikimedia's standard thumbnail widths; others are rate-limited.
    val thumb = portraitThumbUrl(file, if (edge <= 500) 500 else 960)
    val candidates = listOfNotNull(thumb, pageUrl)
    for (url in candidates) {
        val bitmap = attempt { loadPortrait(url, edge) } ?: continue
        synchronized(portraitCache) { portraitCache.put(key, bitmap) }
        return bitmap
    }
    return null
}

/** One try, and one more after a short pause when the network or Wikimedia had a hiccup. */
private fun attempt(load: () -> Loaded): Bitmap? {
    repeat(2) { index ->
        val result = try { load() } catch (_: IOException) { Loaded.Retry } catch (_: Exception) { Loaded.Fail }
        when (result) {
            is Loaded.Image -> return result.bitmap
            Loaded.Fail -> return null
            Loaded.Retry -> if (index == 0) Thread.sleep(600)
        }
    }
    return null
}

private sealed interface Loaded {
    data class Image(val bitmap: Bitmap) : Loaded
    data object Fail : Loaded
    data object Retry : Loaded
}

private fun loadPortrait(start: String, maxEdge: Int): Loaded {
    var url = start
    repeat(5) {
        val request = Request.Builder().url(url).header("User-Agent", PORTRAIT_USER_AGENT).build()
        portraitClient.newCall(request).execute().use { response ->
            when {
                response.code in 300..399 -> {
                    val location = response.header("Location") ?: return Loaded.Fail
                    val next = response.request.url.resolve(location) ?: return Loaded.Fail
                    if (next.scheme != "https" || next.host.lowercase() !in PORTRAIT_HOSTS) return Loaded.Fail
                    url = next.toString()
                }
                response.code == 429 || response.code >= 500 -> return Loaded.Retry
                !response.isSuccessful -> return Loaded.Fail
                else -> {
                    if (response.request.url.host.lowercase() !in PORTRAIT_HOSTS) return Loaded.Fail
                    val body = response.body ?: return Loaded.Fail
                    if (body.contentLength() > PORTRAIT_CAP) return Loaded.Fail
                    val bytes = readCapped(body) ?: return Loaded.Fail
                    return decodePortrait(bytes, maxEdge)?.let { Loaded.Image(it) } ?: Loaded.Fail
                }
            }
        }
    }
    return Loaded.Fail
}

private fun readCapped(body: okhttp3.ResponseBody): ByteArray? {
    body.byteStream().use { input ->
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(8192)
        var total = 0
        while (true) {
            val n = input.read(buf)
            if (n < 0) break
            total += n
            if (total > PORTRAIT_CAP) return null
            out.write(buf, 0, n)
        }
        if (total < 1) return null
        return out.toByteArray()
    }
}

private fun decodePortrait(bytes: ByteArray, maxEdge: Int): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return null
    var sample = 1
    while (sample < 64 && (bounds.outWidth / sample > maxEdge || bounds.outHeight / sample > maxEdge)) sample *= 2
    if (bounds.outWidth / sample > maxEdge || bounds.outHeight / sample > maxEdge) return null
    val options = BitmapFactory.Options().apply { inSampleSize = sample }
    return BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options)
}

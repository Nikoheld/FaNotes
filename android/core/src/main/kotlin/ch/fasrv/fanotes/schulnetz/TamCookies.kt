package ch.fasrv.fanotes.schulnetz

import okhttp3.Interceptor
import okhttp3.Response
import java.io.IOException

/** Where a TAM connection's cookies live (its WebView profile on the phone). */
interface TamCookieStore {
    /** The whole jar for [url], as a Cookie header value. */
    fun get(url: String): String?

    fun set(url: String, setCookieLine: String)

    fun flush()
}

/**
 * Network interceptor of the TAM client: sends the whole jar for every hop's URL and stores the
 * `Set-Cookie` lines of every hop, not only the last one (a redirect chain sets the session on the way).
 * A hop that leaves the intranet is refused, so a redirect never takes the read to another site. The
 * store comes from the request's tag, so one shared client serves every connection.
 */
class TamCookieInterceptor(private val allowHost: (String) -> Boolean = { it.equals(TAM_HOST, ignoreCase = true) }) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        if (!allowHost(request.url.host)) throw IOException("TAM read left the intranet")
        val store = request.tag(TamCookieStore::class.java)
        val builder = request.newBuilder().removeHeader("Cookie")
        store?.get(request.url.toString())?.takeIf { it.isNotBlank() }?.let { builder.header("Cookie", it) }
        val response = chain.proceed(builder.build())
        val lines = response.headers("Set-Cookie")
        if (store != null && lines.isNotEmpty()) {
            for (line in lines) store.set(request.url.toString(), line)
            store.flush()
        }
        return response
    }
}

package ch.fasrv.fanotes.net

import okhttp3.Interceptor
import okhttp3.OkHttpClient
import okhttp3.Response
import java.io.IOException

/**
 * Plain `http://` is allowed by the app's network security config only so that the AI client can reach a
 * LM Studio, Ollama or OpenCode server on the home network (the config cannot name address ranges). Every other
 * network client of the app refuses plain http in its own code, so that platform setting does not weaken it:
 * sync, work requests, shares, diagnostics, bug reports, homework publishing, the ink model download, Schulnetz
 * and add-on or web fetches all go through [httpsOnly] or [requireHttps].
 *
 * Only the AI client may use http, and only for hosts accepted by `isLocalAiHost` (localhost, private LAN
 * ranges, `.local` names).
 */
const val HTTPS_REQUIRED_MESSAGE = "Unverschlüsselte Verbindungen (http://) sind nicht erlaubt. Verwende eine https-Adresse."

class CleartextRefusedException(message: String = HTTPS_REQUIRED_MESSAGE) : IOException(message)

/** Throws [CleartextRefusedException] unless [url] starts with `https://` (case-insensitive, after trimming). */
fun requireHttps(url: String): String {
    val trimmed = url.trim()
    if (!trimmed.startsWith("https://", ignoreCase = true)) throw CleartextRefusedException()
    return trimmed
}

/**
 * Installed twice by [httpsOnly]: as an application interceptor it refuses the request before any connection is
 * opened, and as a network interceptor it sees every hop, so an https response that redirects to http is refused too.
 */
class HttpsOnlyInterceptor : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        if (!chain.request().url.isHttps) throw CleartextRefusedException()
        return chain.proceed(chain.request())
    }
}

fun OkHttpClient.Builder.httpsOnly(): OkHttpClient.Builder =
    addInterceptor(HttpsOnlyInterceptor()).addNetworkInterceptor(HttpsOnlyInterceptor())

/** A default-configured client that refuses http. */
fun httpsOnlyClient(): OkHttpClient = OkHttpClient.Builder().httpsOnly().build()

/** For the AI client: http only when [allowHost] accepts the host, otherwise the same refusal as [HttpsOnlyInterceptor]. */
class AiCleartextInterceptor(private val allowHost: (String) -> Boolean) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response {
        val url = chain.request().url
        if (!url.isHttps && !allowHost(url.host)) throw CleartextRefusedException(
            "Unverschlüsselte Verbindungen sind nur zu localhost und Geräten im privaten Netzwerk erlaubt."
        )
        return chain.proceed(chain.request())
    }
}

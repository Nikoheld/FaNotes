package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.withTimeoutOrNull
import java.nio.charset.StandardCharsets
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

const val SYNC_ORIGIN = "https://fanotes.fasrv.ch"
const val SYNC_API_PATH = "/api/v1/sync"

/** A request with no complete answer (headers and body) after this long is given up. Desktop `REQUEST_TIMEOUT_MS` (api.ts). */
const val SYNC_REQUEST_TIMEOUT_MS = 60_000L

/** Transfers get extra time for their size: a connection slower than this still finishes a 100 MB file in under an hour. */
const val SYNC_MIN_BYTES_PER_SECOND = 32L * 1024

/** The deadline of one request that sends or receives [bytes]: [baseMs] plus one second per 32 KiB, as on desktop. */
fun syncRequestTimeoutMs(bytes: Long, baseMs: Long = SYNC_REQUEST_TIMEOUT_MS): Long =
    baseMs + (bytes.coerceAtLeast(0) * 1000 + SYNC_MIN_BYTES_PER_SECOND - 1) / SYNC_MIN_BYTES_PER_SECOND

data class SyncSession(val accountId: String, val deviceId: String, val token: String, val expiresAt: String, val email: String)

data class SyncRemoteEntry(
    val id: String,
    val revision: Long,
    val deleted: Boolean,
    val size: Long,
    val sha256: String?,
    val meta: String?,
    val updatedAt: String?,
    val deviceId: String?,
)

data class SyncChangesPage(val revision: Long, val entries: List<SyncRemoteEntry>, val more: Boolean, val nextSince: Long)

data class SyncDevice(
    val id: String,
    val name: String,
    val platform: String,
    val current: Boolean,
    val lastSeenAt: String = "",
)

private val SYNC_SEEN = DateTimeFormatter.ofPattern("d. MMM yyyy, HH:mm", Locale.GERMAN)

/** Desktop `formatWhen` for a device's last activity. */
fun syncDeviceSeenLabel(iso: String?, zone: ZoneId = ZoneId.systemDefault()): String {
    if (iso.isNullOrBlank()) return "noch nie"
    val instant = runCatching { Instant.parse(iso) }.getOrNull() ?: return "unbekannt"
    return SYNC_SEEN.format(instant.atZone(zone))
}

fun syncDeviceTitle(name: String, current: Boolean) = if (current) "$name$SYNC_DEVICE_MARK" else name

/** The signed-in device stays. Every other device can be signed out. */
fun syncDeviceCanSignOut(current: Boolean) = !current

fun syncDeviceIsPhone(platform: String) = platform == "web" || platform == "browser-preview"

/** Web sessions use the phone glyph. Every other platform uses the laptop glyph. */
fun syncDeviceGlyph(platform: String) = if (syncDeviceIsPhone(platform)) "phone" else "laptop"

const val SYNC_DEVICE_ICON_DP = 13
const val SYNC_DEVICE_ICON_GAP_DP = 6
const val SYNC_DEVICE_MARK = " · dieses Gerät"
const val SYNC_DEVICE_MARK_SP = 12
const val SYNC_DEVICE_MARK_WEIGHT = 600

data class SyncAccountInfo(
    val accountId: String,
    val email: String,
    val revision: Long,
    val files: Int,
    val bytes: Long,
    val quotaBytes: Long,
    val devices: List<SyncDevice>,
)

/**
 * [entry] is the server's current entry on a 409. [reason] is `stale` (the base
 * revision is not current) or `guard` (the base was current, but the body was
 * refused as blank or collapsed). Older servers send no reason.
 */
class SyncApiError(
    val status: Int,
    message: String,
    val entry: SyncRemoteEntry? = null,
    val reason: String? = null,
    /** The server's `Retry-After` in milliseconds, capped at [RETRY_AFTER_CAP_MS]. Null when absent. */
    val retryAfterMs: Long? = null,
    /** `aborted` (given up here: a logout or vault switch stopped waiting) or `timeout` (no complete answer in time). */
    val abort: String? = null,
) : Exception(message) {
    val unauthorized get() = status == 401
    val conflict get() = status == 409
    val offline get() = status == 0

    /** Cancelled here (a logout or vault switch gave up on it), not refused by the server. */
    val aborted get() = abort == "aborted"

    /** No complete answer in time. Counts as offline. */
    val timedOut get() = abort == "timeout"

    /** A failure that a later attempt can fix: no connection, timeout, rate limit, or a server or edge 5xx. */
    val transient get() = status == 0 || status == 408 || status == 425 || status == 429 || status in 500..599
}

const val RETRY_AFTER_CAP_MS = 5 * 60_000L

/** `Retry-After` as delta seconds. An HTTP date or junk gives null. Never longer than [RETRY_AFTER_CAP_MS]. */
internal fun parseRetryAfterMs(value: String?): Long? {
    val seconds = value?.trim()?.toLongOrNull() ?: return null
    if (seconds < 0) return null
    return minOf(seconds, RETRY_AFTER_CAP_MS / 1000) * 1000
}

data class SyncHttpRequest(val method: String, val url: String, val headers: Map<String, String>, val body: ByteArray?)
data class SyncHttpResponse(val status: Int, val headers: Map<String, String>, val body: ByteArray)

fun interface SyncTransport {
    suspend fun execute(request: SyncHttpRequest): SyncHttpResponse
}

class SyncApi(
    private val transport: SyncTransport,
    private val origin: String = SYNC_ORIGIN,
    /** Base deadline of every request (tests shorten it); see [syncRequestTimeoutMs]. */
    private val requestTimeoutMs: Long = SYNC_REQUEST_TIMEOUT_MS,
) {
    private val inFlight: MutableSet<CompletableDeferred<Unit>> = java.util.concurrent.ConcurrentHashMap.newKeySet()

    /**
     * Gives up on every request of this client that is still waiting; each fails as [SyncApiError.aborted]. Safe for
     * every request: an upload either never reached the server, or it did and the next cycle finds that revision
     * there; an aborted download writes nothing. Desktop `abortInFlight` (api.ts).
     */
    fun abortInFlight() {
        for (gate in inFlight.toList()) gate.complete(Unit)
    }

    /** [who] is a username or an e-mail address (an `@` means e-mail), as on the desktop (`engine.ts` login). */
    suspend fun prelogin(who: String): SyncKdf {
        val json = post("/prelogin", "{${identifierField(who)}}", retry = true)
        val kdf = (json as JsonValue.Obj).obj("kdf") ?: throw SyncApiError(500, "The server sent no key parameters.")
        return SyncKdf(
            kdf.string("algorithm") ?: "",
            kdf.double("iterations")?.toInt() ?: 0,
            kdf.string("salt") ?: "",
        )
    }

    suspend fun register(email: String, authKey: String, kdf: SyncKdf, wrap: SyncKeyWrap, deviceName: String, platform: String): RegisterResult {
        val body = """{"email":${ch.fasrv.fanotes.json.escapeJson(email)},"authKey":${ch.fasrv.fanotes.json.escapeJson(authKey)},"kdf":{"algorithm":"$KDF_ALGORITHM","iterations":${kdf.iterations},"salt":${ch.fasrv.fanotes.json.escapeJson(kdf.salt)}},"vaultKeyWrap":{"iv":${ch.fasrv.fanotes.json.escapeJson(wrap.iv)},"data":${ch.fasrv.fanotes.json.escapeJson(wrap.data)}},"device":{"name":${ch.fasrv.fanotes.json.escapeJson(deviceName)},"platform":${ch.fasrv.fanotes.json.escapeJson(platform)}}}"""
        val json = post("/register", body) as JsonValue.Obj
        return RegisterResult(
            json.string("accountId") ?: error("accountId"),
            json.string("deviceId") ?: error("deviceId"),
            json.string("token") ?: error("token"),
            json.string("expiresAt") ?: "",
            json.double("revision")?.toLong() ?: 0L,
        )
    }

    suspend fun login(who: String, authKey: String, deviceName: String, platform: String): LoginResult {
        val body = """{${identifierField(who)},"authKey":${ch.fasrv.fanotes.json.escapeJson(authKey)},"device":{"name":${ch.fasrv.fanotes.json.escapeJson(deviceName)},"platform":${ch.fasrv.fanotes.json.escapeJson(platform)}}}"""
        val json = post("/login", body) as JsonValue.Obj
        val kdf = json.obj("kdf")
        val wrap = json.obj("vaultKeyWrap")
        return LoginResult(
            accountId = json.string("accountId") ?: error("accountId"),
            deviceId = json.string("deviceId") ?: error("deviceId"),
            token = json.string("token") ?: error("token"),
            expiresAt = json.string("expiresAt") ?: "",
            kdf = SyncKdf(kdf?.string("algorithm") ?: "", kdf?.double("iterations")?.toInt() ?: 0, kdf?.string("salt") ?: ""),
            vaultKeyWrap = SyncKeyWrap(wrap?.string("iv") ?: "", wrap?.string("data") ?: ""),
            revision = json.double("revision")?.toLong() ?: 0L,
            username = json.string("username"),
            email = json.string("email"),
        )
    }

    suspend fun account(session: SyncSession): SyncAccountInfo {
        val json = request("GET", "/account", session) as JsonValue.Obj
        val usage = json.obj("usage")
        val devices = json.array("devices")?.items.orEmpty().mapNotNull { item ->
            val obj = item as? JsonValue.Obj ?: return@mapNotNull null
            SyncDevice(
                obj.string("id") ?: return@mapNotNull null,
                obj.string("name") ?: "",
                obj.string("platform") ?: "",
                obj.bool("current") == true,
                obj.string("lastSeenAt").orEmpty(),
            )
        }
        return SyncAccountInfo(
            json.string("accountId") ?: session.accountId,
            json.string("email") ?: session.email,
            json.double("revision")?.toLong() ?: 0L,
            usage?.double("files")?.toInt() ?: 0,
            usage?.double("bytes")?.toLong() ?: 0L,
            usage?.double("quotaBytes")?.toLong() ?: 0L,
            devices,
        )
    }

    suspend fun logout(session: SyncSession) {
        request("POST", "/logout", session)
    }

    suspend fun removeDevice(session: SyncSession, deviceId: String) {
        request("DELETE", "/devices/$deviceId", session)
    }

    suspend fun changePassword(session: SyncSession, currentAuth: String, newAuth: String, kdf: SyncKdf, wrap: SyncKeyWrap) {
        val body = """{"authKey":${ch.fasrv.fanotes.json.escapeJson(currentAuth)},"newAuthKey":${ch.fasrv.fanotes.json.escapeJson(newAuth)},"kdf":{"algorithm":${ch.fasrv.fanotes.json.escapeJson(kdf.algorithm)},"iterations":${kdf.iterations},"salt":${ch.fasrv.fanotes.json.escapeJson(kdf.salt)}},"vaultKeyWrap":{"iv":${ch.fasrv.fanotes.json.escapeJson(wrap.iv)},"data":${ch.fasrv.fanotes.json.escapeJson(wrap.data)}}}"""
        post("/password", body, session)
    }

    suspend fun deleteAccount(session: SyncSession, authKey: String) {
        raw(
            "DELETE",
            "/account",
            session,
            """{"authKey":${ch.fasrv.fanotes.json.escapeJson(authKey)}}""".toByteArray(StandardCharsets.UTF_8),
            mapOf("Content-Type" to "application/json"),
        )
    }

    suspend fun changes(session: SyncSession, since: Long): SyncChangesPage {
        val json = request("GET", "/changes?since=$since", session) as JsonValue.Obj
        val entries = json.array("entries")?.items.orEmpty().mapNotNull { (it as? JsonValue.Obj)?.toEntry() }
        return SyncChangesPage(
            json.double("revision")?.toLong() ?: since,
            entries,
            json.bool("more") == true,
            json.double("nextSince")?.toLong() ?: since,
        )
    }

    /** [expectedBytes]: the size the change list gave for this file, so a large download gets time for its size. */
    suspend fun download(session: SyncSession, fileId: String, expectedBytes: Long = 0L): DownloadResult {
        val response = raw("GET", "/files/$fileId", session, transferBytes = expectedBytes)
        val headers = response.headers
        val revision = header(headers, "x-fanotes-revision")?.toLongOrNull() ?: 0L
        if (response.status == 204 || header(headers, "x-fanotes-deleted") == "1") return DownloadResult.Deleted(revision)
        return DownloadResult.Blob(
            revision,
            header(headers, "x-fanotes-meta") ?: "",
            header(headers, "x-fanotes-sha256") ?: "",
            response.body,
        )
    }

    suspend fun upload(session: SyncSession, fileId: String, baseRevision: Long, meta: String, sha256: String, blob: ByteArray, blank: Boolean = false, clear: Boolean = false): Long {
        val headers = mutableMapOf(
            "Content-Type" to "application/octet-stream",
            "Content-Length" to blob.size.toString(),
            "If-Match" to baseRevision.toString(),
            "X-FaNotes-Meta" to meta,
            "X-FaNotes-Sha256" to sha256,
            "X-FaNotes-Blank" to if (blank) "1" else "0",
        )
        if (clear) headers["X-FaNotes-Clear"] = "1"
        val response = raw(
            "PUT",
            "/files/$fileId",
            session,
            blob,
            headers,
        )
        val json = parseJson(response.body.toString(StandardCharsets.UTF_8)) as JsonValue.Obj
        return json.double("revision")?.toLong() ?: error("revision")
    }

    suspend fun remove(session: SyncSession, fileId: String, baseRevision: Long): Long {
        val response = raw(
            "DELETE",
            "/files/$fileId",
            session,
            headers = mapOf("If-Match" to baseRevision.toString(), "X-FaNotes-Delete" to "1"),
        )
        if (response.body.isEmpty()) return baseRevision
        val json = parseJson(response.body.toString(StandardCharsets.UTF_8)) as? JsonValue.Obj
        return json?.double("revision")?.toLong() ?: baseRevision
    }

    private suspend fun post(path: String, body: String, session: SyncSession? = null, retry: Boolean = false): JsonValue {
        val response = raw("POST", path, session, body.toByteArray(StandardCharsets.UTF_8), mapOf("Content-Type" to "application/json"), retry)
        if (response.body.isEmpty()) return JsonValue.Obj()
        return parseJson(response.body.toString(StandardCharsets.UTF_8))
    }

    private suspend fun request(method: String, path: String, session: SyncSession): JsonValue {
        val response = raw(method, path, session)
        if (response.status == 204 || response.body.isEmpty()) return JsonValue.Obj()
        return parseJson(response.body.toString(StandardCharsets.UTF_8))
    }

    private suspend fun raw(
        method: String,
        path: String,
        session: SyncSession?,
        body: ByteArray? = null,
        headers: Map<String, String> = emptyMap(),
        retry: Boolean = method == "GET",
        /** Bytes this request is expected to receive; the body it sends is counted on top. */
        transferBytes: Long = 0L,
    ): SyncHttpResponse {
        val all = headers.toMutableMap()
        if (session != null) {
            all["Authorization"] = "Bearer ${session.token}"
            all["X-FaNotes-Account"] = session.accountId
        }
        val request = SyncHttpRequest(method, "$origin$SYNC_API_PATH$path", all, body)
        val timeoutMs = syncRequestTimeoutMs(transferBytes.coerceAtLeast(0) + (body?.size ?: 0), requestTimeoutMs)
        var last: Exception? = null
        val attempts = if (retry) 2 else 1
        for (attempt in 0 until attempts) {
            try {
                val response = exchange(request, timeoutMs)
                if (response.status in 200..299) return response
                throw parseError(response)
            } catch (error: ch.fasrv.fanotes.famd.SyncDocumentLimitException) {
                throw error // A resource limit is not a transient network failure.
            } catch (error: SyncApiError) {
                throw error
            } catch (error: kotlinx.coroutines.CancellationException) {
                throw error // A cancelled call is not a lost connection.
            } catch (error: Exception) {
                last = error
                if (attempt + 1 < attempts) continue
            }
        }
        throw SyncApiError(0, "The sync server is unreachable.", null).also { it.initCause(last) }
    }

    /**
     * One request under one deadline for the headers and the whole body: a server that accepts the connection and
     * then stalls can never hold a cycle, and with it a logout or a vault switch, for good. Neither a timeout nor an
     * abort is retried. Cancelling the call cancels the transport's request (OkHttp `Call.cancel`).
     */
    private suspend fun exchange(request: SyncHttpRequest, timeoutMs: Long): SyncHttpResponse {
        val gate = CompletableDeferred<Unit>()
        inFlight += gate
        try {
            val response = withTimeoutOrNull(timeoutMs) {
                coroutineScope {
                    val call = async { transport.execute(request) }
                    select<SyncHttpResponse?> {
                        call.onAwait { it }
                        gate.onAwait { null }
                    }.also { if (it == null) call.cancel() }
                }
            }
            if (response != null) return response
            if (gate.isCompleted) throw SyncApiError(0, "The request was cancelled.", abort = "aborted")
            throw SyncApiError(0, "The sync server is unreachable.", abort = "timeout")
        } finally {
            inFlight -= gate
        }
    }
}

private fun parseError(response: SyncHttpResponse): SyncApiError {
    var message = "The sync server responded with ${response.status}."
    var entry: SyncRemoteEntry? = null
    var reason = header(response.headers, "x-fanotes-rejected")?.trim()?.lowercase()?.ifEmpty { null }
    try {
        val body = parseJson(response.body.toString(StandardCharsets.UTF_8)) as? JsonValue.Obj
        if (body != null) {
            body.string("error")?.let { message = it }
            entry = body.obj("entry")?.toEntry()
            body.string("reason")?.trim()?.lowercase()?.ifEmpty { null }?.let { reason = it }
        }
    } catch (_: Exception) {
        // Not JSON.
    }
    val retryAfter = if (response.status == 429 || response.status == 503) parseRetryAfterMs(header(response.headers, "retry-after")) else null
    return SyncApiError(response.status, message, entry, reason, retryAfter)
}

private fun JsonValue.Obj.toEntry(): SyncRemoteEntry = SyncRemoteEntry(
    id = string("id") ?: "",
    revision = double("revision")?.toLong() ?: 0L,
    deleted = bool("deleted") == true,
    size = double("size")?.toLong() ?: 0L,
    sha256 = string("sha256"),
    meta = string("meta"),
    updatedAt = string("updatedAt"),
    deviceId = string("deviceId"),
)

private fun header(headers: Map<String, String>, name: String): String? =
    headers.entries.firstOrNull { it.key.equals(name, ignoreCase = true) }?.value

data class RegisterResult(val accountId: String, val deviceId: String, val token: String, val expiresAt: String, val revision: Long)
data class LoginResult(
    val accountId: String,
    val deviceId: String,
    val token: String,
    val expiresAt: String,
    val kdf: SyncKdf,
    val vaultKeyWrap: SyncKeyWrap,
    val revision: Long,
    /** The account's username; null for an account made before usernames (or a server from before them). */
    val username: String? = null,
    /** The account's e-mail address; null for an account without one. */
    val email: String? = null,
)

/**
 * The JSON field that names the account in `/prelogin` and `/login`: `"email"` when [who] holds an `@`, otherwise
 * `"username"`. Up to 2026.12 the apps always sent `"email"`, so an account made on the desktop by username (the
 * desktop's default since 2026.11) could not sign in here ("Bitte eine gültige E-Mail-Adresse angeben.").
 */
internal fun identifierField(who: String): String {
    val trimmed = who.trim()
    return if (trimmed.contains('@')) {
        "\"email\":${ch.fasrv.fanotes.json.escapeJson(trimmed.lowercase())}"
    } else {
        "\"username\":${ch.fasrv.fanotes.json.escapeJson(trimmed)}"
    }
}

sealed class DownloadResult {
    data class Deleted(val revision: Long) : DownloadResult()
    data class Blob(val revision: Long, val meta: String, val sha256: String, val bytes: ByteArray) : DownloadResult()
}

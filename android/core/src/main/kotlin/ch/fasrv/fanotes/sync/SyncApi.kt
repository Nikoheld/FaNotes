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
    /** The server's per-file limit (`usage.maxFileBytes`); null from a server before it was sent. */
    val maxFileBytes: Long? = null,
    /** The account's `.fanote` migration state (`formats.fanote`); null from a server without it. */
    val fanote: FanoteFormatState? = null,
)

/**
 * The account's `.fanote` migration state (FANOTE-SERVER-API.md 3): the full view of `GET /formats/fanote` and of
 * every step, or the short form in `GET /account` → `formats.fanote` (then the view-only fields keep their defaults).
 */
data class FanoteFormatState(
    /** `none`, `pending`, `leader-leased`, `converting`, `converted` or `reverting`. */
    val state: String,
    /** The leader's device id, or null. */
    val leader: String? = null,
    val leaseUntil: String? = null,
    val leaseActive: Boolean = false,
    val youAreLeader: Boolean = false,
    /** The server switch (`FANOTES_FANOTE_MIGRATION=1`): without it no conversion can start. */
    val enabled: Boolean = false,
    /** Every live device reports `fanote1`. */
    val ready: Boolean = false,
    /** Requests without `fanote1` are refused with 426. */
    val gate: Boolean = false,
    val leaseMs: Long = 900_000L,
    val epoch: Long = 0L,
    val migrationId: String? = null,
    val progressDone: Long? = null,
    val progressTotal: Long? = null,
    val blocking: List<FanoteBlockingDevice> = emptyList(),
    /** When the last undo finished (`none` again), ISO; null when the account was never reverted. */
    val revertedAt: String? = null,
) {
    /** The account is being converted or uses `.fanote` (the old formats are refused). */
    val active: Boolean get() = state == "leader-leased" || state == "converting" || state == "converted"

    /** Notes of this account are archives: open ones may be edited by any capable device. */
    val usesFanote: Boolean get() = state == "converting" || state == "converted"
}

/** A live device that holds the conversion back (`no-client-header` or `no-fanote1`). */
data class FanoteBlockingDevice(
    val id: String,
    val name: String,
    val platform: String,
    val lastSeenAt: String,
    val product: String? = null,
    val version: String? = null,
    val reason: String = "",
)

/** The answer of a migration step: done (with the state after it), or refused with the server's reason. */
sealed class FanoteStepResult {
    abstract val state: FanoteFormatState?

    data class Ok(override val state: FanoteFormatState) : FanoteStepResult()

    /** 409 `not-capable`, `disabled`, `not-ready`, `lease-held`, `not-leader`, `no-lease`, `use-revert` or `reverting`. */
    data class Refused(val reason: String, override val state: FanoteFormatState?) : FanoteStepResult()
}

/** The capability of every build that reads and writes `.fanote` (FANOTE-SERVER-API.md 1). */
const val FANOTE_CAPABILITY = "fanote1"

/** The message for HTTP 426 (the account converted to `.fanote` and this client cannot sync it). */
const val SYNC_UPGRADE_REQUIRED_MESSAGE =
    "Bitte FaNotes aktualisieren: Dieses Konto verwendet das neue Notizformat (.fanote). Die Notizen auf diesem Gerät bleiben unverändert."

/**
 * The message for HTTP 413: the request was larger than the server (or the proxy in front of it, which answers with
 * its own HTML page) accepts. The file stays on this device unchanged; it is not uploaded again until it changes.
 */
const val SYNC_FILE_TOO_LARGE_MESSAGE =
    "Eine Datei ist zu gross für die Synchronisierung. Sie bleibt unverändert auf diesem Gerät, wird aber nicht hochgeladen."

/** [SYNC_FILE_TOO_LARGE_MESSAGE] for the files this device holds back, named for the user. */
fun syncFilesTooLargeMessage(paths: Collection<String>): String {
    val names = paths.sorted().map { "„${it.substringAfterLast('/')}“" }
    return when (names.size) {
        0 -> SYNC_FILE_TOO_LARGE_MESSAGE
        1 -> "${names[0]} ist zu gross für die Synchronisierung. Die Datei bleibt unverändert auf diesem Gerät, wird aber nicht hochgeladen."
        else -> "${names.size} Dateien sind zu gross für die Synchronisierung (${names.take(3).joinToString(", ")}${if (names.size > 3) ", …" else ""}). " +
            "Sie bleiben unverändert auf diesem Gerät, werden aber nicht hochgeladen."
    }
}

private val HEADER_VERSION = Regex("""^\d{1,5}(?:\.\d{1,5}){0,3}(?:-[0-9A-Za-z.-]{1,32})?(?:\+[0-9A-Za-z.-]{1,32})?""")

/**
 * `X-FaNotes-Client: <product>/<version> (<platform>); formats=<list>` (FANOTE-SERVER-API.md 1). The server refuses a
 * malformed header with 400 on every route, so every part is reduced to what it accepts: [product] and [platform]
 * are fixed lowercase tokens, the version keeps its leading `1.2.3[-pre][+build]` (else `0`), and an empty format
 * list leaves the parameter out.
 */
fun syncClientHeader(product: String, version: String, platform: String, formats: List<String>): String {
    val cleanVersion = HEADER_VERSION.find(version.trim())?.value ?: "0"
    val tokens = formats.map { it.lowercase() }.filter { Regex("^[a-z][a-z0-9]{0,15}$").matches(it) }.distinct().take(8)
    val params = if (tokens.isEmpty()) "" else "; formats=${tokens.joinToString(",")}"
    return "${product.lowercase()}/$cleanVersion (${platform.lowercase()})$params"
}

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

    /** HTTP 426: the account uses `.fanote` and this client does not report it. Not retried soon; never per file. */
    val upgradeRequired get() = status == 426

    /**
     * HTTP 413: the body was too large for the server or for the proxy in front of it (which sends HTML, not JSON).
     * Never retried for the same bytes; the file is kept and named to the user.
     */
    val tooLarge get() = status == 413
    val conflict get() = status == 409

    /**
     * HTTP 507 because the SERVER's disk is inside its reserve, not because the account is full. Newer servers say so with
     * the reason `server-full`; an older one sends none, but its sentence is distinct from the account's.
     */
    val serverFull get() = status == 507 && (reason == "server-full" || (reason == null && message.orEmpty().startsWith("Der Speicher des Servers ist voll")))
    val offline get() = status == 0

    /** Cancelled here (a logout or vault switch gave up on it), not refused by the server. */
    val aborted get() = abort == "aborted"

    /** No complete answer in time. Counts as offline. */
    val timedOut get() = abort == "timeout"

    /** 409 `not-ready` of a migration step: the devices without `.fanote` support. */
    var blockingDevices: List<FanoteBlockingDevice> = emptyList()
        internal set
    var fanoteState: FanoteFormatState? = null
        internal set

    /** The server's offset in a chunked-upload answer (409 `offset`/`incomplete`, FANOTE-CHUNKED-UPLOAD.md 2/4). */
    var uploadOffset: Long? = null
        internal set

    /**
     * The answer was not JSON: a proxy in front of the server (Cloudflare's HTML 413 for a body over 100 MB), not the
     * sync server itself. A 413 like that means "too large for one request", not "too large to sync".
     */
    var notJson: Boolean = false
        internal set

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

data class SyncHttpRequest(
    val method: String,
    val url: String,
    val headers: Map<String, String>,
    val body: ByteArray?,
    /** Told how many bytes of [body] went out so far, from the transport's thread. Only a hint for a progress line. */
    val onSent: ((Long) -> Unit)? = null,
)
data class SyncHttpResponse(val status: Int, val headers: Map<String, String>, val body: ByteArray)

fun interface SyncTransport {
    suspend fun execute(request: SyncHttpRequest): SyncHttpResponse

    /**
     * A request whose successful (2xx) body is written to the stream [open] returns for that status and those headers,
     * as it arrives, instead of being held in memory: a large download goes to a file. The answer's body is then empty.
     * A null stream (and every non-2xx answer) keeps the body in the answer as [execute] does. The default reads the
     * body whole first, which suits in-memory transports; the OkHttp transport streams.
     */
    suspend fun executeTo(request: SyncHttpRequest, open: (status: Int, headers: Map<String, String>) -> java.io.OutputStream?): SyncHttpResponse {
        val response = execute(request)
        if (response.status !in 200..299) return response
        val sink = open(response.status, response.headers) ?: return response
        sink.use { it.write(response.body) }
        return response.copy(body = ByteArray(0))
    }
}

class SyncApi(
    private val transport: SyncTransport,
    private val origin: String = SYNC_ORIGIN,
    /** Base deadline of every request (tests shorten it); see [syncRequestTimeoutMs]. */
    private val requestTimeoutMs: Long = SYNC_REQUEST_TIMEOUT_MS,
    /** `X-FaNotes-Client` of every authenticated request ([syncClientHeader]); null sends none. */
    private val clientHeader: () -> String? = { null },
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
            maxFileBytes = usage?.double("maxFileBytes")?.toLong()?.takeIf { it > 0 },
            fanote = json.obj("formats")?.obj("fanote")?.let(::parseFanoteState),
        )
    }

    /** `GET /formats/fanote`: the full migration state view. */
    suspend fun fanoteState(session: SyncSession): FanoteFormatState {
        val json = request("GET", "/formats/fanote", session) as? JsonValue.Obj ?: JsonValue.Obj()
        return parseFanoteState(json)
    }

    /**
     * One migration step (`request`, `claim`, `heartbeat`, `progress`, `release`, `done`, `abort`, `revert`). A 409
     * is the server's answer, not a failure: it comes back as [FanoteStepResult.Refused] with its reason.
     */
    suspend fun fanoteStep(session: SyncSession, step: String, body: String = "{}"): FanoteStepResult {
        require(step in FANOTE_STEPS) { "unknown step" }
        return try {
            val json = post("/formats/fanote/$step", body, session) as? JsonValue.Obj ?: JsonValue.Obj()
            FanoteStepResult.Ok(parseFanoteState(json))
        } catch (error: SyncApiError) {
            if (error.status != 409) throw error
            FanoteStepResult.Refused(error.reason ?: "", error.fanoteState?.copy(blocking = error.blockingDevices))
        }
    }

    /** `progress {done, total}`: renews the lease; the first call moves `leader-leased` to `converting`. */
    suspend fun fanoteProgress(session: SyncSession, done: Int, total: Int): FanoteStepResult =
        fanoteStep(session, "progress", """{"done":${done.coerceIn(0, total.coerceAtLeast(0))},"total":${total.coerceAtLeast(0)}}""")

    suspend fun logout(session: SyncSession) {
        request("POST", "/logout", session)
    }

    suspend fun removeDevice(session: SyncSession, deviceId: String) {
        request("DELETE", "/devices/$deviceId", session)
    }

    suspend fun changePassword(session: SyncSession, currentAuth: String, newAuth: String, kdf: SyncKdf, wrap: SyncKeyWrap, keepSessions: Boolean = false) {
        // The same password with new parameters: the other devices stay signed in (an older server ignores the field).
        val keep = if (keepSessions) ""","keepSessions":true""" else ""
        val body = """{"authKey":${ch.fasrv.fanotes.json.escapeJson(currentAuth)},"newAuthKey":${ch.fasrv.fanotes.json.escapeJson(newAuth)},"kdf":{"algorithm":${ch.fasrv.fanotes.json.escapeJson(kdf.algorithm)},"iterations":${kdf.iterations},"salt":${ch.fasrv.fanotes.json.escapeJson(kdf.salt)}},"vaultKeyWrap":{"iv":${ch.fasrv.fanotes.json.escapeJson(wrap.iv)},"data":${ch.fasrv.fanotes.json.escapeJson(wrap.data)}}$keep}"""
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

    /**
     * `GET /files/<id>` straight into [part], for a file too large to hold in memory. A [part] that already holds the
     * first bytes of [revision] is continued with `Range` (and `If-Range`, so a newer revision starts over); a server
     * without ranges answers 200 and the file is written from the start. Never retried here: the caller keeps what
     * arrived and continues from it next time. [expectedBytes]: the ciphertext size, for the deadline.
     */
    suspend fun downloadToFile(session: SyncSession, fileId: String, revision: Long, expectedBytes: Long, part: java.io.File): FileDownload {
        val have = if (revision > 0 && part.isFile) part.length() else 0L
        if (have == 0L && part.exists()) part.delete()
        val headers = if (have > 0L) mapOf("Range" to "bytes=$have-", "If-Range" to "\"$revision\"") else emptyMap()
        var mode = "none"
        val response = try {
            raw("GET", "/files/$fileId", session, headers = headers, retry = false, transferBytes = (expectedBytes - have).coerceAtLeast(0)) { status, answer ->
                if (status == 206) {
                    // Only the continuation asked for is appended; any other range starts the file over.
                    val range = header(answer, "content-range")?.trim().orEmpty()
                    if (range.startsWith("bytes $have-")) {
                        mode = "append"
                        java.io.FileOutputStream(part, true)
                    } else {
                        // Read and dropped (never held in memory, never written at the wrong place).
                        mode = "restart-range"
                        object : java.io.OutputStream() {
                            override fun write(b: Int) {}
                            override fun write(b: ByteArray, off: Int, len: Int) {}
                        }
                    }
                } else if (status == 200) {
                    mode = "full"
                    java.io.FileOutputStream(part, false)
                } else {
                    null
                }
            }
        } catch (error: SyncApiError) {
            // 416: the kept part is not a prefix of this revision (it is complete or longer): start over once.
            if (error.status != 416 || have == 0L) throw error
            part.delete()
            return downloadToFile(session, fileId, revision, expectedBytes, part)
        }
        val answer = response.headers
        val serverRevision = header(answer, "x-fanotes-revision")?.toLongOrNull() ?: 0L
        if (response.status == 204 || header(answer, "x-fanotes-deleted") == "1") {
            part.delete()
            return FileDownload.Deleted(serverRevision)
        }
        if (mode == "restart-range") {
            // A range other than the one asked for: nothing was written; the next attempt starts from zero.
            part.delete()
            throw SyncApiError(0, "The server sent an unexpected range.", abort = "range")
        }
        val total = header(answer, "content-range")?.substringAfterLast('/')?.trim()?.toLongOrNull()
        return FileDownload.Blob(
            serverRevision,
            header(answer, "x-fanotes-meta") ?: "",
            header(answer, "x-fanotes-sha256") ?: "",
            resumedFrom = if (mode == "append") have else 0L,
            size = total ?: part.length(),
        )
    }

    suspend fun upload(session: SyncSession, fileId: String, baseRevision: Long, meta: String, sha256: String, blob: ByteArray, blank: Boolean = false, clear: Boolean = false, onSent: ((Long) -> Unit)? = null): Long {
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
            onSent = onSent,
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

    /** `GET /limits` (public): the size rules, or the documented fallbacks when the server is older or unreachable. */
    suspend fun limits(): SyncLimits {
        val response = try {
            raw("GET", "/limits", null)
        } catch (error: SyncApiError) {
            // An older server without the route keeps every upload a single PUT; anything else (offline) the fallback.
            return if (error.status == 404) SyncLimits(chunked = false) else SyncLimits()
        }
        val json = runCatching { parseJson(response.body.toString(StandardCharsets.UTF_8)) as? JsonValue.Obj }.getOrNull() ?: return SyncLimits()
        return parseSyncLimits(json)
    }

    private fun uploadHeaders(baseRevision: Long, meta: String, sha256: String, blank: Boolean, clear: Boolean) = mutableMapOf(
        "If-Match" to baseRevision.toString(),
        "X-FaNotes-Meta" to meta,
        "X-FaNotes-Sha256" to sha256,
        "X-FaNotes-Blank" to if (blank) "1" else "0",
    ).also { if (clear) it["X-FaNotes-Clear"] = "1" }

    private fun uploadStatus(response: SyncHttpResponse, fallbackId: String): UploadStatus {
        val json = parseJson(response.body.toString(StandardCharsets.UTF_8)) as JsonValue.Obj
        val headerOffset = header(response.headers, "upload-offset")?.trim()?.toLongOrNull()
        return UploadStatus(
            json.string("uploadId") ?: fallbackId,
            json.double("offset")?.toLong() ?: headerOffset ?: error("offset"),
            json.double("size")?.toLong() ?: error("size"),
        )
    }

    /** `POST /files/<f>/uploads`: a chunked upload of [size] ciphertext bytes, with the meaning of a PUT's headers. */
    suspend fun createUpload(session: SyncSession, fileId: String, baseRevision: Long, meta: String, sha256: String, size: Long, blank: Boolean, clear: Boolean): UploadStatus {
        val headers = uploadHeaders(baseRevision, meta, sha256, blank, clear)
        headers["Content-Type"] = "application/json"
        val response = raw("POST", "/files/$fileId/uploads", session, """{"size":$size}""".toByteArray(StandardCharsets.UTF_8), headers)
        return uploadStatus(response, "")
    }

    /** `PATCH /files/<f>/uploads/<u>`: one chunk at [offset], with its SHA-256. Returns the server's new offset. */
    suspend fun sendChunk(session: SyncSession, fileId: String, uploadId: String, offset: Long, chunk: ByteArray, onSent: ((Long) -> Unit)? = null): UploadStatus {
        val response = raw(
            "PATCH",
            "/files/$fileId/uploads/$uploadId",
            session,
            chunk,
            mapOf(
                "Upload-Offset" to offset.toString(),
                "Content-Type" to "application/offset+octet-stream",
                "Content-Length" to chunk.size.toString(),
                "X-FaNotes-Chunk-Sha256" to sha256Hex(chunk),
            ),
            onSent = onSent,
        )
        return uploadStatus(response, uploadId)
    }

    /** `GET /files/<f>/uploads/<u>`: where a resumed upload stands; 404 when it is gone. */
    suspend fun uploadStatus(session: SyncSession, fileId: String, uploadId: String): UploadStatus =
        uploadStatus(raw("GET", "/files/$fileId/uploads/$uploadId", session), uploadId)

    /** `POST /files/<f>/uploads/<u>/complete`: commits the upload; judged like a PUT. Returns the new revision. */
    suspend fun completeUpload(session: SyncSession, fileId: String, uploadId: String, baseRevision: Long, meta: String, sha256: String, blank: Boolean, clear: Boolean): Long {
        val response = raw("POST", "/files/$fileId/uploads/$uploadId/complete", session, ByteArray(0), uploadHeaders(baseRevision, meta, sha256, blank, clear))
        val json = parseJson(response.body.toString(StandardCharsets.UTF_8)) as JsonValue.Obj
        return json.double("revision")?.toLong() ?: error("revision")
    }

    /** `DELETE /files/<f>/uploads/<u>`: gives an upload up; the live note is untouched. A 404 is fine. */
    suspend fun abortUpload(session: SyncSession, fileId: String, uploadId: String) {
        try {
            raw("DELETE", "/files/$fileId/uploads/$uploadId", session)
        } catch (error: SyncApiError) {
            if (error.status != 404) throw error
        }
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
        /** Told how many bytes of [body] went out ([SyncHttpRequest.onSent]). */
        onSent: ((Long) -> Unit)? = null,
        /** Streams a successful body instead of holding it ([SyncTransport.executeTo]); null reads it into memory. */
        sink: ((Int, Map<String, String>) -> java.io.OutputStream?)? = null,
    ): SyncHttpResponse {
        val all = headers.toMutableMap()
        if (session != null) {
            all["Authorization"] = "Bearer ${session.token}"
            all["X-FaNotes-Account"] = session.accountId
        }
        clientHeader()?.let { all["X-FaNotes-Client"] = it }
        val request = SyncHttpRequest(method, "$origin$SYNC_API_PATH$path", all, body, onSent)
        val timeoutMs = syncRequestTimeoutMs(transferBytes.coerceAtLeast(0) + (body?.size ?: 0), requestTimeoutMs)
        var last: Exception? = null
        val attempts = if (retry) 2 else 1
        for (attempt in 0 until attempts) {
            try {
                val response = exchange(request, timeoutMs, sink)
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
    private suspend fun exchange(request: SyncHttpRequest, timeoutMs: Long, sink: ((Int, Map<String, String>) -> java.io.OutputStream?)? = null): SyncHttpResponse {
        val gate = CompletableDeferred<Unit>()
        inFlight += gate
        try {
            val response = withTimeoutOrNull(timeoutMs) {
                coroutineScope {
                    val call = async { if (sink == null) transport.execute(request) else transport.executeTo(request, sink) }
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
    var offset: Long? = null
    var json = false
    try {
        val body = parseJson(response.body.toString(StandardCharsets.UTF_8)) as? JsonValue.Obj
        if (body != null) {
            json = true
            body.string("error")?.let { message = it }
            entry = body.obj("entry")?.toEntry()
            body.string("reason")?.trim()?.lowercase()?.ifEmpty { null }?.let { reason = it }
            offset = body.double("offset")?.toLong()?.takeIf { it >= 0 }
        }
    } catch (_: Exception) {
        // Not JSON.
    }
    val retryAfter = if (response.status == 429 || response.status == 503) parseRetryAfterMs(header(response.headers, "retry-after")) else null
    if (response.status == 426) message = SYNC_UPGRADE_REQUIRED_MESSAGE
    if (response.status == 413) message = SYNC_FILE_TOO_LARGE_MESSAGE
    return SyncApiError(response.status, message, entry, reason, retryAfter).also { error ->
        error.uploadOffset = offset
        error.notJson = !json
        if (response.status == 409) {
            runCatching {
                val body = parseJson(response.body.toString(StandardCharsets.UTF_8)) as? JsonValue.Obj
                error.blockingDevices = parseBlocking(body?.array("blocking") ?: body?.obj("fanote")?.array("blocking"))
                error.fanoteState = (body?.obj("fanote") ?: body?.obj("formats")?.obj("fanote"))?.let(::parseFanoteState)
            }
        }
    }
}

private val FANOTE_STEPS = setOf("request", "claim", "heartbeat", "progress", "release", "done", "abort", "revert")

private fun parseBlocking(items: JsonValue.Arr?): List<FanoteBlockingDevice> = items?.items.orEmpty().mapNotNull { item ->
    val obj = item as? JsonValue.Obj ?: return@mapNotNull null
    FanoteBlockingDevice(
        id = obj.string("deviceId") ?: obj.string("id").orEmpty(),
        name = obj.string("name").orEmpty(),
        platform = obj.string("platform").orEmpty(),
        lastSeenAt = obj.string("lastSeenAt").orEmpty(),
        product = obj.string("product"),
        version = obj.string("version"),
        reason = obj.string("reason").orEmpty(),
    )
}

/** The full view (`leader` is an object) or the short form of `GET /account` (`leader` is the device id). */
internal fun parseFanoteState(obj: JsonValue.Obj): FanoteFormatState {
    val progress = obj.obj("progress")
    return FanoteFormatState(
        state = obj.string("state") ?: "none",
        leader = obj.string("leader") ?: obj.obj("leader")?.string("deviceId"),
        leaseUntil = obj.string("leaseUntil"),
        leaseActive = obj.bool("leaseActive") ?: false,
        youAreLeader = obj.bool("youAreLeader") ?: false,
        enabled = obj.bool("enabled") ?: false,
        ready = obj.bool("ready") ?: false,
        gate = obj.bool("gate") ?: false,
        leaseMs = obj.double("leaseMs")?.toLong()?.takeIf { it > 0 } ?: 900_000L,
        epoch = obj.double("epoch")?.toLong() ?: 0L,
        migrationId = obj.string("migrationId"),
        progressDone = progress?.double("done")?.toLong(),
        progressTotal = progress?.double("total")?.toLong(),
        blocking = parseBlocking(obj.array("blocking")),
        revertedAt = obj.string("revertedAt"),
    )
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

/** What [SyncApi.downloadToFile] left in its file. */
sealed class FileDownload {
    data class Deleted(val revision: Long) : FileDownload()

    /** The file holds the whole ciphertext of [revision] ([size] bytes), [resumedFrom] of them from an earlier attempt. */
    data class Blob(val revision: Long, val meta: String, val sha256: String, val resumedFrom: Long, val size: Long) : FileDownload()
}

sealed class DownloadResult {
    data class Deleted(val revision: Long) : DownloadResult()
    data class Blob(val revision: Long, val meta: String, val sha256: String, val bytes: ByteArray) : DownloadResult()
}

package ch.fasrv.fanotes

import android.content.Context
import ch.fasrv.fanotes.famd.FAMD_EXTENSION
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.famd.companionPath
import ch.fasrv.fanotes.desk.ChromeText
import ch.fasrv.fanotes.desk.chromeFormat
import ch.fasrv.fanotes.share.PROFILE_SERVER_THEMES
import ch.fasrv.fanotes.share.ProfileException
import ch.fasrv.fanotes.share.ProfileNoteSource
import ch.fasrv.fanotes.share.PublicProfile
import ch.fasrv.fanotes.share.SHARE_MAX_NOTES
import ch.fasrv.fanotes.share.ShareException
import ch.fasrv.fanotes.share.ShareHttpRequest
import ch.fasrv.fanotes.share.ShareHttpResponse
import ch.fasrv.fanotes.share.ShareLinkRecord
import ch.fasrv.fanotes.share.ShareMode
import ch.fasrv.fanotes.share.ShareNote
import ch.fasrv.fanotes.share.ShareTransport
import ch.fasrv.fanotes.share.claimUsername
import ch.fasrv.fanotes.share.createProfileOwnerId
import ch.fasrv.fanotes.share.createShareId
import ch.fasrv.fanotes.share.createShareOwnerKey
import ch.fasrv.fanotes.share.fetchPublicProfile
import ch.fasrv.fanotes.share.forgetArchive
import ch.fasrv.fanotes.share.isNoteOf
import ch.fasrv.fanotes.share.liveSharesFor
import ch.fasrv.fanotes.share.markShareStopped
import ch.fasrv.fanotes.share.normalizeUsername
import ch.fasrv.fanotes.share.parseShareDirectory
import ch.fasrv.fanotes.share.profileViewUrl
import ch.fasrv.fanotes.share.publishProfile
import ch.fasrv.fanotes.share.publishShare
import ch.fasrv.fanotes.share.rememberConverted
import ch.fasrv.fanotes.share.rememberShare
import ch.fasrv.fanotes.share.serializeShareDirectory
import ch.fasrv.fanotes.share.shareNoteFrom
import ch.fasrv.fanotes.share.shareStillActive
import ch.fasrv.fanotes.share.tellsNoteApart
import ch.fasrv.fanotes.share.stopShare
import ch.fasrv.fanotes.share.withOwnerKeys
import ch.fasrv.fanotes.share.unpublishProfile
import ch.fasrv.fanotes.share.usernameProblem
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import okhttp3.MediaType.Companion.toMediaType
import ch.fasrv.fanotes.net.httpsOnly
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.util.concurrent.TimeUnit

/** Blocking HTTP for the share and profile calls. Always called on an IO dispatcher. */
class OkHttpShareTransport(
    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .httpsOnly()
        .build(),
) : ShareTransport {
    override fun exchange(request: ShareHttpRequest): ShareHttpResponse {
        val body = when (request.method) {
            "GET", "DELETE", "HEAD" -> null
            else -> request.body.toRequestBody("application/json; charset=utf-8".toMediaType())
        }
        val builder = Request.Builder().url(request.url).method(request.method, body).header("Cache-Control", "no-store")
        request.headers.forEach { (name, value) -> if (!name.equals("Content-Type", true)) builder.header(name, value) }
        try {
            client.newCall(builder.build()).execute().use { response ->
                return ShareHttpResponse(response.code, response.body?.string().orEmpty())
            }
        } catch (error: ch.fasrv.fanotes.net.CleartextRefusedException) {
            throw ShareException(ch.fasrv.fanotes.net.HTTPS_REQUIRED_MESSAGE)
        } catch (error: IOException) {
            throw ShareException("Der Freigabe-Server ist nicht erreichbar.")
        }
    }
}

/** What the share dialog shows. [rootPath] is a note or a folder of the vault. */
data class ShareDialogState(
    val rootPath: String,
    val isFolder: Boolean,
    val busy: Boolean = false,
    val error: String? = null,
    val created: ShareLinkRecord? = null,
)

data class ProfileState(
    val username: String = "",
    val claimed: Boolean = false,
    val public: Boolean = false,
    val busy: Boolean = false,
    val message: String? = null,
    val overview: PublicProfile? = null,
)

/** The result of a slow request, with the username as it was typed while the request ran (not the snapshot taken before). */
/**
 * Folds the result of the profile page check into the state. Only a definitive answer from the server
 * (page found, or 404 / not public) may change the stored switch; an unreachable server or an error
 * response keeps the last known state and shows a short hint.
 */
internal fun applyOverviewFetch(current: ProfileState, result: Result<PublicProfile?>): ProfileState {
    if (result.isFailure) return current.copy(message = "Das Profil konnte nicht geprüft werden. Der letzte Stand bleibt erhalten.")
    val overview = result.getOrNull()
    return current.copy(overview = overview, public = if (overview == null) false else current.public)
}

internal fun keepTypedUsername(result: ProfileState, current: ProfileState): ProfileState = result.copy(username = current.username)

/**
 * What an upload of a note or folder sends. [file] is the note's file (empty for a folder or when nothing is sent),
 * [identity] the archive's, if it is one, [otherArchive] an archive that has the note's old name although the note is
 * still a file of its own; [source] and [sourceStamp] are that file's proof ([ShareLinkRecord.source]).
 */
internal data class ShareContent(
    val notes: List<ShareNote>,
    val file: String = "",
    val otherArchive: String = "",
    val identity: String = "",
    val source: String = "",
    val sourceStamp: String = "",
)

/**
 * SHA-256 of vault files by size and time: a big PDF is not read again because the handwriting beside it changed.
 * Kept for the process only.
 */
private val fileHashes = java.util.concurrent.ConcurrentHashMap<String, Pair<String, String>>()

private fun cachedSha256(vault: ch.fasrv.fanotes.vault.VaultIo, path: String): String? {
    val stamp = ch.fasrv.fanotes.vault.contentStamp(vault, mapOf("" to path))
    val key = "${System.identityHashCode(vault)}:$path"
    if (stamp.isNotEmpty()) fileHashes[key]?.takeIf { it.first == stamp }?.let { return it.second }
    val hash = ch.fasrv.fanotes.vault.fileSha256(vault, path) ?: return null
    if (stamp.isNotEmpty()) fileHashes[key] = stamp to hash
    return hash
}

/**
 * The proof and stamp of the loose note at [file], to be taken before [note] is read: a change in between is then seen
 * next time. A stamp [record] already has is not hashed again. The second value is null when the files cannot be
 * hashed now: that says nothing about the note.
 */
private fun looseSource(
    vault: ch.fasrv.fanotes.vault.VaultIo,
    file: String,
    record: ShareLinkRecord?,
    note: () -> ShareNote,
): Pair<ShareNote?, Pair<String, String>?> {
    val files = ch.fasrv.fanotes.vault.looseContentFiles(vault, file)
    val stamp = ch.fasrv.fanotes.vault.contentStamp(vault, files)
    if (stamp.isNotEmpty() && stamp == record?.sourceStamp) return null to (record.source to stamp)
    val proof = ch.fasrv.fanotes.vault.looseContentProof(vault, files) { cachedSha256(vault, it) }
    val read = note()
    return read to proof?.let { (if (tellsNoteApart(read)) it else "") to stamp }
}

/**
 * The notes below [rootPath]: the note itself, or every Markdown note of the folder, converted ones too. What is
 * sent is the text and the handwriting, never the archive, under the path the note has on every device (`X.md`).
 * That path is only sent: the note is read from its real file. An `X.md` beside `X.fanote` is a note of its own.
 *
 * Uploads happen on their own, so nothing here guesses ([ch.fasrv.fanotes.vault.shareFileOf]): a note that is unknown,
 * gone, or another one than [record] was made for gives no notes, and one that cannot be read completely throws, so
 * the server keeps the last version. [record] is null for a new link.
 */
internal fun shareContentOf(
    vault: ch.fasrv.fanotes.vault.VaultIo,
    store: ch.fasrv.fanotes.vault.NoteStore,
    rootPath: String,
    isFolder: Boolean,
    record: ShareLinkRecord? = null,
): ShareContent {
    if (!isFolder) {
        val root = rootPath.trim('/')
        val file = ch.fasrv.fanotes.vault.shareFileOf(vault, root, record?.archive.orEmpty(), record?.otherArchive.orEmpty()) ?: return ShareContent(emptyList())
        val other = if (file != root) "" else ch.fasrv.fanotes.vault.noteAliases(vault)[root]?.takeIf { vault.exists(it) }.orEmpty()
        val path = ch.fasrv.fanotes.vault.notePathOutside(vault, root)
        val read = { shareNoteOf(store, file, path) }
        val (first, source) = if (ch.fasrv.fanotes.vault.isFanotePath(file)) null to ("" to "") else looseSource(vault, file, record, read)
        val note = first ?: read()
        // Asked after the text is read: had another note taken the path in between, its identity would not match.
        val identity = if (!ch.fasrv.fanotes.vault.isFanotePath(file)) "" else {
            ch.fasrv.fanotes.vault.archiveIdentity(vault, file) ?: throw unreadable(file)
        }
        if (identity.isNotEmpty() && record?.isNoteOf(identity) { ch.fasrv.fanotes.vault.archiveContentProof(vault, file) } == false) return ShareContent(emptyList())
        return ShareContent(listOf(note), file, other, identity, source?.first.orEmpty(), source?.second.orEmpty())
    }
    val prefix = rootPath.trim('/') + "/"
    val below = vault.walkFiles().filter { it.path.startsWith(prefix) }
    // An archive that cannot say what it holds would silently drop out of the link: it may be a note.
    below.firstOrNull { !it.directory && ch.fasrv.fanotes.vault.isFanotePath(it.path) && ch.fasrv.fanotes.vault.isVisibleNotePath(it.path) && ch.fasrv.fanotes.vault.fanoteKindOf(vault, it) == null }
        ?.let { throw unreadable(it.path) }
    return ShareContent(
        ch.fasrv.fanotes.vault.markdownNoteFiles(vault, below)
            .sortedBy { it.textPath }
            .take(SHARE_MAX_NOTES + 1)
            .map { shareNoteOf(store, it.path, it.textPath) },
    )
}

internal fun shareNotesOf(vault: ch.fasrv.fanotes.vault.VaultIo, store: ch.fasrv.fanotes.vault.NoteStore, rootPath: String, isFolder: Boolean): List<ShareNote> =
    shareContentOf(vault, store, rootPath, isFolder).notes

private fun unreadable(file: String) = ShareException(
    chromeFormat("„{1}“ konnte nicht gelesen werden. Es wurde nichts gesendet.", file.substringAfterLast('/').take(60)) { ChromeText.ui(it) },
)

private fun shareNoteOf(store: ch.fasrv.fanotes.vault.NoteStore, file: String, path: String): ShareNote = try {
    val open = store.peekExactNote(file)
    val markdown = open.markdown.replace(Regex("<!--\\s*fanotes-ink:[a-zA-Z0-9_-]+\\s*-->\\n?"), "").trimEnd() + "\n"
    shareNoteFrom(path, markdown, open.document, open.payload)
} catch (_: Exception) {
    throw unreadable(file)
} catch (_: OutOfMemoryError) {
    throw unreadable(file)
}

/**
 * Note links and the public profile, on top of the pure code in `ch.fasrv.fanotes.share`. Links are listed in a
 * private preferences file of this device: the server cannot list them (the link id is the capability).
 */
class ShareService(
    context: Context,
    private val graph: AppGraph,
    private val transport: ch.fasrv.fanotes.share.ShareTransport = OkHttpShareTransport(),
    /** How long a burst of saves is collected before a live link is uploaded again. */
    private val liveDelayMs: Long = 8_000,
) {
    private val prefs = context.getSharedPreferences("fanotes-share", Context.MODE_PRIVATE)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    val shares = MutableStateFlow(parseShareDirectory(prefs.getString("directory", null)))

    init {
        // Links made before owner keys get one now; the server adopts it with the link's next change or stop.
        changeShares { withOwnerKeys(it) }
        // Links from before belong to the vault that is open; not while its folder is gone and another stands in.
        if (!graph.vaultPermissionLost) changeShares { list -> list.map { if (it.vault.isEmpty()) it.copy(vault = graph.vaultId) else it } }
    }

    val dialog = MutableStateFlow<ShareDialogState?>(null)
    val profile = MutableStateFlow(
        ProfileState(
            username = prefs.getString("profile-name", "").orEmpty(),
            claimed = prefs.getBoolean("profile-claimed", false),
            public = prefs.getBoolean("profile-public", false),
        ),
    )

    private val liveJobs = HashMap<String, Job>()

    private val checkLock = Any()
    private val checkQueued = java.util.concurrent.atomic.AtomicBoolean()

    init {
        // Links from before learn which note they mean as early as possible, before another one can take its path.
        synced()
    }

    /** Files changed: each live link looks at its note again, so what it knows of it stays current. */
    fun synced() {
        if (shares.value.none { it.mode == ShareMode.LIVE && !it.stopped }) return
        if (!checkQueued.compareAndSet(false, true)) return
        scope.launch {
            checkQueued.set(false)
            runCatching { checkTargets() }
        }
    }

    /** Every change of the list: uploads, the conversion and the screen all change it, each from its own thread. */
    @Synchronized
    private fun changeShares(durably: Boolean = false, change: (List<ShareLinkRecord>) -> List<ShareLinkRecord>) {
        val next = change(shares.value)
        if (next == shares.value) return
        shares.value = next
        val edit = prefs.edit().putString("directory", serializeShareDirectory(next))
        if (durably) edit.commit() else edit.apply()
    }

    private fun changeShare(id: String, change: (ShareLinkRecord) -> ShareLinkRecord) =
        changeShares { list -> list.map { if (it.id == id) change(it) else it } }

    fun openDialog(rootPath: String, isFolder: Boolean = false) {
        dialog.value = ShareDialogState(rootPath.trim('/'), isFolder)
    }

    fun closeDialog() {
        dialog.value = null
    }

    private fun contentOf(open: AppGraph.BoundVault, rootPath: String, isFolder: Boolean, record: ShareLinkRecord? = null) =
        shareContentOf(open.io, open.store, rootPath, isFolder, record)

    /**
     * The record after [content] went out for [rootPath], made from the record [before] it was read: the link now
     * follows that file. A conversion that ran meanwhile wrote a newer archive; that one stays.
     */
    private fun ShareLinkRecord.sent(before: ShareLinkRecord, content: ShareContent): ShareLinkRecord {
        val root = rootPath.trim('/')
        val next = copy(notUpdated = false, targetUnknown = false, inkCut = content.notes.any { it.inkCut }, textCut = content.notes.any { it.textCut })
        return when {
            content.file.isEmpty() || archive != before.archive -> next
            content.file != root -> next.copy(archive = content.file, identity = content.identity)
            ch.fasrv.fanotes.vault.isFanotePath(root) -> next.copy(identity = content.identity)
            else -> next.copy(archive = "", otherArchive = content.otherArchive, source = content.source, sourceStamp = content.sourceStamp)
        }
    }

    /** The automatic upload sent nothing; [unknown]: only because the note was not found. */
    private fun ShareLinkRecord.missed(unknown: Boolean) =
        copy(notUpdated = true, targetUnknown = unknown && (!notUpdated || targetUnknown))

    /** A shared note is its own root, under the path it was sent with. */
    private fun sentRoot(rootPath: String, isFolder: Boolean, notes: List<ShareNote>) = if (isFolder) rootPath else notes.firstOrNull()?.path ?: rootPath

    fun publish(mode: ShareMode) {
        val state = dialog.value ?: return
        if (state.busy) return
        dialog.value = state.copy(busy = true, error = null, created = null)
        scope.launch {
            val next = try {
                val open = graph.boundVault()
                val content = contentOf(open, state.rootPath, state.isFolder)
                val notes = content.notes
                val made = publishShare(transport, createShareId(), mode, state.rootPath, notes, isoNow(), ownerKey = createShareOwnerKey(), sentRoot = sentRoot(state.rootPath, state.isFolder, notes))
                val record = made.sent(made, content).copy(vault = open.id)
                changeShares { rememberShare(it, record) }
                state.copy(busy = false, created = record)
            } catch (error: ShareException) {
                state.copy(busy = false, error = error.message)
            } catch (error: Exception) {
                state.copy(busy = false, error = "Die Freigabe ist fehlgeschlagen.")
            }
            if (dialog.value?.rootPath == state.rootPath) dialog.value = next
        }
    }

    fun stop(id: String, onDone: (String) -> Unit = {}) {
        scope.launch {
            val text = try {
                stopShare(transport, id, ownerKey = shares.value.firstOrNull { it.id == id }?.ownerKey.orEmpty())
                changeShares { markShareStopped(it, id) }
                "Freigabe beendet."
            } catch (error: ShareException) {
                error.message ?: "Freigabe konnte nicht beendet werden."
            }
            if (dialog.value?.created?.id == id && text == "Freigabe beendet.") dialog.value = dialog.value?.copy(created = null)
            onDone(text)
        }
    }

    fun forget(id: String) {
        changeShares { list -> list.filter { it.id != id } }
    }

    /** Asks the server which remembered links still answer, and marks the ended ones and those whose note is unknown. */
    fun checkLinks() {
        scope.launch {
            checkTargets()
            val ended = shares.value.filter { !it.stopped }.take(30)
                .filter { runCatching { shareStillActive(transport, it.id) }.getOrNull() == false }
                .map { it.id }.toSet()
            changeShares { list -> list.map { if (it.id in ended) it.copy(stopped = true) else it } }
        }
    }

    /**
     * What each live link means now. One whose note is still a file of its own remembers its bytes; one whose note was
     * found through the alias list remembers that archive at once, if those bytes prove it: the list can change later.
     * One whose note or folder cannot be told apart gets nothing from any save, so no upload would say so: its state
     * does, until it is found again.
     */
    private fun checkTargets(): Unit = synchronized(checkLock) {
        val open = graph.boundVault()
        for (share in shares.value.filter { it.mode == ShareMode.LIVE && !it.stopped }) {
            val known = runCatching {
                if (share.kind == "folder") return@runCatching share.vault == open.id && open.io.exists(share.rootPath.trim('/'))
                val file = fileOf(open, share) ?: return@runCatching false
                if (!ch.fasrv.fanotes.vault.isFanotePath(file)) {
                    if (file == share.rootPath.trim('/')) rememberSource(open, share, file)
                    return@runCatching true
                }
                val identity = ch.fasrv.fanotes.vault.archiveIdentity(open.io, file)
                if (identity == null || !share.isNoteOf(identity) { ch.fasrv.fanotes.vault.archiveContentProof(open.io, file) }) return@runCatching false
                if (share.identity.isEmpty()) changeShare(share.id) { now ->
                    if (now.identity.isNotEmpty() || now.archive != share.archive) now
                    else now.copy(archive = if (file == now.rootPath.trim('/')) now.archive else file, identity = identity)
                }
                true
            }.getOrDefault(false)
            changeShare(share.id) { now ->
                when {
                    known -> if (now.targetUnknown) now.copy(notUpdated = false, targetUnknown = false) else now
                    // The conversion changed the record while it was looked at: the next look decides.
                    now.archive != share.archive -> now
                    else -> now.missed(unknown = true)
                }
            }
        }
    }

    private fun rememberSource(open: AppGraph.BoundVault, share: ShareLinkRecord, file: String) {
        // A note that cannot be read now (a drive that does not answer) keeps what is known: it is read again next
        // time, and an upload renews the proof before a newer text goes out.
        val (proof, stamp) = runCatching {
            looseSource(open.io, file, share) { shareNoteOf(open.store, file, file) }.second
        }.getOrNull() ?: return
        changeShare(share.id) { if (it.archive.isEmpty()) it.copy(source = proof, sourceStamp = stamp) else it }
    }

    /** The file [share] means in the open vault, or null: unknown, or the link belongs to another vault. */
    private fun fileOf(open: AppGraph.BoundVault, share: ShareLinkRecord) =
        if (share.vault != open.id) null else ch.fasrv.fanotes.vault.shareFileOf(open.io, share.rootPath, share.archive, share.otherArchive)

    /** A note was saved: its live links are uploaded again, once for a burst of saves. */
    fun noteSaved(path: String) {
        if (shares.value.none { it.mode == ShareMode.LIVE && !it.stopped }) return
        val notePath = if (path.endsWith(FAMD_EXTENSION)) {
            listOf(companionPath(path, ".md"), path).firstOrNull { graph.vault.exists(it) } ?: path
        } else {
            path
        }
        scope.launch {
            checkTargets()
            val open = graph.boundVault()
            for (share in liveSharesFor(shares.value.filter { it.vault == open.id }, notePath) { runCatching { fileOf(open, it) }.getOrNull() }) {
                synchronized(liveJobs) {
                    liveJobs[share.id]?.cancel()
                    liveJobs[share.id] = scope.launch {
                        delay(liveDelayMs)
                        refreshLive(share.id)
                    }
                }
            }
        }
    }

    /** Sends the link's notes as they are now. When that cannot be done for sure, the server keeps the last version. */
    private fun refreshLive(id: String) {
        // The record as it is now: the conversion may have changed it since the save.
        val share = shares.value.firstOrNull { it.id == id && it.mode == ShareMode.LIVE && !it.stopped } ?: return
        runCatching {
            // The vault may have changed while the upload waited.
            val open = graph.boundVault()
            if (share.vault != open.id) {
                changeShare(id) { it.missed(unknown = true) }
                return
            }
            val content = contentOf(open, share.rootPath, share.kind == "folder", share)
            val notes = content.notes
            if (notes.isEmpty()) {
                changeShare(id) { it.missed(unknown = true) }
                return
            }
            publishShare(transport, id, ShareMode.LIVE, share.rootPath, notes, isoNow(), ownerKey = share.ownerKey, sentRoot = sentRoot(share.rootPath, share.kind == "folder", notes))
            changeShare(id) { it.sent(share, content) }
        }.onFailure { error ->
            // 410: the link was stopped on another device. Remember it so the list is honest.
            if (error is ShareException && error.status == 410) changeShares { markShareStopped(it, id) }
            else changeShare(id) { it.missed(unknown = false) }
        }
    }

    fun refreshAllLive() {
        scope.launch { shares.value.filter { it.mode == ShareMode.LIVE && !it.stopped }.take(10).forEach { refreshLive(it.id) } }
    }

    /**
     * The conversion's hooks, plus this device's note links learning where each converted note of [vault] went. They
     * learn it only once the old file is gone: while it is there, it is the newer text.
     */
    fun rememberingConversion(
        vault: String,
        io: ch.fasrv.fanotes.vault.VaultIo,
        hooks: ch.fasrv.fanotes.vault.MigrationSyncHooks,
    ): ch.fasrv.fanotes.vault.MigrationSyncHooks = object : ch.fasrv.fanotes.vault.MigrationSyncHooks by hooks {
        override fun legacyGone(legacy: String, archive: String) {
            val linked = shares.value.any { !it.stopped && it.vault == vault && it.rootPath.trim('/') == legacy.trim('/') }
            if (linked) {
                // This conversion made the archive from the file the link meant: no further proof is needed.
                val identity = runCatching { ch.fasrv.fanotes.vault.archiveIdentity(io, archive) }.getOrNull().orEmpty()
                changeShares(durably = true) { rememberConverted(it, vault, legacy, archive, identity) }
            }
            hooks.legacyGone(legacy, archive)
        }

        override fun legacyRestored(legacy: String) {
            changeShares(durably = true) { forgetArchive(it, vault, legacy) }
            hooks.legacyRestored(legacy)
        }
    }

    // ---- profile ----

    private fun ownerId(): String {
        val saved = prefs.getString("profile-owner", null)
        if (saved != null && ch.fasrv.fanotes.share.isProfileOwnerId(saved)) return saved
        return createProfileOwnerId().also { prefs.edit().putString("profile-owner", it).apply() }
    }

    private fun saveProfile(next: ProfileState) {
        profile.value = next
        prefs.edit()
            .putString("profile-name", next.username)
            .putBoolean("profile-claimed", next.claimed)
            .putBoolean("profile-public", next.public)
            .apply()
    }

    fun setUsernameDraft(value: String) {
        profile.value = profile.value.copy(username = value.take(40), message = null)
    }

    fun profileLink(): String? = normalizeUsername(profile.value.username)?.takeIf { profile.value.claimed }?.let { profileViewUrl(it) }

    private fun failure(error: Exception, fallback: String) = when (error) {
        is ProfileException, is ShareException -> error.message ?: fallback
        else -> fallback
    }

    fun claim() {
        val draft = profile.value
        usernameProblem(draft.username)?.let {
            profile.value = draft.copy(message = it)
            return
        }
        profile.value = draft.copy(busy = true, message = null)
        scope.launch {
            val next = try {
                val joined = isoNow()
                val claim = claimUsername(transport, draft.username, ownerId(), joined)
                saveProfile(ProfileState(claim.username, claimed = true, public = claim.public, message = "Benutzername gespeichert."))
                profile.value
            } catch (error: Exception) {
                draft.copy(busy = false, message = failure(error, "Der Benutzername konnte nicht gespeichert werden."))
            }
            profile.value = next.copy(busy = false)
        }
    }

    /** Switch on: publish the numbers. Switch off: take the page down. */
    fun setPublic(enabled: Boolean) {
        val draft = profile.value
        val name = normalizeUsername(draft.username)
        if (name == null || !draft.claimed) {
            profile.value = draft.copy(message = "Zuerst einen Benutzernamen festlegen.")
            return
        }
        profile.value = draft.copy(busy = true, message = null)
        scope.launch {
            val next = try {
                if (enabled) {
                    val overview = publishProfile(transport, name, ownerId(), loadNotes(), theme = theme(), accent = graph.readDesk()["accent"], accentSecondary = graph.readDesk()["accent-secondary"])
                    draft.copy(public = true, busy = false, overview = overview, message = "Profil ist öffentlich.")
                } else {
                    unpublishProfile(transport, name, ownerId())
                    draft.copy(public = false, busy = false, overview = null, message = "Profil ist nicht mehr öffentlich.")
                }
            } catch (error: Exception) {
                draft.copy(busy = false, message = failure(error, "Die Übersicht konnte nicht gespeichert werden."))
            }
            saveProfile(keepTypedUsername(next, profile.value))
        }
    }

    fun loadOverview() {
        val draft = profile.value
        val name = normalizeUsername(draft.username) ?: return
        if (!draft.claimed) return
        scope.launch {
            val result = runCatching { fetchPublicProfile(transport, name) }
            val before = profile.value
            val next = applyOverviewFetch(before, result)
            if (next.public != before.public) saveProfile(next) else profile.value = next
        }
    }

    private fun theme(): String? = graph.readDesk()["theme"]?.takeIf { it in PROFILE_SERVER_THEMES }

    /** Counts and dates of every Markdown note. Only the page statistics are read, never the text. */
    private fun loadNotes(): List<ProfileNoteSource> {
        val out = ArrayList<ProfileNoteSource>()
        for (note in ch.fasrv.fanotes.vault.markdownNoteFiles(graph.vault)) {
            val stats = ch.fasrv.fanotes.vault.pageStatsOf(graph.vault, note)?.let { ch.fasrv.fanotes.desk.parsePageStats(it) }
            out += ProfileNoteSource(
                createdAt = stats?.createdAt,
                modifiedAt = stats?.modifiedAt,
                firstOpenedAt = stats?.firstOpenedAt,
                lastOpenedAt = stats?.lastOpenedAt,
                lastSavedAt = stats?.lastSavedAt,
                dwellMs = stats?.dwellMs ?: 0,
                activeDays = stats?.activeDays.orEmpty(),
            )
        }
        return out
    }

    /** After a vault change the public numbers are refreshed when the page is public (at most once a day). */
    fun refreshPublicOverview() {
        val state = profile.value
        if (!state.public || !state.claimed) return
        val last = prefs.getLong("profile-refreshed", 0)
        if (System.currentTimeMillis() - last < 24 * 3_600_000L) return
        prefs.edit().putLong("profile-refreshed", System.currentTimeMillis()).apply()
        scope.launch {
            runCatching {
                val name = normalizeUsername(state.username) ?: return@launch
                val notes = loadNotes()
                if (notes.isNotEmpty()) publishProfile(transport, name, ownerId(), notes, theme = theme(), accent = graph.readDesk()["accent"], accentSecondary = graph.readDesk()["accent-secondary"])
            }
        }
    }
}

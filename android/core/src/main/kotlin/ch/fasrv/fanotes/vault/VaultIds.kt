package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.io.File
import java.security.MessageDigest

/**
 * The one name a vault has for everything kept per vault (working copies, sync state, workspace, statistics …).
 * The same folder must get the same id in the session that chose it and after every restart.
 */
fun vaultFingerprint(value: String): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(value.toByteArray())
    return digest.joinToString("") { "%02x".format(it) }.take(32)
}

/** Id of a folder chosen through the system picker (the address of its tree). */
fun safVaultId(treeUri: String): String = vaultFingerprint(treeUri)

/** Id of a folder on the device's own storage. */
fun directoryVaultId(absolutePath: String): String = vaultFingerprint(absolutePath)

/** Where the working copies of a vault are kept (`fanote-work/<fingerprint of the id>`). */
fun fanoteWorkRoot(noBackupDir: File, vaultId: String): File = File(noBackupDir, "fanote-work/" + vaultFingerprint(vaultId))

/** Where the sync state of a vault is kept. */
fun syncStateFile(stateDir: File, vaultId: String): File = File(stateDir, vaultFingerprint(vaultId) + ".json")

/**
 * Versions up to 2026-12 gave a folder chosen in the running session the raw tree address as id, and the fingerprint of
 * it only after the next start. What that session kept lives under the fingerprint of the address: working copies in
 * `fanote-work/<fp(address)>`, sync state in `<fp(address)>.json`.
 */
fun legacySafWorkRoot(noBackupDir: File, treeUri: String): File = fanoteWorkRoot(noBackupDir, treeUri)

fun legacySafSyncStateFile(stateDir: File, treeUri: String): File = syncStateFile(stateDir, treeUri)

/**
 * Takes the sync state the first session of a chosen folder left under the old name over to the right one, only when
 * none exists under the right name (that one is newer: it is what every later start used). [exists] tells whether a
 * path is in the vault now.
 *
 * Field by field (the list `encodeState` writes in SyncEngine):
 * - account, last sync time: taken. A state of another shape, version or without an account is left alone.
 * - files (the base of every tracked file): taken. Without it a file both sides hold would be seen as new on both and
 *   differing copies would become conflict copies. A tracked file that is missing here and has no mark below is fetched
 *   again from the server, never deleted there.
 * - conversionDeletes (legacy notes a `.fanote` conversion removed, with their archive): taken only for entries whose
 *   archive is in the vault now. Without the mark the engine would see `X.md` as vanished and bring it back beside its
 *   `X.fanote`. Without the archive the old file simply comes back, as it would today.
 * - metaBases (merge bases of `.fanotes/` data): taken for tracked files; an older base only makes the merge compare
 *   with the last synced version, as it always does.
 * - conflicts: only those whose conflict copy is still in the vault (the list is shown to the user).
 * - cursor: starts at 0, so every remote entry is looked at again and nothing stays skipped.
 * - NOT taken: pendingDeletes (a delete written down in an old session could hit a note the user has brought back
 *   since; the price is that a note deleted or renamed in that session before it synced comes back once from the server,
 *   never lost), uploads (a started chunked upload is abandoned on the server and the file is sent again in full),
 *   skipped/largeWaiting/largeRescan (the cursor reset lists them again), tooLarge (a refused file is offered once more
 *   and refused again), excluded (null: a folder that syncs again is pulled in full), foreignVault/foreignAccountId
 *   (a state held for another account is never adopted: the whole state is left alone).
 *   The engine's record of uploads without an answer lies beside the state in a slot named after the vault id and is NOT taken
 *   either: it speaks of what the session under the old name sent, and without it a clash keeps both versions.
 * (Desktop-only fields such as pending renames and name twins do not exist in this state.)
 */
fun adoptLegacySyncState(old: File, current: File, vaultLists: () -> Boolean = { true }, exists: (String) -> Boolean = { false }): Boolean {
    if (!old.isFile || current.exists() || old == current) return false
    val parsed = runCatching { parseJson(old.readText()) as? JsonValue.Obj }.getOrNull() ?: return false
    if (parsed.double("version") != 1.0 || parsed.string("accountId").isNullOrBlank() || parsed.obj("files") == null) return false
    if (parsed.string("foreignVault") != null || parsed.string("foreignAccountId") != null) return false
    val files = parsed.obj("files")!!
    // The folder must be readable now. A check that fails (a slow or unreadable provider) adopts nothing and leaves the old
    // file for the next start: marks dropped for good would bring every converted `X.md` back beside its `X.fanote`.
    val checks = try {
        val archives = parsed.obj("conversionDeletes")?.fields.orEmpty().mapNotNull { (path, value) -> (value as? JsonValue.Str)?.value?.let { path to (it to exists(it)) } }
        val copies = parsed.array("conflicts")?.items.orEmpty().map { item -> item to ((item as? JsonValue.Obj)?.string("copyPath")?.let { exists(it) } == true) }
        archives to copies
    } catch (_: Throwable) {
        return false
    }
    val (archives, copies) = checks
    if (archives.isNotEmpty() && archives.none { it.second.second }) {
        // Every archive "missing": true only if the folder really lists other things; an empty or unlistable folder is unreadable.
        val listed = runCatching { vaultLists() }.getOrDefault(false)
        if (!listed) return false
    }
    val kept = JsonValue.Obj()
    kept.put("version", jsonNumber(1.0))
    kept.put("accountId", parsed["accountId"])
    kept.put("cursor", jsonNumber(0.0))
    kept.put("lastSyncAt", parsed["lastSyncAt"])
    kept.put("files", files)
    kept.put("conflicts", JsonValue.Arr(copies.filter { it.second }.map { it.first }.toMutableList()))
    kept.put("pendingDeletes", JsonValue.Arr())
    kept.put("skipped", JsonValue.Arr())
    val marks = JsonValue.Obj()
    for ((path, check) in archives) if (check.second) marks.put(path, JsonValue.Str(check.first))
    if (marks.fields.isNotEmpty()) kept.put("conversionDeletes", marks)
    val bases = JsonValue.Obj()
    for ((path, value) in parsed.obj("metaBases")?.fields.orEmpty()) if (files.fields.containsKey(path)) bases.put(path, value)
    if (bases.fields.isNotEmpty()) kept.put("metaBases", bases)
    current.parentFile?.mkdirs()
    writeFileAtomically(current, kept.stringify().encodeToByteArray())
    return true
}

/**
 * A leftover working-copy folder under the old name of one vault, kept together with the vault it belongs to. It is
 * recovered only into that vault: after a switch to another vault it is refused, never packed into the new one (where it
 * would become a conflict copy of a note of the same name and travel to the other account).
 */
class LegacyLeftover(val vaultId: String, val io: VaultIo, val root: File) {
    /** Null when the present vault is not the one this belongs to. */
    fun recover(presentVaultId: String, presentIo: VaultIo, options: FanoteWorkspaceOptions): Map<String, FanotePackResult>? {
        if (presentVaultId != vaultId || presentIo !== io) return null
        return FanoteWorkspace(io, root, options).recover()
    }
}

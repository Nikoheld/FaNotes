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
 * none exists under the right name (that one is newer: it is what every later start used).
 *
 * Only what cannot do harm is taken: the account, the last-synced base of every file (so a file both sides hold is
 * merged, not copied twice) and the conflict list. NOT taken: the pending deletes and renames (a delete written down
 * in an old session could hit a note the user has brought back since), the cursor (it starts at 0 so every remote
 * entry is looked at again, nothing skipped stays skipped), pending uploads, skipped/too-large lists and every other
 * field. A damaged or foreign file is left alone. Returns whether a state was taken over.
 */
fun adoptLegacySyncState(old: File, current: File): Boolean {
    if (!old.isFile || current.exists() || old == current) return false
    val parsed = runCatching { parseJson(old.readText()) as? JsonValue.Obj }.getOrNull() ?: return false
    if (parsed.double("version") != 1.0 || parsed.string("accountId").isNullOrBlank() || parsed.obj("files") == null) return false
    val kept = JsonValue.Obj()
    kept.put("version", jsonNumber(1.0))
    kept.put("accountId", parsed["accountId"])
    kept.put("cursor", jsonNumber(0.0))
    kept.put("lastSyncAt", parsed["lastSyncAt"])
    kept.put("files", parsed["files"])
    kept.put("conflicts", parsed.array("conflicts") ?: JsonValue.Arr())
    kept.put("pendingDeletes", JsonValue.Arr())
    kept.put("skipped", JsonValue.Arr())
    current.parentFile?.mkdirs()
    writeFileAtomically(current, kept.stringify().encodeToByteArray())
    return true
}

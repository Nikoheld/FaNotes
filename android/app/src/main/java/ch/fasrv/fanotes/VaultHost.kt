package ch.fasrv.fanotes

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import ch.fasrv.fanotes.sync.SyncHost
import ch.fasrv.fanotes.sync.SyncScanEntry
import ch.fasrv.fanotes.sync.sha256Hex
import ch.fasrv.fanotes.vault.FanoteWorkspace
import ch.fasrv.fanotes.vault.VaultIo
import ch.fasrv.fanotes.vault.ifFileUnchanged
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Sync host over either the app-private directory or a user-selected tree. */
class IoSyncHost(
    private val io: () -> VaultIo,
    private val currentVaultId: () -> String,
    private val stateFile: (String) -> File,
    private val secrets: VaultSecrets,
    /** The working copies of this vault's `.fanote` notes: what the sync changes is changed under the note's lock. */
    private val workspace: () -> FanoteWorkspace? = { null },
) : SyncHost {
    override suspend fun vaultId(): String = currentVaultId()

    override suspend fun scan(): List<SyncScanEntry> =
        io().walkFiles().map { SyncScanEntry(it.path, it.size, it.mtimeMs) }

    override suspend fun read(path: String): ByteArray = io().read(path) ?: throw NoSuchElementException(path)

    override suspend fun stat(path: String): SyncScanEntry? =
        io().size(path).takeIf { it >= 0 }?.let { SyncScanEntry(path, it, io().mtime(path)) }

    override suspend fun write(path: String, bytes: ByteArray, mtimeMs: Long): SyncScanEntry {
        io().write(path, bytes)
        return SyncScanEntry(path, bytes.size.toLong(), io().mtime(path).takeIf { it > 0 } ?: mtimeMs)
    }

    /** A large download goes from its checked plain file to a temp file beside the target (streamed where the vault can). */
    override suspend fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String, mtimeMs: Long): SyncScanEntry {
        val vault = io()
        vault.writeDownloaded(path, open, size, sha256)
        return SyncScanEntry(path, vault.size(path).takeIf { it >= 0 } ?: size, vault.mtime(path).takeIf { it > 0 } ?: mtimeMs)
    }

    /** Never waits for a note's lock on the sync's own thread: that one answers the app meanwhile. */
    private suspend fun <T : Any> ifUnchanged(path: String, expectedSha256: String?, change: () -> T): T? =
        withContext(Dispatchers.IO) { ifFileUnchanged(io(), workspace(), path, expectedSha256, change) }

    override suspend fun writeIfUnchanged(path: String, bytes: ByteArray, mtimeMs: Long, expectedSha256: String?): SyncScanEntry? = ifUnchanged(path, expectedSha256) {
        io().write(path, bytes)
        SyncScanEntry(path, bytes.size.toLong(), io().mtime(path).takeIf { it > 0 } ?: mtimeMs)
    }

    override suspend fun writeKeeping(path: String, bytes: ByteArray, mtimeMs: Long, here: ByteArray): SyncScanEntry? = ifUnchanged(path, sha256Hex(here)) {
        ch.fasrv.fanotes.vault.keepVersionOrRefuse(io(), path, here, bytes)
        io().write(path, bytes)
        SyncScanEntry(path, bytes.size.toLong(), io().mtime(path).takeIf { it > 0 } ?: mtimeMs)
    }

    override suspend fun writeVerifiedIfUnchanged(path: String, open: () -> java.io.InputStream, size: Long, sha256: String, mtimeMs: Long, expectedSha256: String?): SyncScanEntry? =
        ifUnchanged(path, expectedSha256) {
            io().writeDownloaded(path, open, size, sha256)
            SyncScanEntry(path, io().size(path).takeIf { it >= 0 } ?: size, io().mtime(path).takeIf { it > 0 } ?: mtimeMs)
        }

    override suspend fun remove(path: String) {
        io().delete(path)
    }

    override suspend fun removeIfUnchanged(path: String, expectedSha256: String): Boolean = ifUnchanged(path, expectedSha256) { io().delete(path) } != null

    override suspend fun trashIfUnchanged(path: String, expectedSha256: String): Boolean = ifUnchanged(path, expectedSha256) { trashNow(path) } != null

    override fun unfinishedWrite(path: String): Boolean = io().hasUnfinishedWrite(path)

    override suspend fun settleInterruptedWrites() = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { io().settleInterruptedWrites() }

    override fun holdsName(path: String): Boolean = io().holdsName(path)

    override val streams: Boolean get() = true

    override fun openStream(path: String): java.io.InputStream? = io().openInput(path)

    override fun openSource(path: String): ch.fasrv.fanotes.fanote.FanoteSource? = io().openSource(path)

    override suspend fun keepBeforeMerge(path: String, bytes: ByteArray, merged: ByteArray, lasting: Boolean): Boolean =
        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { ch.fasrv.fanotes.vault.keepVersionBeforeMerge(io(), path, bytes, merged, lasting) }

    /** A merged conflict copy goes to the app's trash, where it can be restored. */
    override suspend fun trash(path: String) = trashNow(path)

    private fun trashNow(path: String) {
        ch.fasrv.fanotes.vault.trashVaultFile(io(), path, "sync-${java.util.UUID.randomUUID()}", ch.fasrv.fanotes.famd.isoNow())
    }

    override suspend fun readState(vaultId: String): String? = stateFile(vaultId).takeIf { it.isFile }?.readText()

    override suspend fun writeState(vaultId: String, json: String?) {
        val file = stateFile(vaultId)
        if (json == null) file.delete() else {
            ch.fasrv.fanotes.vault.writeFileAtomically(file, json.toByteArray())
        }
    }

    // Merge bases are small records beside the sync state, one file per note (sealed with the sync key by the engine).
    override suspend fun readMergeBase(slot: String): String? = stateFile("merge-base:$slot").takeIf { it.isFile }?.readText()

    override suspend fun writeMergeBase(slot: String, json: String?) {
        val file = stateFile("merge-base:$slot")
        if (json == null) file.delete() else ch.fasrv.fanotes.vault.writeFileAtomically(file, json.toByteArray())
    }

    override suspend fun readSecrets(): String? = secrets.read()

    override suspend fun writeSecrets(json: String?) {
        secrets.write(json)
    }
}

/** Vault secret and session token, sealed with a key that stays in the Android keystore. */
class VaultSecrets(context: Context) {
    private val file = File(context.filesDir, "sync-secrets.bin")

    /** Null: not signed in. Throws when there is a stored sign-in that cannot be opened now (the engine tries again). */
    fun read(): String? {
        if (!file.isFile) return null
        val bytes = file.readBytes()
        if (bytes.size < 13) return null
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, storedKey() ?: throw java.io.IOException("The key is not available"), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        return cipher.doFinal(bytes, 12, bytes.size - 12).decodeToString()
    }

    fun write(json: String?) {
        if (json == null) {
            file.delete()
            return
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val iv = cipher.iv
        val body = cipher.doFinal(json.toByteArray())
        ch.fasrv.fanotes.vault.writeFileAtomically(file, iv + body)
    }

    private fun storedKey(): SecretKey? = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.getKey(ALIAS, null) as? SecretKey

    private fun key(): SecretKey {
        storedKey()?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build(),
        )
        return generator.generateKey()
    }

    private companion object {
        const val ALIAS = "fanotes-sync"
    }
}

/** Seals the AI keys and the homework secret of the desk settings with an Android Keystore key (B-26). */
class KeystoreDeskSealer : ch.fasrv.fanotes.desk.DeskSecretSealer {
    override fun seal(plain: String): String? = try {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        android.util.Base64.encodeToString(cipher.iv + cipher.doFinal(plain.toByteArray()), android.util.Base64.NO_WRAP)
    } catch (_: Exception) {
        null
    }

    override fun open(sealed: String): String? = try {
        val bytes = android.util.Base64.decode(sealed, android.util.Base64.NO_WRAP)
        if (bytes.size < 13) null else {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
            cipher.doFinal(bytes, 12, bytes.size - 12).decodeToString()
        }
    } catch (_: Exception) {
        null
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build(),
        )
        return generator.generateKey()
    }

    private companion object {
        const val ALIAS = "fanotes-desk-secrets"
    }
}

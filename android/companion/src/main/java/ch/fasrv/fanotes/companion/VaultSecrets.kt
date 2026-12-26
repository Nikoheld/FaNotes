package ch.fasrv.fanotes.companion

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Where the FaNotes sign-in of this device is kept. */
internal interface SignInStore {
    /** Null: not signed in. Throws when there is a stored sign-in that cannot be opened now (the engine tries again). */
    fun read(): String?
    fun write(json: String?)
    /** Whether a sign-in is kept, readable or not. */
    fun present(): Boolean
}

/** FaNotes session sealed with a key that stays in the Android keystore. */
internal class VaultSecrets(context: Context) : SignInStore {
    private val file = File(context.filesDir, "sync-secrets.bin")

    override fun present(): Boolean = file.isFile && file.length() >= 13

    override fun read(): String? {
        if (!file.isFile) return null
        val bytes = file.readBytes()
        if (bytes.size < 13) return null
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, storedKey() ?: throw java.io.IOException("The key is not available"), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        return cipher.doFinal(bytes, 12, bytes.size - 12).decodeToString()
    }

    override fun write(json: String?) {
        if (json == null) {
            file.delete()
            return
        }
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        // A crash while writing must leave the old sealed session, not a half file that reads as signed out.
        ch.fasrv.fanotes.vault.writeFileAtomically(file, cipher.iv + cipher.doFinal(json.toByteArray()))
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
        const val ALIAS = "fanotes-companion-sync"
    }
}

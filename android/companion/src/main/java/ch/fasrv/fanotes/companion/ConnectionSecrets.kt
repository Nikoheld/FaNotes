package ch.fasrv.fanotes.companion

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * One connection's credentials (server identity token, school page session, TAM calendar link),
 * sealed with a key that stays in the Android keystore. Each connection has its own file in its
 * slot, so removing a connection removes exactly its secrets.
 */
class ConnectionSecrets(private val context: Context, private val slot: String) {
    private val file get() = slotFile(context, slot, "connection-secrets.bin")

    private val sealed get() = SealedSecretFile(file, ::seal, ::unseal)

    @Synchronized
    fun get(name: String): String? = sealed.read()?.get(name)

    /** False when the keystore refused or the stored secrets cannot be read now; callers then keep their previous storage. */
    @Synchronized
    fun put(name: String, value: String?): Boolean = sealed.put(name, value)

    @Synchronized
    fun clear() { file.delete() }

    private fun seal(plain: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, key())
        return cipher.iv + cipher.doFinal(plain)
    }

    private fun unseal(bytes: ByteArray): ByteArray {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
        return cipher.doFinal(bytes, 12, bytes.size - 12)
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
        const val ALIAS = "kanti-connection-secrets"
    }
}

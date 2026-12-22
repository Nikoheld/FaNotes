package ch.fasrv.fanotes.audit

import java.text.Normalizer
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Notes and other names as short keyed hashes, never as text. A port of `fanotes/electron/audit/pseudonyms.cjs`: the same
 * key and path give the same pseudonym. The key is random per install and stays in it ([AuditJournal] keeps it), so the
 * same note has the same pseudonym here and nowhere else.
 */
class AuditPseudonyms(key: ByteArray) {
    private val secret = SecretKeySpec(key.also { require(it.size >= 16) { "A pseudonym key needs at least 16 bytes." } }.copyOf(), "HmacSHA256")
    private val cache = object : LinkedHashMap<String, String>() {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, String>) = size > CACHE
    }

    @Synchronized
    private fun hash(prefix: Char, value: String): String = cache.getOrPut("$prefix$value") {
        val mac = Mac.getInstance("HmacSHA256").apply { init(secret) }
        "$prefix-" + mac.doFinal("$prefix\u0000$value".toByteArray()).take(6).joinToString("") { "%02x".format(it.toInt() and 0xff) }
    }

    /** `n-…` for a path relative to the vault. */
    fun note(path: String): String = hash('n', normalizeNotePath(path))

    /** `x-…` for any other name: a title, a folder, an account, a device. */
    fun text(value: String): String = hash('x', Normalizer.normalize(value, Normalizer.Form.NFC))

    companion object {
        private const val CACHE = 1000
        private val HEAD = Regex("^(?:\\.?/)+")

        /** One spelling per note: forward slashes, no slash at the start, composed letters. */
        fun normalizeNotePath(value: String): String = Normalizer.normalize(HEAD.replace(value.replace('\\', '/'), ""), Normalizer.Form.NFC)
    }
}

package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class DeskSecretsTest {
    /** A reversible stand-in for the keystore: the sealed text is the plain text reversed. */
    private val sealer = object : DeskSecretSealer {
        override fun seal(plain: String) = plain.reversed()
        override fun open(sealed: String) = sealed.reversed()
    }
    private val broken = object : DeskSecretSealer {
        override fun seal(plain: String): String? = null
        override fun open(sealed: String): String? = null
    }

    @Test
    fun onlyKeysAndSecretsAreSealedAndNothingElse() {
        val stored = sealDeskSecrets(
            mapOf("ai-openai-key" to "sk-test", "homework-secret" to "s3", "ai-openai-model" to "gpt", "accent" to "#fff", "ai-gemini-key" to ""),
            sealer,
        )
        assertEquals("enc1:tset-ks", stored["ai-openai-key"])
        assertEquals("enc1:3s", stored["homework-secret"])
        assertEquals("gpt", stored["ai-openai-model"])
        assertEquals("#fff", stored["accent"])
        assertEquals("", stored["ai-gemini-key"])
    }

    @Test
    fun existingPlainSecretsAreKeptAndMarkedForRewriteThenRoundTrip() {
        val old = mapOf("ai-openai-key" to "sk-old", "theme" to "dark")
        val opened = openDeskSecrets(old, sealer)
        assertEquals("sk-old", opened.values["ai-openai-key"])
        assertTrue(opened.needsRewrite)
        val again = openDeskSecrets(sealDeskSecrets(opened.values, sealer), sealer)
        assertEquals(opened.values, again.values)
        assertFalse(again.needsRewrite)
    }

    @Test
    fun aKeystoreThatFailsNeverLosesTheSecret() {
        val stored = sealDeskSecrets(mapOf("ai-openai-key" to "sk-keep"), broken)
        assertEquals("sk-keep", stored["ai-openai-key"])
        assertEquals("sk-keep", openDeskSecrets(stored, broken).values["ai-openai-key"])
    }

    @Test
    fun sealingTwiceDoesNotWrapAnAlreadySealedValue() {
        val once = sealDeskSecrets(mapOf("ai-key" to "abc"), sealer)
        assertEquals(once, sealDeskSecrets(once, sealer))
    }
}

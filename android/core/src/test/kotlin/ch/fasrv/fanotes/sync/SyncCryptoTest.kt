package ch.fasrv.fanotes.sync

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class SyncCryptoTest {
    @Test
    fun matchesWebCryptoPbkdfHkdfAndGcm() {
        val kdf = SyncKdf(KDF_ALGORITHM, 600_000, "BwcHBwcHBwcHBwcHBwcHBw==")
        val derived = deriveFromPassword("correct horse", kdf)
        assertEquals("saxYt/CRDF/iHXI2qfjJpUg3bzKF7dq3ShKAatTvTrM=", toBase64(derived.wrappingKey.encoded))
        assertEquals("fj/4BdPX4pXb7EVF4Qai4jGIIa56Whfc3HWffRXWoVg=", derived.authKey)

        val secret = ByteArray(32) { 9 }
        val keys = deriveSyncKeys(secret)
        assertEquals("61509d959b50bb0219de4f88a3b4f0e024e1ec539b52c3639d1b99847fe535a6", toHex(keys.data.encoded))
        assertEquals("e8006b08f6c45fef29875c54ab91ea3c536d9ff93a5445808432da63b80da2c7", toHex(keys.id.encoded))
        assertEquals("245975775ddbab24f3cae75a233d07553bbde2ebfe1240e7b5d01449d9560bca", fileIdFor(keys, "Notes/Hello.md"))

        val blob = encryptBytes(keys, "ab".repeat(32), "Hello FaNotes".toByteArray(), ByteArray(12) { 3 })
        assertEquals("AwMDAwMDAwMDAwMDa/u/TOb07+9QYg68DCSB96NbrivviPmQKONRz4I=", toBase64(blob))
        assertEquals("Hello FaNotes", decryptBytes(keys, "ab".repeat(32), blob).decodeToString())
    }

    @Test
    fun keyDerivationFloorAndMemory() {
        val salt = "BwcHBwcHBwcHBwcHBwcHBw=="
        assertEquals(300_000, KDF_MIN_ITERATIONS)
        assertEquals(600_000, newKdf().iterations)
        assertTrue(isValidKdf(SyncKdf(KDF_ALGORITHM, 600_000, salt)))
        assertTrue(isValidKdf(SyncKdf(KDF_ALGORITHM, 300_000, salt)))
        assertFalse(isValidKdf(SyncKdf(KDF_ALGORITHM, 299_999, salt)))
        assertFalse(isValidKdf(SyncKdf(KDF_ALGORITHM, 100_000, salt)))
        assertFailsWith<IllegalArgumentException> { deriveFromPassword("correct horse", SyncKdf(KDF_ALGORITHM, 100_000, salt)) }
        assertTrue(isKdfDowngrade(SyncKdf(KDF_ALGORITHM, 299_999, salt)))
        assertFalse(isKdfDowngrade(SyncKdf(KDF_ALGORITHM, 300_000, salt)))
        assertTrue(isKdfDowngrade(SyncKdf(KDF_ALGORITHM, 300_000, salt), remembered = 600_000))
        assertEquals(mapOf("old" to 300_000), KdfMemory.parse("{\"v\":1,\"kind\":\"kdf-floor\",\"accounts\":{\"old\":300000}}").accounts)
        assertTrue(isKdfDowngrade(SyncKdf(KDF_ALGORITHM, 700_000, salt), remembered = 900_000))
        assertFalse(isKdfDowngrade(SyncKdf(KDF_ALGORITHM, 900_000, salt), remembered = 900_000))

        val memory = KdfMemory()
        assertTrue(memory.remember(listOf(" Ada@Example.com ", null, ""), 900_000))
        assertFalse(memory.remember(listOf("ada@example.com"), 700_000))
        assertEquals(mapOf("ada@example.com" to 900_000), KdfMemory.parse(memory.encode()).accounts)
        val junk = "{\"v\":1,\"kind\":\"kdf-floor\",\"accounts\":{\"a\":1,\"b\":\"x\",\"c\":700000,\"d\":700000.5}}"
        assertEquals(mapOf("c" to 700_000), KdfMemory.parse(junk).accounts)
        assertEquals(emptyMap(), KdfMemory.parse("{not json").accounts)
        assertEquals(emptyMap(), KdfMemory.parse(null).accounts)
    }

    @Test
    fun rejectsShortPasswords() {
        assertTrue(passwordProblems("short") != null)
        assertEquals(null, passwordProblems("a real passphrase"))
        assertEquals(SYNC_ACCOUNT_MISMATCH, syncAccountSubmitError(true, "a real passphrase", "other phrase"))
        assertEquals("Das Passwort braucht mindestens 10 Zeichen.", syncAccountSubmitError(true, "short", "short"))
        assertEquals(null, syncAccountSubmitError(true, "a real passphrase", "a real passphrase"))
        assertEquals(null, syncAccountSubmitError(false, "short", ""))
        assertEquals(false, syncAccountCanSubmit("  ", "secret", false))
        assertEquals(false, syncAccountCanSubmit("a@b.c", "secret", true))
        assertEquals(true, syncAccountCanSubmit("a@b.c", "secret", false))
        assertEquals(SYNC_ACCOUNT_BUSY, syncAccountButtonLabel(false, true))
        assertEquals(SYNC_ACCOUNT_REGISTER, syncAccountButtonLabel(true, false))
        assertEquals(SYNC_ACCOUNT_LOGIN, syncAccountButtonLabel(false, false))
        assertEquals(31, SYNC_FORM_FIELD_DP)
        assertEquals(7, SYNC_FORM_FIELD_RADIUS_DP)
    }
}

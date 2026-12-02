package ch.fasrv.fanotes.desk

/**
 * AI provider keys and the homework-sharing secret live in the desk settings, which the Android app keeps in plain
 * SharedPreferences. These helpers store those values sealed with a keystore-backed key instead (B-26).
 */
const val DESK_SECRET_SEALED_PREFIX = "enc1:"

fun isSecretDeskKey(key: String): Boolean =
    key == "homework-secret" || key == "ai-key" || (key.startsWith("ai-") && key.endsWith("-key"))

/** Seals and opens one value. Both return null when the platform cannot do it (the caller then keeps the value as it is). */
interface DeskSecretSealer {
    fun seal(plain: String): String?
    fun open(sealed: String): String?
}

/**
 * The map as it is stored: every non-blank secret becomes `enc1:<sealed>`. A value that cannot be sealed stays plain,
 * so a secret is never lost because the keystore failed.
 */
fun sealDeskSecrets(values: Map<String, String>, sealer: DeskSecretSealer): Map<String, String> =
    values.mapValues { (key, value) ->
        if (!isSecretDeskKey(key) || value.isBlank() || value.startsWith(DESK_SECRET_SEALED_PREFIX)) {
            value
        } else {
            sealer.seal(value)?.takeIf { sealer.open(it) == value }?.let { DESK_SECRET_SEALED_PREFIX + it } ?: value
        }
    }

/** The stored map as the app uses it, and whether it holds plain secrets that should now be written back sealed. */
data class OpenedDeskSecrets(val values: Map<String, String>, val needsRewrite: Boolean)

fun openDeskSecrets(stored: Map<String, String>, sealer: DeskSecretSealer): OpenedDeskSecrets {
    var rewrite = false
    val values = stored.mapValues { (key, value) ->
        when {
            !isSecretDeskKey(key) || value.isBlank() -> value
            value.startsWith(DESK_SECRET_SEALED_PREFIX) -> sealer.open(value.removePrefix(DESK_SECRET_SEALED_PREFIX)).orEmpty()
            else -> {
                rewrite = true
                value
            }
        }
    }
    return OpenedDeskSecrets(values, rewrite)
}

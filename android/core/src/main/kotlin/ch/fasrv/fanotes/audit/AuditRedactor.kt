package ch.fasrv.fanotes.audit

import ch.fasrv.fanotes.desk.appFrames
import ch.fasrv.fanotes.desk.classAndCode
import ch.fasrv.fanotes.desk.hashText
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.escapeJson
import ch.fasrv.fanotes.json.jsonArray
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import java.text.Normalizer
import java.util.Base64
import java.util.Locale

/**
 * The only way out for anything the journal writes or a bundle holds. A port of `fanotes/electron/audit/redact.cjs`; both are
 * tested with the same vectors (`fanotes/scripts/fixtures/audit-vectors.json`).
 *
 * [text] and [value] are for what may hold the user's own content: secrets go, content stays, invisible characters become
 * visible. [log] and [error] are for the journal: names, paths, quoted parts and addresses go as well, and of an error only
 * what the program's own code contributed stays. Every rule prefers to remove too much. A new kind of secret needs a
 * pattern on both sides and a planted example in the vectors.
 *
 * [secrets]: the secrets held in memory right now; they are replaced in every spelling. Without [pseudonyms] names become `…`.
 */
class AuditRedactor(private val pseudonyms: () -> AuditPseudonyms? = { null }, private val secrets: () -> Collection<String?> = { emptyList() }) {
    private val finder = SecretFinder()

    private fun clean(input: String): String {
        // Failing to list the secrets must not let one through: the caller gets nothing instead.
        val held = try { secrets().toList() } catch (_: Exception) { return SECRET }
        val cut = input.length > MAX_TEXT + CUT_MARGIN
        val text = applyPatterns(finder.clean(held, if (cut) input.substring(0, MAX_TEXT + CUT_MARGIN) else input))
        // The cut can go through a secret, and half of one matches nothing: the end goes too.
        return if (cut) text.dropLast(CUT_MARGIN) else text
    }

    /** Content that goes out: without secrets, with hidden characters made visible. */
    fun text(input: String?, max: Int = MAX_TEXT): String {
        var out = guarded { clean(input.orEmpty()) }
        // Letters in two parts (NFD, as macOS writes them) hide a word from the rules. The text itself stays as it is written.
        val whole = guarded { nfc(out) }
        if (whole != out) guarded { clean(whole) }.let { if (it != whole) out = it }
        // Hidden characters could split a secret in two, so it is looked for with and without them.
        val bare = withoutHidden(out) { "" }
        if (bare != out) {
            val cleaned = guarded { clean(bare) }
            out = if (cleaned == bare) withoutHidden(out) { if (it == '\r'.code) "" else "\\u{${it.toString(16)}}" } else cleaned
        }
        return if (out.length > max) out.take(maxOf(0, max - 1)) + "…" else out
    }

    private fun nameOf(value: String): String {
        val name = value.trim()
        if (name.isEmpty()) return ""
        val names = pseudonyms() ?: return "…"
        return if (NOTE_FILE.containsMatchIn(name) && !ROOTED.containsMatchIn(name)) names.note(name) else "…"
    }

    /**
     * Text of the program for the journal: also without names, paths, quoted parts and addresses. A bare name in the middle
     * of a sentence cannot be told from a word, so nothing a person typed may be passed here, only sentences and words of the
     * program (use a pseudonym for the name, or [error] for what was thrown).
     */
    fun log(input: String?, max: Int = 300): String = guarded {
        var out = nfc(text(input, 4000))
        if (PLAIN_WORD.matches(out) && !NOTE_FILE.containsMatchIn(out)) return@guarded out.take(max)
        out = EMAIL.replace(ADDRESS.replace(out, "[address]"), "[email]")
        out = out.split('\n').joinToString("\n") { line -> unquote(line) { inner -> if (inner == SECRET) SECRET else if (PLACEHOLDER.matches(inner)) "„$inner“" else nameOf(inner).ifEmpty { "…" } } }
        out = ABSOLUTE.replace(DOCUMENT.replace(IP.replace(out, "[ip]"), "[path]"), "[path]")
        out = FILE.replace(out) { " " + nameOf(it.value) }
        out = RELATIVE.replace(out) { if (NO_PATH.matches(it.value)) it.value else "[path]" }
        out = SPACES.replace(out, " ").trim(' ')
        if (out.length > max) out.take(max - 1) + "…" else out
    }

    /**
     * An error for the journal: class, code, the places in the app's own files and a hash that groups equal ones. The message
     * is not even looked at: it can hold a name, and it can be as long as a note.
     */
    fun error(error: Throwable): JsonValue.Obj {
        val (type, code) = classAndCode(error)
        val at = appFrames(error).map { "${it.file.removePrefix(OWN_CODE)}:${it.line}" }
        return jsonObject(
            "type" to jsonString(type),
            "code" to jsonString(code),
            "at" to if (at.isEmpty()) null else jsonArray(*at.map(::jsonString).toTypedArray()),
            "hash" to jsonString(hashText("$type|$code|${at.joinToString("|")}")),
        )
    }

    /** Any value for an answer: secret keys lose their value, and every string goes through [text]. */
    fun value(input: JsonValue): JsonValue {
        var left = MAX_ITEMS
        fun walk(item: JsonValue, depth: Int, key: String?): JsonValue {
            left -= 1
            if (left < 0 || depth > MAX_DEPTH) return jsonString("…")
            val secret = key != null && isSecretKey(key)
            return when (item) {
                is JsonValue.Str -> jsonString(if (secret && item.value.isNotEmpty()) SECRET else text(item.value))
                is JsonValue.Arr -> JsonValue.Arr(item.items.mapTo(mutableListOf()) { walk(it, depth + 1, key) })
                // Below a secret key everything is secret, whatever the inner names are.
                is JsonValue.Obj -> JsonValue.Obj().also { out -> for ((name, entry) in item.fields) out.fields[text(name, 400)] = walk(entry, depth + 1, if (secret) key else name) }
                else -> item
            }
        }
        return walk(input, 0, null)
    }

    /** Whether something in [words] looks like a secret. In pieces that overlap: a text that is too long is cut. */
    fun hasSecret(words: String): Boolean {
        fun count(value: String) = value.split(SECRET).size
        var from = 0
        do {
            val part = words.substring(from, minOf(words.length, from + 950_000))
            if (count(text(part)) > count(part)) return true
            from += 900_000
        } while (from < words.length)
        return false
    }

    companion object {
        const val SECRET = "[secret]"
        private const val OWN_CODE = "ch.fasrv.fanotes."
        private const val MAX_TEXT = 1_000_000

        /** Longer than any single secret the app holds. */
        private const val CUT_MARGIN = 16_384
        private const val MAX_DEPTH = 12
        private const val MAX_ITEMS = 20_000

        /** Fixed words and codes of the program: never a sentence. */
        val PLAIN_WORD = Regex("[A-Za-z0-9][A-Za-z0-9._:+-]{0,39}")

        /** A property name whose string value is never shown. Numbers and booleans under it are (`maxTokens`, `hasPassword`). */
        fun isSecretKey(name: String): Boolean = nfc(name).let { key -> SECRET_KEY_LOOSE.containsMatchIn(key) || SECRET_KEY.containsMatchIn(key) || SECRET_KEY.containsMatchIn(key.lowercase(Locale.ROOT)) }

        private fun nfc(value: String): String = Normalizer.normalize(value, Normalizer.Form.NFC)

        /** An engine that gives up on a hostile text (its stack, its limits) gives nothing instead. */
        private inline fun guarded(run: () -> String): String = try { run() } catch (_: StackOverflowError) { SECRET } catch (_: RuntimeException) { SECRET }
    }
}

// ---------------------------------------------------------------- patterns
// The JavaScript ones with the differences of the engines made explicit, so that the JVM and Android (ICU) behave the same:
// ASCII \b, \d and \w, the \s of JavaScript, \z for the end (as desk/Diagnostics.kt).

private const val W = "A-Za-z0-9_"
private const val B = "(?:(?<=[$W])(?![$W])|(?<![$W])(?=[$W]))"
private const val S = " \\t\\n\\u000b\\f\\r\\u00a0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff"
private const val SECRET = AuditRedactor.SECRET

private const val SECRET_WORDS = "pass(?:word|wort|wd|phrase|code)?|kennwort|secret|geheimnis|token|api[_ -]?key|access[_ -]?key|private[_ -]?key|owner[_ -]?key|vault[_ -]?key|device[_ -]?key|recovery[_ -]?(?:key|code)|wiederherstellungs(?:code|schlüssel)|schlüssel|authorization|auth|credentials?|cookie|session[_ -]?id|signature|pairing[_ -]?code|client[_ -]?secret|nonce|seed|salt|key"
private const val SECRET_WORD = "(?:$SECRET_WORDS)"

private fun rx(pattern: String) = Regex(pattern)
private fun rxi(pattern: String) = Regex(pattern, RegexOption.IGNORE_CASE)

private val PATTERNS: List<Pair<Regex, (MatchResult) -> String>> = listOf(
    // PEM blocks, also cut off at the end and with escaped line breaks.
    rx("-----BEGIN [A-Z0-9 ]{2,60}-----[\\s\\S]*?(?:-----END [A-Z0-9 ]{2,60}-----|\\z)") to { _ -> SECRET },
    rxi("$B(Bearer|Basic|Digest|Negotiate)[ +]+[A-Za-z0-9._~+/=:-]{6,}") to { "${it.groupValues[1]} $SECRET" },
    rxi("$B((?:proxy-)?authorization|(?:set-)?cookie|x-api-key|x-goog-api-key|x-auth-token)([\"']?[$S]*[:=][$S]*)[^\\r\\n]+") to { "${it.groupValues[1]}${it.groupValues[2]}$SECRET" },
    rx("${B}eyJ[A-Za-z0-9_-]{6,}\\.[A-Za-z0-9_-]{4,}(?:\\.[A-Za-z0-9_-]*){0,3}") to { _ -> SECRET },
    // FaNotes MCP, OpenAI, Anthropic, GitHub, GitLab, Slack, Google, xAI, AWS, npm, Stripe, Hugging Face, Groq, Perplexity.
    rx("(?<![A-Za-z0-9])(?:fnmcp_|sk-|xai-|gh[pousr]_|github_pat_|glpat-|xox[abeoprs]-|AIza|ya29\\.|npm_|(?:pk|sk|rk)_(?:live|test)_|hf_|gsk_|pplx-|whsec_|AKIA|ASIA)[A-Za-z0-9_\\-.]{6,}") to { _ -> SECRET },
    // user:password@ in an address.
    rxi("$B([a-z][a-z0-9+.-]{1,20}://)[^$S/@\"'<>]{1,200}@") to { "${it.groupValues[1]}$SECRET@" },
    // A share link: the part behind # opens the note, the id behind /s/ or in fanotes:// names it.
    rxi("$B(https?://[^$S\"'<>#]{1,400}|fanotes:/{0,2}[^$S\"'<>#]{0,400})#[^$S\"'<>]{4,}") to { "${it.groupValues[1]}#$SECRET" },
    rxi("$B(https?://[^$S\"'<>#?]{1,300}?/(?:s|share|shared|freigabe)/|fanotes://(?:share|open-share|s)/?(?:\\?id=)?)[^$S\"'<>#?&]{6,}") to { "${it.groupValues[1]}$SECRET" },
    // A secret in the query of an address.
    rxi("([?&#;](?:[a-z0-9_.-]{0,40}$SECRET_WORD|k|sig|code|state|invite|t)=)[^&#$S\"'<>]{4,}") to { "${it.groupValues[1]}$SECRET" },
)

/** `password: …`, `"apiKey":"…"`, `token = …`, `Passwort ist …`. The value goes when it is not a plain word. */
private val NAMED = rxi("(?<![A-Za-z])([A-Za-z0-9_.-]{0,40}$SECRET_WORD[A-Za-z0-9_-]{0,12})(\\\\?[\"']?[$S]*(?:[:=]|=>|${B}is$B|${B}ist$B|${B}lautet$B)[$S]*\\\\?[\"']?)([^$S\"',;}\\]\\\\]{4,})")

/** A long random string within reach of a secret word ("key abc…", "token (…)"). */
private val NEAR = rxi("(?<![A-Za-z])($SECRET_WORD[^\\n]{0,40}?)(?<![A-Za-z0-9+/_=-])([A-Za-z0-9+/_=-]{16,})")
private val WORD_ONLY = rxi("(?:true|false|null|undefined|none|yes|no|ja|nein|missing|invalid|expired|required|empty|leer|fehlt|falsch|ungültig|\\[?secret\\]?|\\*+|…|function|string|object|number)")
private val BARE_WORD = rxi("(?:^|[_.\\- ])(?:key|auth|schlüssel|nonce|seed|salt|signature|token|cookie|geheimnis)\\z")
private val LONG_HEX = Regex("[0-9A-Fa-f]{24,}")

/** Characters mixed the way generated strings are, not the way words and versions are. */
internal fun looksRandom(value: String): Boolean {
    if (value.length < 16) return false
    val kinds = listOf('a'..'z', 'A'..'Z', '0'..'9').count { kind -> value.any { it in kind } }
    if (kinds < 2 && !LONG_HEX.matches(value)) return false
    return value.toSet().size >= minOf(10.0, value.length / 2.5)
}

private fun applyPatterns(input: String): String {
    var text = input
    for ((pattern, replacement) in PATTERNS) text = pattern.replace(text, replacement)
    text = NAMED.replace(text) { match ->
        val (name, between, value) = match.destructured
        when {
            WORD_ONLY.matches(value) || value.startsWith(SECRET) -> match.value
            // "key: value" is common; the bare word needs a value that looks generated.
            BARE_WORD.containsMatchIn(name) && value.length < 20 && value.codePoints().allMatch(Character::isLetter) -> match.value
            else -> "$name$between$SECRET"
        }
    }
    return NEAR.replace(text) { if (looksRandom(it.groupValues[2])) "${it.groupValues[1]}$SECRET" else it.value }
}

// ---------------------------------------------------------------- characters

/**
 * Controls (without tab and line feed), bidi overrides and isolates, zero-width and tag characters, private and interlinear
 * marks: they can hide text from the reader or turn it around, and an agent would still read it.
 */
private fun isHidden(code: Int): Boolean = when (code) {
    0x09, 0x0a -> false
    in 0x00..0x1f, in 0x7f..0x9f, 0xad, 0x34f, 0x61c, 0x115f, 0x1160, 0x17b4, 0x17b5, in 0x180b..0x180f, in 0x200b..0x200f, in 0x2028..0x202e, in 0x2060..0x206f,
    0x3164, in 0xfe00..0xfe0f, 0xfeff, 0xffa0, in 0xfff0..0xfffb, in 0xe0000..0xe0fff, in 0xd800..0xdfff -> true
    else -> false
}

private inline fun withoutHidden(text: String, shown: (Int) -> String): String {
    var out: StringBuilder? = null
    var at = 0
    while (at < text.length) {
        val code = text.codePointAt(at)
        val length = Character.charCount(code)
        if (isHidden(code)) (out ?: StringBuilder(text.length).append(text, 0, at).also { out = it }).append(shown(code)) else out?.append(text, at, at + length)
        at += length
    }
    return out?.toString() ?: text
}

// ---------------------------------------------------------------- exact values

/** Shorter values would blank out ordinary words. */
private const val MIN_EXACT = 4
private val PLAIN_SPELLING = Regex("[A-Za-z0-9_.~-]+")

private fun percent(value: String, keep: String): String = buildString {
    for (byte in value.toByteArray()) {
        val char = (byte.toInt() and 0xff).toChar()
        if (char in 'a'..'z' || char in 'A'..'Z' || char in '0'..'9' || char in keep) append(char) else append("%%%02X".format(char.code))
    }
}

/**
 * Every spelling a value can take in an output: as it is, in JSON, in an address, Base64 (all three positions it can have
 * inside a longer Base64 text), Base64url and hex. The case does not matter: the finder folds it.
 */
private fun spellingsOf(secret: String): List<String> {
    val bytes = secret.toByteArray()
    val spellings = linkedSetOf(secret)
    // Keys and tokens look the same in JSON and in an address; only what a person typed has more spellings.
    if (!PLAIN_SPELLING.matches(secret)) {
        val component = percent(secret, "-_.!~*'()")
        spellings += listOf(escapeJson(secret).removeSurrounding("\""), component, percent(component, "-_.!~*'()"), percent(secret, "-_.!~*'();/?:@&=+$,#"), Normalizer.normalize(secret, Normalizer.Form.NFC), Normalizer.normalize(secret, Normalizer.Form.NFD))
    }
    if (bytes.size >= 6) {
        spellings += bytes.joinToString("") { "%02x".format(it.toInt() and 0xff) }
        for (shift in 0..2) {
            val encoded = Base64.getEncoder().encodeToString(ByteArray(shift) + bytes)
            // The characters at both ends also carry bits of the neighbours.
            val core = encoded.substring(if (shift == 0) 0 else shift + 1, (shift + bytes.size) * 8 / 6)
            if (core.length >= 6) spellings += listOf(core, core.replace('+', '-').replace('/', '_'))
        }
    }
    return spellings.filter { it.length >= MIN_EXACT }
}

/** Lower case without changing the length, letter by letter, so a place in the result is the same place in the text. */
private fun foldCase(value: String): String {
    val lower = value.lowercase(Locale.ROOT)
    if (value.all { it.code < 0x80 }) return lower
    return (if (lower.length == value.length) lower else buildString(value.length) {
        for (char in value) { val small = char.toString().lowercase(Locale.ROOT); append(if (small.length == 1) small else char.toString()) }
    }).replace('ς', 'σ')
}

/** Finds the spellings of many secrets in a text. One look at a table per letter of the text, whatever the number of secrets. */
private class SecretFinder {
    private var values: List<String?>? = null

    /** The first [MIN_EXACT] letters -> spellings that begin with them. */
    private var table: Map<String, List<String>> = emptyMap()
    private var spelled: Map<String, List<String>> = emptyMap()

    private fun build(list: List<String?>) {
        spelled = list.filterNotNull().filter { it.trim().length >= MIN_EXACT }.distinct().associateWith { value -> spelled[value] ?: spellingsOf(value).map(::foldCase).distinct() }
        table = spelled.values.flatten().groupBy { it.take(MIN_EXACT) }
        values = list
    }

    @Synchronized
    fun clean(list: List<String?>, text: String): String {
        if (list != values) build(list)
        if (table.isEmpty()) return text
        val folded = foldCase(text)
        val out = StringBuilder()
        var copied = 0
        var from = -1
        var to = 0
        for (at in 0..folded.length - MIN_EXACT) {
            val end = table[folded.substring(at, at + MIN_EXACT)]?.filter { folded.startsWith(it, at) }?.maxOfOrNull { it.length } ?: continue
            // Secrets that overlap go as one piece.
            if (from >= 0 && at < to) { to = maxOf(to, at + end); continue }
            if (from >= 0) { out.append(text, copied, from).append(SECRET); copied = to }
            from = at
            to = at + end
        }
        return if (from < 0) text else out.append(text, copied, from).append(SECRET).append(text, to, text.length).toString()
    }
}

// ---------------------------------------------------------------- names (journal only)

private const val FILE_WORDS = "md|markdown|mdown|famd|fanote|pdf|png|jpe?g|gif|webp|svg|heic|bmp|story|html?|json|txt|csv|docx?|pptx?|xlsx?|od[tsp]|rtf|mp3|wav|m4a|mp4|webm|zip|onetoc2|one|onepkg|excalidraw"
private val NOTE_FILE = rxi("\\.(?:$FILE_WORDS)\\z")
private val ROOTED = Regex("^(?:[A-Za-z]:|[\\\\/~])")
private const val MARKS = "„“”\"«»"
private val DOUBLE = rx("„([^$MARKS]*)[“”]|«([^$MARKS]*)»|»([^$MARKS]*)«|“([^$MARKS]*)”|\"([^$MARKS]*)\"")
private const val OPEN_OR_CLOSE = "'‚‘’‹›`´"

// An apostrophe inside a word opens and closes nothing.
private val SINGLE = rx("(?<![\\p{L}\\p{N}])[$OPEN_OR_CLOSE]((?:[^'‘’‹›`´\\n]|['’](?=\\p{L})){0,400})['‘’‹›`´](?![\\p{L}\\p{N}])")
private val OPEN_SINGLE = rx("(?<![\\p{L}\\p{N}])[$OPEN_OR_CLOSE](?=[\\p{L}\\p{N}])[^\\n]*")

/** Quoted parts become what [nameOf] says. Marks that do not pair up (a name with quotes in it, a cut text) take the rest of the line with them. */
private fun unquote(line: String, nameOf: (String) -> String): String {
    val double = if (DOUBLE.replace(line, "").any { it in MARKS }) line.take(line.indexOfFirst { it in MARKS }) + "…"
    else DOUBLE.replace(line) { match -> nameOf(match.groups.drop(1).firstNotNullOfOrNull { it?.value }.orEmpty()) }
    return OPEN_SINGLE.replace(SINGLE.replace(double) { nameOf(it.groupValues[1]) }, "…")
}

private val ADDRESS = rxi("(?<![a-z0-9+.-])[a-z][a-z0-9+.-]{1,20}://[^$S)\"'<>]+|${B}www\\.[^$S)\"'<>]+")
private val EMAIL = rx("(?<![\\p{L}\\p{N}._%+-])[\\p{L}\\p{N}._%+-]+@[\\p{L}\\p{N}._-]+")
private val IP = rxi("\\[[0-9a-f:.]{2,45}\\](?::[0-9]{1,5})?|$B[0-9]{1,3}(?:\\.[0-9]{1,3}){3}(?::[0-9]{1,5})?$B|(?<![$W:])(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}(?![$W:])")
private val ABSOLUTE = rx("(?:(?<![A-Za-z])[A-Za-z]:[\\\\/]|\\\\\\\\[^$S\\\\]+\\\\|~/|(?<![\\p{L}\\p{N}])/(?=[^$S/]))[^\\n,;<>|?*\"]*")

/** Only on Android: a file as the storage framework names it ("primary:Schule/Mein Heft.fanote"). */
private val DOCUMENT = rxi("(?:(?:tree|document)/)?(?<![\\p{L}\\p{N}])(?:primary|home|[0-9A-F]{4}-[0-9A-F]{4}):(?=[^$S])[^\\n,;<>|?*\"]*")

/** From the last sign that ends a phrase up to a file ending: a name may hold spaces. */
private val FILE = rxi("[^\\n,;:()<>|]*\\.(?:$FILE_WORDS)$B")
// JavaScript asks for something between two slashes; here a doubled one goes too, and no group repeats (the JVM recurses there).
private val RELATIVE = rx("(?<![^$S\\\\/<>])[^$S\\\\/<>]+[\\\\/][^$S<>]*")
private val NO_PATH = rxi("(?:[0-9]+/[0-9]+|n/a|km/h)")
private val SPACES = rx("[$S]+")

/** `{p1}` in a sentence template; its value travels on its own as a pseudonym. */
private val PLACEHOLDER = Regex("\\{[a-z][0-9]{1,2}\\}")

private val SECRET_KEY = rx("(?:^|[_.\\-$S]|[a-z0-9](?=[A-Z]))(?:$SECRET_WORDS|jwt|bearer|pin|otp|mnemonic|k)s?\\z")
private val SECRET_KEY_LOOSE = rxi("pass(?:word|wort|wd|phrase|code)|kennwort|secret|geheimnis|token|api[_-]?key|access[_-]?key|private[_-]?key|owner[_-]?key|vault[_-]?key|device[_-]?key|recovery|credential|authorization|cookie|jwt|bearer|mnemonic|nonce")

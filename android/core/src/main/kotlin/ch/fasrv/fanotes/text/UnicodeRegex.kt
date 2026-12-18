package ch.fasrv.fanotes.text

/*
 * `\s`, `\w` and `\b` that know Unicode, like in the desktop's JavaScript. Java needs `(?U)` for that. Android's own
 * engine (ICU) always works this way and refuses `(?U)` with a PatternSyntaxException, which took down the whole file
 * that held the pattern. So the flag is only used where it exists.
 */
private val UNICODE_FLAG = unicodeFlag { Regex(it) }

/** "(?U)" when [compile] takes it, otherwise nothing. */
internal fun unicodeFlag(compile: (String) -> Unit): String =
    "(?U)".takeIf { flag -> runCatching { compile("$flag\\s") }.isSuccess }.orEmpty()

fun unicodeRegex(pattern: String, vararg options: RegexOption) = Regex(UNICODE_FLAG + pattern, options.toSet())

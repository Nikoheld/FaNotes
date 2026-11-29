package ch.fasrv.fanotes.desk

/**
 * School vocabulary the shipped dictionaries lack (subject terms, Swiss usage and places, names every
 * Kantonsschule student writes). The list is the desktop's `spellingVocabulary.ts`, exported to
 * `spell/school-vocabulary.txt` by `fanotes/scripts/export-school-vocabulary.mjs`. These words count as
 * correct in every language and as suggestion candidates.
 */
internal object SchoolVocabulary {
    val words: Set<String> by lazy {
        val stream = SchoolVocabulary::class.java.classLoader?.getResourceAsStream("spell/school-vocabulary.txt")
            ?: return@lazy emptySet<String>()
        stream.use { it.bufferedReader().readLines() }.filter { it.isNotEmpty() }.toHashSet()
    }

    fun contains(normalizedWord: String) = normalizedWord in words
}

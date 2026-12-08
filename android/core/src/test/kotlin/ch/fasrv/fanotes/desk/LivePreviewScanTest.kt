package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class LivePreviewScanTest {
    @Test
    fun fenceClosersFollowTheCommonMarkRules() {
        val text = "```\ncode\n  ```  \n    ```\n````\nafter\n"
        // The 4-space line is code, not a closer; the closer is the 3-space-indented fence.
        val blocks = codeFenceBlocks("```\ncode\n    ```\n ```\nrest")
        assertEquals(listOf(1 to 4), blocks.map { it.openLine to it.closeLine })
        val longer = codeFenceBlocks("````\na\n```\n````\n")
        assertEquals(listOf(1 to 4), longer.map { it.openLine to it.closeLine })
        val tilde = codeFenceBlocks("~~~\na\n```\n~~~  \n")
        assertEquals(listOf(1 to 4), tilde.map { it.openLine to it.closeLine })
        // the 2-space closer ends the first block; the later "````" opens a second one that runs to the end
        assertEquals(2, codeFenceBlocks(text).size)
    }

    @Test
    fun aLongFencedBlockAndManyDetailsScanQuickly() {
        val fence = "```\n" + "line of code\n".repeat(60_000) + "```\n"
        val details = buildString { repeat(3_000) { append("<details>\n<summary>S$it</summary>\nbody\n</details>\n") } }
        val started = System.nanoTime()
        val blocks = codeFenceBlocks(fence)
        val found = findDetailsBlocks(details)
        val millis = (System.nanoTime() - started) / 1_000_000
        assertEquals(1, blocks.size)
        assertEquals(3_000, found.size)
        assertTrue(millis < 5_000, "took $millis ms")
    }
}

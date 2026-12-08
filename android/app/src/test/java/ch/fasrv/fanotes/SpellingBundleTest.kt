package ch.fasrv.fanotes

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertTrue
import org.junit.Test

class SpellingBundleTest {
    /** Typing asks `readyLexicon` on the UI thread while a dictionary may still be loading under the gate. */
    @Test
    fun readyReadersDoNotWaitForALoadInProgress() {
        val holding = CountDownLatch(1)
        val release = CountDownLatch(1)
        val loader = Thread { synchronized(SpellingBundle.gate) { holding.countDown(); release.await(10, TimeUnit.SECONDS) } }
        loader.start()
        assertTrue(holding.await(5, TimeUnit.SECONDS))
        val answered = CountDownLatch(1)
        val reader = Thread { SpellingBundle.readyLexicon(emptySet()); SpellingBundle.readyDictionaries(); answered.countDown() }
        reader.start()
        val prompt = answered.await(2, TimeUnit.SECONDS)
        release.countDown()
        loader.join(); reader.join()
        assertTrue("the ready readers blocked on the loading gate", prompt)
    }
}

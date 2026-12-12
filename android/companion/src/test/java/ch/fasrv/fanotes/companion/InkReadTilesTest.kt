package ch.fasrv.fanotes.companion

import android.app.Application
import android.graphics.Bitmap
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.util.Random
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import kotlin.concurrent.thread
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The read view's tile cache while bands draw and the worker stores tiles on other threads: it never throws, never
 * hands out a tile under another tile's key, stays within its budget and loses no request.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class InkReadTilesTest {
    /** A tile whose size names its key, so a mix-up shows. */
    private fun tileFor(level: Int, tx: Int, ty: Int): Bitmap = Bitmap.createBitmap(level * 10 + tx + 1, ty + 1, Bitmap.Config.ARGB_8888)
    private fun names(key: InkReadTiles.Key, tile: Bitmap) = tile.width == key.level * 10 + key.tx + 1 && tile.height == key.ty + 1

    @Test fun drawingAndStoringAtOnceIsSafeAndKeepsEveryTileInItsPlace() {
        // Small enough that tiles are dropped all the time.
        val budget = 12_000L
        val tiles = InkReadTiles(budget, ::tileFor)
        tiles.setLevel(1)
        val errors = CopyOnWriteArrayList<Throwable>()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default + CoroutineExceptionHandler { _, e -> errors += e })
        val worker = scope.launch { tiles.run() }
        val go = CountDownLatch(1)
        val hammers = List(6) { n ->
            thread {
                val random = Random(n.toLong())
                runCatching {
                    go.await()
                    repeat(60_000) { i ->
                        val key = InkReadTiles.Key(tiles.level, random.nextInt(9), random.nextInt(12))
                        val tile = tiles.get(key)
                        if (tile == null) tiles.request(key, key.ty) else check(names(key, tile)) { "$key got ${tile.width}x${tile.height}" }
                        if (i % 50 == 0) tiles.forget(random.nextInt(12))
                        if (n == 0 && i % 500 == 0) tiles.setLevel(1 + random.nextInt(4))
                        if (i % 100 == 0) check(tiles.bytes <= budget) { "over budget: ${tiles.bytes}" }
                    }
                }.onFailure { errors += it }
            }
        }
        go.countDown()
        hammers.forEach { it.join() }
        assertEquals("errors", emptyList<Throwable>(), errors.toList())
        assertTrue("the worker still runs", worker.isActive)

        // Nothing got lost: a tile asked for now still arrives, and the bands are told.
        tiles.setLevel(7)
        val before = tiles.version
        val wanted = InkReadTiles.Key(7, 3, 4)
        tiles.request(wanted, 4)
        val end = System.currentTimeMillis() + 20_000
        while ((tiles.get(wanted) == null || tiles.version == before) && System.currentTimeMillis() < end) Thread.sleep(5)
        assertNotNull("the requested tile arrives", tiles.get(wanted))
        assertTrue("the bands redraw", tiles.version != before)
        scope.cancel()

        val stored = tiles.stored()
        assertTrue(stored.all { (key, tile) -> names(key, tile) })
        assertEquals("bytes counted", stored.values.sumOf { it.byteCount.toLong() }, tiles.bytes)
        assertTrue(tiles.bytes <= budget)
    }
}

package ch.fasrv.fanotes

import android.graphics.Bitmap
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.io.ByteArrayOutputStream
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], application = android.app.Application::class)
class SampledImageTest {
    private fun png(width: Int, height: Int): ByteArray {
        val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
        val out = ByteArrayOutputStream()
        bitmap.compress(Bitmap.CompressFormat.PNG, 100, out)
        bitmap.recycle()
        return out.toByteArray()
    }

    @Test
    fun aLargePictureIsDecodedDownsampledNotAtFullSize() {
        val decoded = SampledImage.decode(png(3000, 2000), 1500)
        assertNotNull(decoded)
        assertTrue("${decoded!!.width}x${decoded.height}", decoded.width <= 1500 && decoded.height <= 1500)
    }

    @Test
    fun garbageAndEmptyBytesGiveNull() {
        assertNull(SampledImage.decode(ByteArray(0)))
        assertNull(SampledImage.decode(ByteArray(64) { 7 }))
    }
}

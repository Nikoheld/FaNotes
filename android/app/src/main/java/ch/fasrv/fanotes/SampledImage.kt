package ch.fasrv.fanotes

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import ch.fasrv.fanotes.desk.WORKSHEET_IMAGE_MAX_EDGE
import ch.fasrv.fanotes.desk.imageSampleSize

/** Decodes a picture at screen-ish size and upright, never at full resolution. */
object SampledImage {
    /**
     * The upright bitmap of [bytes] with its long edge near [maxEdge], or null when it is no image, has more than 100 MP
     * or does not fit into memory (an [OutOfMemoryError] is caught here: the caller just skips the picture).
     */
    fun decode(bytes: ByteArray, maxEdge: Int = WORKSHEET_IMAGE_MAX_EDGE): Bitmap? {
        if (bytes.isEmpty()) return null
        return try {
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            val sample = imageSampleSize(bounds.outWidth, bounds.outHeight, maxEdge)
            if (sample <= 0) return null
            val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample })
                ?: return null
            val upright = StudyImageImport.rotated(decoded, StudyImageImport.orientation(bytes))
            if (upright !== decoded) decoded.recycle()
            upright
        } catch (_: OutOfMemoryError) {
            null
        } catch (_: Exception) {
            null
        }
    }
}

package ch.fasrv.fanotes.ink

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.CRC32

/**
 * Synthetic handwriting files for the big-note tests and benchmarks, written straight to famd text (not through the
 * codec under test). Pen strokes of [pointsPerStroke] points on the v2 grid; deterministic for a seed.
 */
object SyntheticInk {
    private const val FAMD85 = "!#\$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[]^_`abcdefghijklmnopqrstuvw"

    private fun encode85(bytes: ByteArray, out: StringBuilder) {
        var index = 0
        val chars = CharArray(5)
        while (index < bytes.size) {
            var value = ((bytes[index].toLong() and 0xFF) shl 24) or ((bytes[index + 1].toLong() and 0xFF) shl 16) or
                ((bytes[index + 2].toLong() and 0xFF) shl 8) or (bytes[index + 3].toLong() and 0xFF)
            for (digit in 4 downTo 0) {
                chars[digit] = FAMD85[(value % 85).toInt()]
                value /= 85
            }
            out.append(chars)
            index += 4
        }
    }

    /** A v2 note file of about [points] points (45 chars each), with Markdown [body] in front. */
    fun v2File(points: Int, pointsPerStroke: Int = 200, seed: Long = 7L, body: String = "# Gross\n\nSynthetische Notiz."): ByteArray {
        val json = StringBuilder(points * 46 + 4096)
        json.append("""{"schema":"fanotes-famd-v2","updatedAt":"2026-12-01T08:00:00.000Z","ink":{""")
        json.append(""""schemaVersion":1,"title":"Gross","paperStyle":"dots","sourceWidth":1800,"sourceHeight":25460,""")
        json.append(""""createdAt":"2026-12-01T08:00:00.000Z","updatedAt":"2026-12-01T08:00:00.000Z","overlayQuality":1.75,"overlayQualityZoom":6,"strokes":[""")
        var state = seed
        var written = 0
        var stroke = 0
        while (written < points) {
            val count = minOf(pointsPerStroke, points - written)
            val buffer = ByteBuffer.allocate(count * 36).order(ByteOrder.LITTLE_ENDIAN)
            var x = 2000 + (stroke % 9) * 6000
            var y = 500 + (stroke / 9 % 400) * 160
            for (i in 0 until count) {
                state = state * 6364136223846793005L + 1442695040888963407L
                x = (x + ((state ushr 40) % 41).toInt() - 12).coerceIn(0, 65535)
                y = (y + ((state ushr 50) % 7).toInt() - 3).coerceIn(0, 65535)
                buffer.putShort(x.toShort())
                buffer.putShort(y.toShort())
                buffer.putDouble(0.25 + ((state ushr 33) % 48) / 64.0) // pressure, a float value
                buffer.putDouble(1_733_040_000_000.0 + stroke * 2_000.0 + i * 8.25) // t
                buffer.putDouble(0.0)
                buffer.putDouble(0.0)
            }
            if (stroke > 0) json.append(',')
            json.append("""{"baseWidth":3.5,"pressureEnabled":true,"color":"#202333","purpose":"handwriting","brush":"fineliner","opacity":1,"famdPts":"""")
            encode85(buffer.array(), json)
            json.append("""","famdPtr":"pen"}""")
            written += count
            stroke++
        }
        json.append("""]},"worksheets":[],"paperStyle":"dots","textFields":[{"id":"tf-1","text":"Grüezi","x":0.1,"y":0.1}]}""")
        val payload = json.toString()
        val crc = CRC32().also { it.update(payload.toByteArray(Charsets.UTF_8)) }
        val out = ByteArrayOutputStream(payload.length + body.length + 128)
        out.write(body.toByteArray(Charsets.UTF_8))
        out.write("\n\n<!-- fanotes-famd:v2 chars=${payload.length} crc=${"%08x".format(crc.value)} -->\n".toByteArray(Charsets.UTF_8))
        out.write(payload.toByteArray(Charsets.UTF_8))
        out.write('\n'.code)
        return out.toByteArray()
    }

    /** A v1 note file of about [points] points: plain JSON points. */
    fun v1File(points: Int, pointsPerStroke: Int = 200, seed: Long = 7L, body: String = "# Gross\n\nSynthetisch."): ByteArray {
        val json = StringBuilder(points * 120 + 4096)
        json.append("""{"schema":"fanotes-famd-v1","updatedAt":"2026-12-01T08:00:00.000Z","ink":{"schemaVersion":1,"title":"Gross","paperStyle":"dots","sourceWidth":1800,"sourceHeight":25460,"strokes":[""")
        var state = seed
        var written = 0
        var stroke = 0
        while (written < points) {
            val count = minOf(pointsPerStroke, points - written)
            if (stroke > 0) json.append(',')
            json.append("""{"points":[""")
            var x = 0.03 + (stroke % 9) * 0.1
            var y = 0.01 + (stroke / 9 % 400) * 0.0024
            for (i in 0 until count) {
                state = state * 6364136223846793005L + 1442695040888963407L
                x += (((state ushr 40) % 41).toInt() - 12) / 100000.0
                y += (((state ushr 50) % 7).toInt() - 3) / 100000.0
                if (i > 0) json.append(',')
                json.append("""{"x":""").append(jsNum(x)).append(""","y":""").append(jsNum(y))
                    .append(""","t":""").append(jsNum(1_733_040_000_000.0 + stroke * 2_000.0 + i * 8.25))
                    .append(""","pressure":""").append(jsNum(0.25 + ((state ushr 33) % 48) / 64.0))
                    .append(""","tiltX":0,"tiltY":0,"pointerType":"pen"}""")
            }
            json.append("""],"baseWidth":3.5,"pressureEnabled":true,"color":"#202333","purpose":"handwriting"}""")
            written += count
            stroke++
        }
        json.append("""]},"worksheets":[]}""")
        val payload = json.toString()
        val prefix = if (body.isEmpty()) "" else "$body\n\n"
        return "$prefix<!-- fanotes-famd:v1 chars=${payload.length} -->\n$payload\n".toByteArray(Charsets.UTF_8)
    }

    private fun jsNum(value: Double): String = ch.fasrv.fanotes.json.jsNumber(value)

    /** A drawn document of [strokes] strokes with [pointsPerStroke] points each, built in memory. */
    fun document(strokes: Int, pointsPerStroke: Int, seed: Long = 11L): InkDocument {
        var state = seed
        val list = ArrayList<InkStroke>(strokes)
        for (s in 0 until strokes) {
            var x = 0.05 + (s % 9) * 0.1
            var y = 0.02 + (s / 9 % 300) * 0.003
            val points = ArrayList<StrokePoint>(pointsPerStroke)
            for (i in 0 until pointsPerStroke) {
                state = state * 6364136223846793005L + 1442695040888963407L
                x += (((state ushr 40) % 41).toInt() - 12) / 100000.0
                y += (((state ushr 50) % 7).toInt() - 3) / 100000.0
                points += StrokePoint(x, y, 1_000.0 + s * 2_000.0 + i * 8.0, 0.25 + ((state ushr 33) % 48) / 64.0, 0.0, 0.0, "pen")
            }
            list += InkStroke(points, 3.5, true, "#202333")
        }
        return newInkDocument("Gross", "dots", "2026-12-01T08:00:00.000Z").copy(sourceWidth = 1800.0, sourceHeight = 25_460.0, strokes = list)
    }
}

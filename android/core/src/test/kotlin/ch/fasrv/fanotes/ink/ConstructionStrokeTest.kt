package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.json.JsonValue
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** The desktop tags helper lines of a construction with `construction: true`; Android must keep the flag. */
class ConstructionStrokeTest {
    private fun strokeJson(): JsonValue.Obj {
        val point = JsonValue.Obj()
        point.put("x", JsonValue.Num("0.1", 0.1))
        point.put("y", JsonValue.Num("0.2", 0.2))
        val second = JsonValue.Obj()
        second.put("x", JsonValue.Num("0.3", 0.3))
        second.put("y", JsonValue.Num("0.4", 0.4))
        val obj = JsonValue.Obj()
        obj.put("points", JsonValue.Arr(mutableListOf<JsonValue>(point, second)))
        obj.put("color", JsonValue.Str("#9aa3b0"))
        obj.put("construction", JsonValue.Bool(true))
        return obj
    }

    @Test
    fun constructionFlagSurvivesARoundTrip() {
        val stroke = assertNotNull(parseStroke(strokeJson()))
        val written = stroke.toJson()
        assertEquals(JsonValue.Bool(true), written["construction"])
        val again = assertNotNull(parseStroke(written))
        assertTrue(again.toJson().fields.containsKey("construction"))
    }
}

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

    private fun layerDefinition(id: String, name: String, order: Int, visible: Boolean, locked: Boolean): JsonValue.Obj {
        val obj = JsonValue.Obj()
        obj.put("id", JsonValue.Str(id))
        obj.put("name", JsonValue.Str(name))
        obj.put("color", JsonValue.Str("#aa0000"))
        obj.put("visible", JsonValue.Bool(visible))
        obj.put("locked", JsonValue.Bool(locked))
        obj.put("order", JsonValue.Num(order.toString(), order.toDouble()))
        return obj
    }

    @Test
    fun layerIdAndUnknownStrokeFieldsSurviveARoundTrip() {
        val source = strokeJson()
        source.put("layerId", JsonValue.Str("l1"))
        val inner = JsonValue.Obj()
        inner.put("a", JsonValue.Str("kept"))
        source.put("futureField", inner)
        val stroke = assertNotNull(parseStroke(source))
        val written = stroke.toJson()
        // construction stays next to layerId: an app without layers still shows a construction stroke.
        assertEquals(JsonValue.Bool(true), written["construction"])
        assertEquals(JsonValue.Str("l1"), written["layerId"])
        assertEquals("kept", (written["futureField"] as JsonValue.Obj).string("a"))
    }

    @Test
    fun layerDefinitionsOfTheDocumentPassThroughUnchanged() {
        val document = JsonValue.Obj()
        document.put("title", JsonValue.Str("Konstruktion"))
        val strokes = JsonValue.Arr(mutableListOf<JsonValue>(strokeJson().also { it.put("layerId", JsonValue.Str("l1")) }))
        document.put("strokes", strokes)
        val layers = JsonValue.Arr(mutableListOf<JsonValue>(
            layerDefinition("construction", "", 0, true, false),
            layerDefinition("l1", "L\u00f6sung", 1, false, true),
        ))
        document.put("constructionLayers", layers)
        document.put("activeConstructionLayer", JsonValue.Str("l1"))
        val restored = parseInkDocument(document, "t", "blank", "2026-01-01T00:00:00.000Z")
        val written = restored.toJson()
        val kept = assertNotNull(written.array("constructionLayers"))
        assertEquals(2, kept.items.size)
        val second = kept.items[1] as JsonValue.Obj
        assertEquals("l1", second.string("id"))
        assertEquals("L\u00f6sung", second.string("name"))
        assertEquals(JsonValue.Bool(false), second["visible"])
        assertEquals(JsonValue.Bool(true), second["locked"])
        assertEquals("l1", written.string("activeConstructionLayer"))
        val stroke = (assertNotNull(written.array("strokes")).items[0]) as JsonValue.Obj
        assertEquals("l1", stroke.string("layerId"))
        assertEquals(JsonValue.Bool(true), stroke["construction"])
    }
}

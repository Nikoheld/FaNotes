package ch.fasrv.fanotes.famd

import ch.fasrv.fanotes.json.JsonValue
import kotlin.test.Test
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class InkShellGuardTest {
    @Test
    fun anEditingPayloadWithoutItsStrokesIsNeverWritten() {
        val shell = inkShell(JsonValue.Obj(), marks = true)
        val payload = JsonValue.Obj().put("ink", shell)
        assertFailsWith<IllegalStateException> { serializeFamd("# Note", payload, "v2") }
        assertFailsWith<IllegalStateException> { serializeFamd("# Note", payload, "v1") }
    }

    @Test
    fun anOrdinaryPayloadStillWrites() {
        val payload = JsonValue.Obj().put("ink", JsonValue.Obj())
        assertTrue(serializeFamd("# Note", payload, "v2").contains("fanotes-famd"))
    }
}

package ch.fasrv.fanotes.famd

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.TestFactory

/** Files with zeros for their content, as a power cut leaves them: the cases the desktop checks too (`check-sync-zeroed-file.mjs`). */
class ZeroedFileTest {
    private val cases = (parseJson(java.io.File("../../fanotes/scripts/fixtures/zeroed-file-cases.json").readText()) as JsonValue.Obj)
        .array("cases")!!.items.map { it as JsonValue.Obj }

    private fun JsonValue.Obj.says(key: String) = (fields[key] as? JsonValue.Bool)?.value ?: false

    @TestFactory
    fun everySharedCase(): List<DynamicTest> {
        assertTrue(cases.size >= 23)
        return cases.map { case ->
            DynamicTest.dynamicTest(case.string("name")!!) {
                val path = case.string("path")!!
                val bytes = case.array("parts")!!.items.map { it as JsonValue.Obj }.fold(ByteArray(0)) { before, part ->
                    before + ((part.fields["zeros"] as? JsonValue.Num)?.let { ByteArray(it.value.toInt()) } ?: part.string("text")!!.encodeToByteArray())
                }
                assertEquals(case.says("unreadable"), noteSyncKind(path, bytes) == NoteSyncKind.UNREADABLE)
                assertEquals(case.says("unreadable"), identitySyncBytes(path, bytes) == null)
                assertEquals(case.says("whole"), isOnlyZeros(bytes))
                assertEquals(case.says("whole"), isOnlyZeros(bytes.inputStream()))
            }
        }
    }
}

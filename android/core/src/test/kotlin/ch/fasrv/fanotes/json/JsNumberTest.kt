package ch.fasrv.fanotes.json

import kotlin.test.Test
import kotlin.test.assertEquals

class JsNumberTest {
    @Test
    fun matchesEcmaScriptNumberToString() {
        val cases = mapOf(
            0.0001 to "0.0001", 0.000001 to "0.000001", 1e-7 to "1e-7", 1.5e-7 to "1.5e-7", 1e21 to "1e+21",
            1.2345e22 to "1.2345e+22", 123456789012345680000.0 to "123456789012345680000", -0.5 to "-0.5",
            1234.5678 to "1234.5678", 1e17 to "100000000000000000", 12345678.9 to "12345678.9", 5e-324 to "5e-324", 1.5e-323 to "1.5e-323", 1e-323 to "1e-323",
            -2.5e-9 to "-2.5e-9", 0.1 to "0.1", 3.0 to "3", -7.0 to "-7",
        )
        for ((value, expected) in cases) assertEquals(expected, jsNumber(value), "value $value")
    }
}

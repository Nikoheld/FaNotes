package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

class MathEngineHugeExponentTest {
    @Test
    fun hugeIntegerExponentInAPolynomialActionDoesNotLoopBillionsOfTimes() {
        val started = System.nanoTime()
        // 10^9 passed the literal-exponent guard, then the polynomial path multiplied a billion times.
        runCatching { solveMathExpression("2^(10^9)", "simplify") }
        val ms = (System.nanoTime() - started) / 1_000_000
        assertTrue(ms < 2_000, "took $ms ms")
    }

    @Test
    fun smallNumericPowersStillSimplify() {
        assertEquals("8", solveMathExpression("2^3", "simplify").steps.single().expression)
    }

    @Test
    fun variablePowersBeyondTheDegreeCapAreRefused() {
        assertFailsWith<MathEngineException> { solveMathExpression("x^(10^9)", "simplify") }
    }
}

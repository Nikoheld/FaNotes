package ch.fasrv.fanotes.study

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals

class StudyCardIdsTest {
    @Test fun termsWithoutIdsKeepTheSameIdsOnEveryParse() {
        val body = """{"v":1,"terms":[{"term":"Zelle","definition":"Kleinste Einheit"},{"term":"Zelle","definition":"Kleinste Einheit"},{"id":"keep","term":"A","definition":"B"}]}"""
        val first = parseTermData(body)!!.terms.map { it.id }
        val second = parseTermData(body)!!.terms.map { it.id }
        assertEquals(first, second)
        assertEquals(3, first.toSet().size, "a repeated entry still gets its own id")
        assertEquals("keep", first[2])
        assertNotEquals("", first[0])
    }

    @Test fun plateItemsWithoutIdsKeepTheSameIdsOnEveryParse() {
        val body = """{"v":1,"items":[{"label":"Herz","note":"x"},{"label":"Lunge","note":"y"}]}"""
        assertEquals(parsePlateData(body)!!.items.map { it.id }, parsePlateData(body)!!.items.map { it.id })
    }
}

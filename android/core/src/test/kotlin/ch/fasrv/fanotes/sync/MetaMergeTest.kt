package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * The `.fanotes/` metadata merge gives the same bytes as the desktop's (src/lib/sync/metaMerge.ts): the vectors in
 * `fanotes/scripts/fixtures/meta-merge-vectors.json` are generated from the TypeScript code
 * (`node scripts/meta-merge-vectors.mjs`) and checked here byte for byte, with the per-path policy.
 */
class MetaMergeTest {
    private val fixture: JsonValue.Obj by lazy {
        var directory: File? = File(System.getProperty("user.dir")).absoluteFile
        var file: File? = null
        while (directory != null && file == null) {
            file = File(directory, "fanotes/scripts/fixtures/meta-merge-vectors.json").takeIf { it.isFile }
            directory = directory.parentFile
        }
        parseJson(assertNotNull(file, "fanotes/scripts/fixtures/meta-merge-vectors.json not found").readText(Charsets.UTF_8)) as JsonValue.Obj
    }

    private fun JsonValue.Obj.text(key: String): String? = (fields[key] as? JsonValue.Str)?.value

    @Test
    fun theSharedVectorsMergeToTheSameBytesAsTheDesktop() {
        val vectors = fixture.array("vectors")!!.items.map { it as JsonValue.Obj }
        assertTrue(vectors.size >= 25)
        for (vector in vectors) {
            val name = vector.text("name")!!
            val tieJson = vector.obj("tie")!!
            val tie = MetaMergeTie(
                tieJson.double("localMtimeMs")!!.toLong(),
                tieJson.double("remoteMtimeMs")!!.toLong(),
                tieJson.text("localDevice")!!,
                tieJson.text("remoteDevice")!!,
            )
            val local = vector.text("local")!!.toByteArray(Charsets.UTF_8)
            val out = mergeMetaJson(vector.text("base")?.toByteArray(Charsets.UTF_8), local, vector.text("remote")!!.toByteArray(Charsets.UTF_8), tie, vector.text("path"))
            assertEquals(vector.text("expected"), out?.toString(Charsets.UTF_8), name)
            assertEquals(vector.text("canonicalLocal"), canonicalMetaBytes(local)?.toString(Charsets.UTF_8), "$name (canonical)")
        }
    }

    @Test
    fun everyPathGetsTheSamePolicyAsOnTheDesktop() {
        val policies = fixture.array("policies")!!.items.map { it as JsonValue.Obj }
        assertTrue(policies.size >= 20)
        for (entry in policies) {
            val expected = when (entry.text("policy")) {
                "merge" -> MetaSyncPolicy.MERGE
                "three-way" -> MetaSyncPolicy.THREE_WAY
                "whole" -> MetaSyncPolicy.WHOLE
                else -> null
            }
            assertEquals(expected, metaSyncPolicy(entry.text("path")!!), entry.text("path"))
        }
    }

    @Test
    fun aLayoutOnlyDifferenceIsTheSameIdentityForSync() {
        val pretty = "{\n  \"version\": 1,\n  \"colors\": {\n    \"Bio\": \"#f00\"\n  }\n}\n".toByteArray()
        val compact = "{\"colors\":{\"Bio\":\"#f00\"},\"version\":1}".toByteArray()
        assertTrue(ch.fasrv.fanotes.famd.identitySyncBytes(".fanotes/folder-colors.json", pretty).contentEquals(ch.fasrv.fanotes.famd.identitySyncBytes(".fanotes/folder-colors.json", compact)))
        // Not metadata: the bytes stay the identity.
        assertTrue(!ch.fasrv.fanotes.famd.identitySyncBytes("Daten/colors.json", pretty).contentEquals(ch.fasrv.fanotes.famd.identitySyncBytes("Daten/colors.json", compact)))
    }
}

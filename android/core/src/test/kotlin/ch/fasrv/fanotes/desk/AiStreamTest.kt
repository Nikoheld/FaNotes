package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.util.concurrent.TimeUnit
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy

/** The LM Studio / provider client against a fake server: streaming, reasoning, retry, errors, timeouts, cancel. */
class AiStreamTest {
    private fun sse(vararg events: String) = events.joinToString("") { "data: $it\n\n" }
    private fun delta(text: String) = """{"choices":[{"delta":{"content":${ch.fasrv.fanotes.json.escapeJson(text)}}}]}"""
    private fun sseResponse(body: String) = MockResponse().setHeader("Content-Type", "text/event-stream").setBody(body)
    private fun jsonResponse(code: Int, body: String) = MockResponse().setResponseCode(code).setHeader("Content-Type", "application/json").setBody(body)

    private fun job(server: MockWebServer, provider: String = "lmstudio"): AiCall {
        val origin = "http://127.0.0.1:${server.port}"
        val prepared = prepareAiJob(provider, origin, "model-x", listOf("spelling"), "", "Titel", "Titel.md", "# Text", emptyList())
        return aiTransformCall(prepared, "", "", stream = true)
    }

    private fun client() = AiStreamClient(sleep = {}, backoffMillis = 1)

    @Test
    fun streamsVisibleTextAndDropsReasoning() {
        MockWebServer().use { server ->
            server.enqueue(
                sseResponse(
                    sse(
                        """{"choices":[{"delta":{"reasoning_content":"verborgen"}}]}""",
                        delta("<thi"), delta("nk>geheim</th"), delta("ink>Hallo "), delta("Welt"),
                        """{"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":3}}""",
                        "[DONE]",
                    ),
                ),
            )
            server.start()
            val shown = mutableListOf<String>()
            val result = client().run(job(server), "lmstudio", onText = { shown += it })
            assertEquals("Hallo Welt", result.text)
            assertEquals(12, result.inputTokens)
            assertEquals(3, result.outputTokens)
            assertFalse(result.truncated)
            assertTrue(shown.size >= 2 && shown.none { it.contains("think") || it.contains("geheim") || it.contains("verborgen") }, shown.toString())
            assertEquals("Hallo Welt", shown.last())
            val sent = parseJson(server.takeRequest().body.readUtf8()) as JsonValue.Obj
            assertEquals(true, sent.bool("stream"))
            assertEquals(true, sent.obj("stream_options")?.bool("include_usage"))
        }
    }

    @Test
    fun sendsTheTokenAsBearerHeaderOnly() {
        MockWebServer().use { server ->
            server.enqueue(sseResponse(sse(delta("ok"), "[DONE]")))
            server.start()
            val prepared = prepareAiJob("lmstudio", "http://127.0.0.1:${server.port}", "m", listOf("spelling"), "", "T", "T.md", "x", emptyList())
            client().run(aiTransformCall(prepared, "lm-secret-token", "", stream = true), "lmstudio")
            val request = server.takeRequest()
            assertEquals("Bearer lm-secret-token", request.getHeader("Authorization"))
            assertFalse(request.path.orEmpty().contains("lm-secret-token"))
        }
    }

    @Test
    fun retriesRateLimitsThenSucceeds() {
        MockWebServer().use { server ->
            server.enqueue(jsonResponse(429, """{"error":{"message":"Rate limit reached"}}""").setHeader("Retry-After", "0"))
            server.enqueue(jsonResponse(503, """{"error":{"message":"overloaded"}}"""))
            server.enqueue(sseResponse(sse(delta("fertig"), "[DONE]")))
            server.start()
            val states = mutableListOf<String>()
            assertEquals("fertig", client().run(job(server), "lmstudio", onStatus = { states += it }).text)
            assertEquals(3, server.requestCount)
            assertEquals(2, states.count { it == "retrying" })
        }
    }

    @Test
    fun givesUpAfterThreeServerErrors() {
        MockWebServer().use { server ->
            repeat(3) { server.enqueue(jsonResponse(500, """{"error":{"message":"boom"}}""")) }
            server.start()
            val error = assertFailsWith<AiProviderException> { client().run(job(server), "lmstudio") }
            assertEquals(AiFailure.ServerError, error.failure)
            assertEquals(3, server.requestCount)
        }
    }

    @Test
    fun classifiesFailuresAndDoesNotRetryThem() {
        val cases = listOf(
            Triple(401, """{"error":{"message":"Invalid token"}}""", AiFailure.Unauthorized),
            Triple(429, """{"error":{"message":"You exceeded your current quota","code":"insufficient_quota"}}""", AiFailure.NoCredit),
            Triple(404, """{"error":"No models loaded. Please load a model."}""", AiFailure.NoModel),
            Triple(400, """{"error":{"message":"the model is loaded with context length of only 4096 tokens, n_ctx exceeded"}}""", AiFailure.ContextTooLong),
            Triple(404, """{"error":{"message":"model 'x' not found"}}""", AiFailure.ModelMissing),
        )
        for ((code, body, expected) in cases) {
            MockWebServer().use { server ->
                server.enqueue(jsonResponse(code, body))
                server.start()
                val error = assertFailsWith<AiProviderException> { client().run(job(server), "lmstudio") }
                assertEquals(expected, error.failure, body)
                assertEquals(1, server.requestCount, "$expected is not retried")
            }
        }
    }

    @Test
    fun reportsAServerThatIsNotRunning() {
        val server = MockWebServer()
        server.start()
        val call = job(server)
        server.shutdown()
        val error = assertFailsWith<AiProviderException> { client().run(call, "lmstudio") }
        assertEquals(AiFailure.Unreachable, error.failure)
        assertTrue(error.message!!.contains("LM Studio läuft nicht"))
    }

    @Test
    fun timesOutWhenNoFirstTokenArrives() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
            server.start()
            val error = assertFailsWith<AiProviderException> { client().run(job(server), "lmstudio", firstTokenSeconds = 1) }
            assertEquals(AiFailure.Timeout, error.failure)
        }
    }

    @Test
    fun cancelStopsTheRequest() {
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
            server.start()
            val cancel = AiCancel()
            Thread { Thread.sleep(300); cancel.cancel() }.start()
            val started = System.nanoTime()
            val error = assertFailsWith<AiProviderException> { client().run(job(server), "lmstudio", cancel, firstTokenSeconds = 30) }
            assertEquals(AiFailure.Cancelled, error.failure)
            assertTrue(TimeUnit.NANOSECONDS.toSeconds(System.nanoTime() - started) < 10)
        }
    }

    @Test
    fun flagsATruncatedAnswerAndReasoningOnlyAnswer() {
        MockWebServer().use { server ->
            server.enqueue(sseResponse(sse(delta("# Teil"), """{"choices":[{"delta":{},"finish_reason":"length"}]}""", "[DONE]")))
            server.enqueue(sseResponse(sse("""{"choices":[{"delta":{"reasoning_content":"ich denke"}}]}""", """{"choices":[{"delta":{},"finish_reason":"length"}]}""", "[DONE]")))
            server.start()
            assertTrue(client().run(job(server), "lmstudio").truncated)
            assertEquals(AiFailure.ReasoningOnly, assertFailsWith<AiProviderException> { client().run(job(server), "lmstudio") }.failure)
        }
    }

    @Test
    fun ollamaStreamsNewlineDelimitedJson() {
        MockWebServer().use { server ->
            server.enqueue(
                MockResponse().setHeader("Content-Type", "application/x-ndjson").setBody(
                    "{\"message\":{\"content\":\"Oll\"}}\n{\"message\":{\"thinking\":\"x\",\"content\":\"ama\"}}\n{\"done\":true,\"done_reason\":\"stop\",\"prompt_eval_count\":4,\"eval_count\":2}\n",
                ),
            )
            server.start()
            val result = client().run(job(server, "ollama"), "ollama")
            assertEquals("Ollama", result.text)
            assertEquals(4, result.inputTokens)
            assertEquals(2, result.outputTokens)
        }
    }

    @Test
    fun cloudEventsAreReadIntoOneShape() {
        fun read(provider: String, vararg events: String): AiStreamState {
            val state = AiStreamState()
            events.forEach { readAiEvent(provider, parseJson(it) as JsonValue.Obj, state) }
            return state
        }
        val openai = read(
            "openai",
            """{"type":"response.reasoning_summary_text.delta","delta":"versteckt"}""",
            """{"type":"response.output_text.delta","delta":"Open"}""",
            """{"type":"response.output_text.delta","delta":"AI"}""",
            """{"type":"response.completed","response":{"usage":{"input_tokens":5,"output_tokens":2}}}""",
        )
        assertEquals("OpenAI", openai.raw.toString())
        assertEquals("versteckt", openai.reasoning.toString())
        assertEquals(5, openai.inputTokens)

        val anthropic = read(
            "anthropic",
            """{"type":"message_start","message":{"usage":{"input_tokens":7}}}""",
            """{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"hm"}}""",
            """{"type":"content_block_delta","delta":{"type":"text_delta","text":"Claude"}}""",
            """{"type":"message_delta","delta":{"stop_reason":"max_tokens"},"usage":{"output_tokens":4}}""",
        )
        assertEquals("Claude", anthropic.raw.toString())
        assertEquals("length", anthropic.finish)

        val gemini = read("gemini", """{"candidates":[{"content":{"parts":[{"text":"denkt","thought":true},{"text":"Gemini"}]},"finishReason":"STOP"}]}""")
        assertEquals("Gemini", gemini.raw.toString())

        val overloaded = assertFailsWith<AiProviderException> { read("anthropic", """{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}""") }
        assertEquals(AiFailure.ServerError, overloaded.failure)
    }

    @Test
    fun reasoningHelpers() {
        assertEquals("Antwort", stripReasoning("<think>plan</think>\n\nAntwort"))
        assertEquals("Vorn  mitte  hinten", stripReasoning("Vorn <think>a</think> mitte <thinking>b</thinking> hinten"))
        assertEquals("Denken ohne Ende", stripReasoning("Denken ohne Ende <think>..."))
        assertEquals("Antwort", stripReasoning("verbrauchter Anfang</think>Antwort"))
        assertEquals("", visibleStreamText("<think>noch am Denken"))
        assertEquals("Hallo", visibleStreamText("Hallo <thi"))
        assertEquals("a < b", visibleStreamText("a < b"))
    }

    @Test
    fun parsersHandleSplitChunks() {
        val events = mutableListOf<String>()
        val sse = AiSseParser { events += it }
        sse.push("data: {\"a\""); sse.push(":1}\n\ndata: [DO"); sse.push("NE]\r\n\r\n"); sse.end()
        assertEquals(listOf("{\"a\":1}", "[DONE]"), events)
        val lines = mutableListOf<String>()
        val nd = AiNdjsonParser { lines += it }
        nd.push("{\"a\":1}\n{\"b\""); nd.push(":2}\n"); nd.end()
        assertEquals(listOf("{\"a\":1}", "{\"b\":2}"), lines)
    }

    @Test
    fun lmStudioModelListUsesTheNativeListAndFallsBack() {
        val native = """{"data":[
            {"id":"qwen-vl","type":"vlm","state":"loaded","max_context_length":32768,"loaded_context_length":8192},
            {"id":"llama-8b","type":"llm","state":"not-loaded","max_context_length":131072},
            {"id":"nomic-embed","type":"embeddings","state":"not-loaded"}]}"""
        val models = parseAiModels("lmstudio", native)
        assertEquals(listOf("qwen-vl", "llama-8b"), models.map { it.key })
        assertTrue(models[0].loaded)
        assertEquals(true, models[0].vision)
        assertEquals(8192, models[0].contextLength)
        assertFalse(models[1].loaded)
        assertEquals("$LM_URL/api/v0/models", aiModelsGet("lmstudio", LM_URL, "", "").url)
        assertEquals("$LM_URL/v1/models", aiModelsFallbackGet("lmstudio", LM_URL, "", "")?.url)
        assertEquals(listOf("plain"), parseAiModels("lmstudio", """{"data":[{"id":"plain"},{"id":"text-embedding-x"}]}""").map { it.key })
    }

    @Test
    fun cloudModelListsAreFilteredAndOrdered() {
        val openai = parseAiModels("openai", """{"data":[{"id":"gpt-4o-mini"},{"id":"gpt-5"},{"id":"text-embedding-3-small"},{"id":"whisper-1"},{"id":"o3"}]}""")
        assertEquals(listOf("gpt-5", "gpt-4o-mini", "o3"), openai.map { it.key })
        val anthropic = parseAiModels("anthropic", """{"data":[{"id":"claude-3-haiku","created_at":"2024-01-01T00:00:00Z"},{"id":"claude-new","created_at":"2026-01-01T00:00:00Z","max_input_tokens":200000,"capabilities":{"image_input":{"supported":true}}}]}""")
        assertEquals(listOf("claude-new", "claude-3-haiku"), anthropic.map { it.key })
        assertEquals(200000, anthropic[0].contextLength)
        val gemini = parseAiModels("gemini", """{"models":[
            {"name":"models/gemini-2.5-pro","supportedGenerationMethods":["generateContent"]},
            {"name":"models/gemini-3-flash","supportedGenerationMethods":["generateContent"]},
            {"name":"models/gemini-3-flash-preview-05-20","supportedGenerationMethods":["generateContent"]},
            {"name":"models/text-embedding-004","supportedGenerationMethods":["embedContent"]}]}""")
        assertEquals(listOf("gemini-3-flash", "gemini-2.5-pro", "gemini-3-flash-preview-05-20"), gemini.map { it.key })
    }

    @Test
    fun lanAddressesAreAcceptedWithoutSchemeOrV1Suffix() {
        assertEquals("http://192.168.1.20:1234", localAiOrigin("192.168.1.20:1234", "lmstudio"))
        assertEquals("http://localhost:1234", localAiOrigin("http://localhost:1234/v1/", "lmstudio"))
        assertFailsWith<IllegalArgumentException> { localAiOrigin("http://example.com:1234", "lmstudio") }
    }

    @Test
    fun everyErrorSentenceIsInTheEnglishCatalog() {
        val catalog = AiStreamTest::class.java.getResourceAsStream("/en.json")!!.readBytes().decodeToString()
        val parsed = parseJson(catalog) as JsonValue.Obj
        val missing = allAiFailureTexts().filter { parsed.string(it) == null }
        assertTrue(missing.isEmpty(), "en.json fehlt: $missing")
    }

    private companion object {
        const val LM_URL = "http://192.168.1.20:1234"
    }
}

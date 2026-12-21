package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonArray
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify

/*
 * A picture in a request to an AI provider: how large it is painted, how every provider wants it, and which models read
 * pictures. The same rules as the desktop app (fanotes/electron/aiProviders.mjs, src/lib/areaCapture/geometry.ts).
 */

/** A picture as base64 without the `data:` prefix. */
class AiPicture(val mime: String, val base64: String) {
    val dataUrl: String get() = "data:$mime;base64,$base64"
}

/** Base64 characters of a picture that may be sent (about 1 MB of picture data). */
const val AI_PICTURE_MAX_CHARS = 1_400_000

private const val PICTURE_LONG_SIDE = 1600f
private const val PICTURE_MAX_LONG_SIDE = 2200f
private const val PICTURE_MAX_SCALE = 4f

/** Picture pixels per screen pixel: small areas are painted larger than on screen, so fine handwriting stays readable. */
fun aiPictureScale(width: Float, height: Float): Float {
    val long = maxOf(1f, width, height)
    return minOf(PICTURE_MAX_LONG_SIDE / long, (PICTURE_LONG_SIDE / long).coerceIn(1f, PICTURE_MAX_SCALE))
}

/** The rectangle of a drag, kept inside the sheet; null for a slip of the finger. */
fun aiAreaRect(x0: Float, y0: Float, x1: Float, y1: Float, width: Float, height: Float, minSide: Float): FloatArray? {
    val left = minOf(x0, x1).coerceIn(0f, width)
    val right = maxOf(x0, x1).coerceIn(0f, width)
    val top = minOf(y0, y1).coerceIn(0f, height)
    val bottom = maxOf(y0, y1).coerceIn(0f, height)
    return if (right - left < minSide || bottom - top < minSide) null else floatArrayOf(left, top, right, bottom)
}

// "Input modalities" of the model pages at developers.openai.com/api/docs/models/<id>, read 2026-12-18 (as in aiProviders.mjs).
private val OPENAI_TEXT_ONLY = Regex("^(?:gpt-3|gpt-4(?:$|-\\d{4}|-32k|-turbo-preview)|gpt-oss|o1-mini|o1-preview|o3-mini)")
private val OPENAI_READS_IMAGES = Regex("^(?:gpt-4o|gpt-4\\.1|gpt-4-turbo|gpt-4\\.5|gpt-5|gpt-6|o1|o3|o4|chatgpt-4o)")

/** Whether an OpenAI model reads pictures; null for a name this list does not know. */
fun openAiReadsPictures(id: String): Boolean? = when {
    OPENAI_TEXT_ONLY.containsMatchIn(id) -> false
    OPENAI_READS_IMAGES.containsMatchIn(id) -> true
    else -> null
}

/** Whether the chosen model reads pictures: from the provider's own list, null when nobody says. */
fun aiModelReadsPictures(provider: String, model: String, listed: List<AiListedModel>): Boolean? =
    if (provider == "openai") openAiReadsPictures(model) else listed.firstOrNull { it.key == model }?.vision

/** Asks Ollama what one model can do: its model list does not say, and it ignores a picture the model cannot read. */
fun ollamaShowCall(origin: String, model: String, apiKey: String, username: String): AiCall =
    AiCall("$origin/api/show", authHeaders("ollama", apiKey, username), jsonObject("model" to jsonString(model)).stringify())

/** Whether Ollama's `/api/show` answer lists "vision"; null for a version that does not list capabilities. */
fun parseOllamaReadsPictures(body: String): Boolean? =
    (parseJson(body) as? JsonValue.Obj)?.array("capabilities")?.items?.any { (it as? JsonValue.Str)?.value == "vision" }

internal fun ollamaUser(job: AiJob): JsonValue.Obj {
    val message = jsonObject("role" to jsonString("user"), "content" to jsonString(job.prompt))
    return job.picture?.let { message.put("images", jsonArray(jsonString(it.base64))) } ?: message
}

internal fun anthropicContent(job: AiJob): JsonValue {
    val picture = job.picture ?: return jsonString(job.prompt)
    return jsonArray(
        jsonObject("type" to jsonString("image"), "source" to jsonObject("type" to jsonString("base64"), "media_type" to jsonString(picture.mime), "data" to jsonString(picture.base64))),
        jsonObject("type" to jsonString("text"), "text" to jsonString(job.prompt)),
    )
}

/** LM Studio and other OpenAI-compatible chat endpoints. */
internal fun chatContent(job: AiJob): JsonValue {
    val picture = job.picture ?: return jsonString(job.prompt)
    return jsonArray(
        jsonObject("type" to jsonString("text"), "text" to jsonString(job.prompt)),
        jsonObject("type" to jsonString("image_url"), "image_url" to jsonObject("url" to jsonString(picture.dataUrl))),
    )
}

internal fun openAiInput(job: AiJob): JsonValue {
    val picture = job.picture ?: return jsonString(job.prompt)
    return jsonArray(
        jsonObject(
            "role" to jsonString("user"),
            "content" to jsonArray(
                jsonObject("type" to jsonString("input_text"), "text" to jsonString(job.prompt)),
                jsonObject("type" to jsonString("input_image"), "image_url" to jsonString(picture.dataUrl)),
            ),
        ),
    )
}

internal fun geminiParts(job: AiJob): JsonValue.Arr {
    val text = jsonObject("text" to jsonString(job.prompt))
    val picture = job.picture ?: return jsonArray(text)
    return jsonArray(text, jsonObject("inlineData" to jsonObject("mimeType" to jsonString(picture.mime), "data" to jsonString(picture.base64))))
}

internal fun openCodeParts(prompt: String, picture: AiPicture?): JsonValue.Arr {
    val text = jsonObject("type" to jsonString("text"), "text" to jsonString(prompt))
    if (picture == null) return jsonArray(text)
    return jsonArray(text, jsonObject("type" to jsonString("file"), "mime" to jsonString(picture.mime), "url" to jsonString(picture.dataUrl), "filename" to jsonString("picture")))
}

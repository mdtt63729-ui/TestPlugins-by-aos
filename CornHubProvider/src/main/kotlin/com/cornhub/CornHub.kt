package com.cornhub

import android.util.Base64
import com.lagradost.cloudstream3.app
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.jsoup.Jsoup
import org.jsoup.nodes.Document
import org.jsoup.parser.Parser
import org.json.JSONArray
import java.net.URLEncoder

internal const val UA =
    "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36"

internal fun encodeQuery(value: String): String = URLEncoder.encode(value, "UTF-8")

internal fun String.unescapeHtml(): String = Parser.unescapeEntities(this, false)

internal suspend fun getText(url: String, referer: String? = null): String? = runCatching {
    val headers = mutableMapOf(
        "User-Agent" to UA,
        "Accept" to "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language" to "en-US,en;q=0.9",
    )
    if (referer != null) headers["Referer"] = referer
    app.get(url, headers = headers).body?.string()
}.getOrNull()

internal suspend fun getDoc(url: String, referer: String? = null): Document? =
    getText(url, referer)?.let { Jsoup.parse(it, url) }

internal suspend fun postJson(
    url: String,
    body: String,
    referer: String? = null,
    origin: String? = null,
): String? = runCatching {
    val headers = mutableMapOf(
        "User-Agent" to UA,
        "Accept" to "application/json",
        "Content-Type" to "application/json",
    )
    if (referer != null) headers["Referer"] = referer
    if (origin != null) headers["Origin"] = origin
    app.post(
        url,
        headers = headers,
        requestBody = body.toRequestBody("application/json".toMediaType()),
    ).body?.string()
}.getOrNull()

internal fun absoluteUrl(href: String, base: String): String = when {
    href.startsWith("http://") || href.startsWith("https://") -> href
    href.startsWith("//") -> "https:$href"
    href.startsWith("/") -> base.trimEnd('/') + href
    else -> base.trimEnd('/') + "/" + href
}

internal fun parseDurationMinutes(value: String?): Int? {
    if (value.isNullOrBlank()) return null
    // 1:09:00 or 69:00
    Regex("""(\d{1,3}):(\d{2})(?::(\d{2}))?""").find(value)?.let { m ->
        val a = m.groupValues[1].toIntOrNull() ?: return@let
        val b = m.groupValues[2].toIntOrNull() ?: 0
        val c = m.groupValues[3].toIntOrNull()
        return if (c != null) a * 60 + b else a
    }
    // ISO-8601 P0DT1H9M0S / PT1H9M
    Regex("""P(?:\d+D)?T(?:(\d+)H)?(?:(\d+)M)?""").find(value)?.let { m ->
        val h = m.groupValues[1].toIntOrNull() ?: 0
        val min = m.groupValues[2].toIntOrNull() ?: 0
        if (h == 0 && min == 0) return null
        return h * 60 + min
    }
    return null
}

internal fun yearOf(text: String?): Int? =
    Regex("""(19|20)\d{2}""").find(text ?: "")?.value?.toIntOrNull()

internal fun decodeBase64(value: String): String? = runCatching {
    String(Base64.decode(value, Base64.DEFAULT), Charsets.UTF_8)
}.getOrNull()

private val packerRegex = Regex(
    """eval\(function\(p,a,c,k,e,d\)\{.*?\}\('(.*?)',(\d+),(\d+),'(.*?)'\.split\('\|'\)""",
    setOf(RegexOption.DOT_MATCHES_ALL),
)

/**
 * Dean Edwards packer, the obfuscation used by MissAV and the JavGuru player
 * gateway. Decodes every blob in the page and returns them concatenated.
 */
internal fun unpackPacker(html: String): String {
    val out = StringBuilder()
    packerRegex.findAll(html).forEach { match ->
        val payload = match.groupValues[1]
        val dict = match.groupValues[4].split("|")
        out.append(
            Regex("""\b\w+\b""").replace(payload) { word ->
                val index = word.value.toIntOrNull(36)
                if (index != null && index in dict.indices && dict[index].isNotEmpty()) {
                    dict[index]
                } else {
                    word.value
                }
            }
        )
        out.append('\n')
    }
    return out.toString()
}

internal val m3u8Regex = Regex("""https?://[^"'\s<>\\]+\.m3u8[^"'\s<>\\]*""")
internal val mp4Regex = Regex("""https?://[^"'\s<>\\]+\.mp4[^"'\s<>\\]*""")

internal fun extractM3u8(text: String): List<String> =
    m3u8Regex.findAll(text).map { it.value.unescapeHtml() }.distinct().toList()

internal fun extractMp4(text: String): List<String> =
    mp4Regex.findAll(text).map { it.value.unescapeHtml() }.distinct().toList()

internal fun qualityFromUrl(url: String): Int {
    Regex("""(\d{3,4})x(\d{3,4})""").find(url)?.let { m ->
        return m.groupValues[2].toIntOrNull() ?: 0
    }
    Regex("""(?:^|[^\d])(\d{3,4})p""").find(url)?.let { m ->
        return m.groupValues[1].toIntOrNull() ?: 0
    }
    return 0
}

/**
 * Pulls a balanced JSON array that follows a marker inside a larger blob of
 * JavaScript. Used for the initial state embedded by xHamster.
 */
internal fun jsonArrayAfter(text: String, marker: String): String? {
    val markerIndex = text.indexOf(marker)
    if (markerIndex < 0) return null
    val start = text.indexOf('[', markerIndex)
    if (start < 0) return null

    var depth = 0
    var inString = false
    var escaped = false
    for (index in start until text.length) {
        val char = text[index]
        if (inString) {
            when {
                escaped -> escaped = false
                char == '\\' -> escaped = true
                char == '"' -> inString = false
            }
        } else {
            when (char) {
                '"' -> inString = true
                '[' -> depth++
                ']' -> {
                    depth--
                    if (depth == 0) return text.substring(start, index + 1)
                }
            }
        }
    }
    return null
}

internal fun JSONArray.toList(): List<org.json.JSONObject> =
    (0 until length()).mapNotNull { optJSONObject(it) }

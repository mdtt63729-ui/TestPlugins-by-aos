package com.desi

import com.lagradost.cloudstream3.app
import org.jsoup.Jsoup
import org.jsoup.nodes.Document
import org.jsoup.parser.Parser
import java.net.URLEncoder

internal const val UA =
    "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36"

internal fun encode(value: String): String = URLEncoder.encode(value, "UTF-8")

internal fun unescape(value: String): String = Parser.unescapeEntities(value, false)

internal suspend fun getDoc(url: String, referer: String? = null): Document? = runCatching {
    val headers = mutableMapOf(
        "User-Agent" to UA,
        "Accept" to "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language" to "en-US,en;q=0.9",
    )
    if (referer != null) headers["Referer"] = referer
    Jsoup.parse(app.get(url, headers = headers, allowRedirects = true).body!!.string(), url)
}.getOrNull()

internal fun qualityOf(label: String?): Int {
    if (label.isNullOrBlank()) return 0
    val digits = Regex("""(\d{3,4})""").find(label)?.groupValues?.get(1)?.toIntOrNull()
    return when {
        digits != null && digits >= 2160 -> 2160
        digits != null && digits >= 1080 -> 1080
        digits != null && digits >= 720 -> 720
        digits != null && digits >= 480 -> 480
        digits != null && digits >= 360 -> 360
        label.contains("4k", true) -> 2160
        label.contains("full hd", true) -> 1080
        label.contains("hd", true) -> 720
        else -> 0
    }
}

internal fun durationOf(text: String?): Int? {
    if (text.isNullOrBlank()) return null
    val match = Regex("""(\d{1,3}):(\d{2})(?::(\d{2}))?""").find(text) ?: return null
    val a = match.groupValues[1].toIntOrNull() ?: return null
    val b = match.groupValues[2].toIntOrNull() ?: 0
    val c = match.groupValues[3].toIntOrNull()
    return if (c != null) a * 60 + b else a
}

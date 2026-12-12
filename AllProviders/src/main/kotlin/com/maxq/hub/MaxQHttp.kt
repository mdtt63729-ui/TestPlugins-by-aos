package com.maxq.hub

import com.lagradost.cloudstream3.app
import org.jsoup.nodes.Document
import java.net.URLEncoder

internal const val UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"

internal fun encodeQuery(value: String): String = URLEncoder.encode(value, "UTF-8")

internal fun desktopHeaders(referer: String? = null): Map<String, String> {
    val headers = mutableMapOf(
        "User-Agent" to UA,
        "Accept" to "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language" to "en-US,en;q=0.9",
    )
    if (referer != null) headers["Referer"] = referer
    return headers
}

internal suspend fun getText(url: String, referer: String? = null): String? = runCatching {
    app.get(url, headers = desktopHeaders(referer)).text
}.getOrNull()

internal suspend fun getDoc(url: String, referer: String? = null): Document? = runCatching {
    app.get(url, headers = desktopHeaders(referer)).document
}.getOrNull()

internal fun absoluteUrl(base: String, href: String): String = when {
    href.startsWith("http://") || href.startsWith("https://") -> href
    href.startsWith("//") -> "https:$href"
    href.startsWith("/") -> base.trimEnd('/') + href
    else -> base.trimEnd('/') + "/" + href
}

/**
 * Parses `12:34`, `1:02:03`, `12 min`, `PT12M34S` and plain seconds into
 * seconds. Returns null when nothing sensible is present.
 */
internal fun parseDurationSeconds(value: String?): Int? {
    if (value.isNullOrBlank()) return null
    val text = value.trim()

    Regex("""(?:^|[^\d])(\d{1,3}):(\d{2})(?::(\d{2}))?(?:[^\d]|$)""").find(text)?.let { match ->
        val first = match.groupValues[1].toIntOrNull() ?: return@let
        val second = match.groupValues[2].toIntOrNull() ?: return@let
        val third = match.groupValues[3].toIntOrNull()
        return if (third != null) first * 3600 + second * 60 + third else first * 60 + second
    }

    Regex("""P(?:\d+D)?T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?""").find(text)?.let { match ->
        val hours = match.groupValues[1].toIntOrNull() ?: 0
        val minutes = match.groupValues[2].toIntOrNull() ?: 0
        val seconds = match.groupValues[3].toIntOrNull() ?: 0
        val total = hours * 3600 + minutes * 60 + seconds
        if (total > 0) return total
    }

    Regex("""(\d+)\s*(?:min|minute)""", RegexOption.IGNORE_CASE).find(text)?.let { match ->
        match.groupValues[1].toIntOrNull()?.let { return it * 60 }
    }

    if (Regex("""^\d+$""").matches(text)) return text.toIntOrNull()

    return null
}

internal fun parseDurationMinutes(value: String?): Int? =
    parseDurationSeconds(value)?.div(60)?.takeIf { it > 0 }

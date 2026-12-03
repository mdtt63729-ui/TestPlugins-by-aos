package com.cornhub.providers

import com.cornhub.UA
import com.cornhub.absoluteUrl
import com.cornhub.encodeQuery
import com.cornhub.extractM3u8
import com.cornhub.getDoc
import com.cornhub.getText
import com.cornhub.jsonArrayAfter
import com.cornhub.parseDurationMinutes
import com.cornhub.qualityFromUrl
import com.cornhub.toList
import com.lagradost.cloudstream3.Actor
import com.lagradost.cloudstream3.ActorData
import com.lagradost.cloudstream3.HomePageResponse
import com.lagradost.cloudstream3.LoadResponse
import com.lagradost.cloudstream3.MainAPI
import com.lagradost.cloudstream3.MainPageRequest
import com.lagradost.cloudstream3.SearchResponse
import com.lagradost.cloudstream3.SubtitleFile
import com.lagradost.cloudstream3.TvType
import com.lagradost.cloudstream3.mainPageOf
import com.lagradost.cloudstream3.newHomePageResponse
import com.lagradost.cloudstream3.newMovieLoadResponse
import com.lagradost.cloudstream3.newMovieSearchResponse
import com.lagradost.cloudstream3.utils.ExtractorLink
import com.lagradost.cloudstream3.utils.ExtractorLinkType
import com.lagradost.cloudstream3.utils.newExtractorLink
import org.json.JSONArray
import org.json.JSONObject

/**
 * xHamster mirror. Listing and search pages embed the whole result set as
 * JSON (the videoThumbProps array), and the video page carries a signed
 * multi-quality HLS master URL.
 */
class XHamsterProvider : MainAPI() {

    override var name = "xHamster"
    override var mainUrl = "https://xhamster46.desi"
    override var lang = "en"
    override val hasMainPage = true
    override val supportedTypes = setOf(TvType.Movie)

    override val mainPage = mainPageOf(
        "/newest" to "Latest",
        "/most-viewed" to "Most Viewed",
        "/best" to "Best Rated",
        "/categories/anal" to "Anal",
        "/categories/asian" to "Asian",
        "/categories/milf" to "MILF",
        "/categories/big-tits" to "Big Tits",
        "/categories/indian" to "Indian",
    )

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        val separator = if (request.data.contains("?")) "&" else "?"
        val html = getText("$mainUrl${request.data}${separator}page=$page")
            ?: return newHomePageResponse(request.name, emptyList(), false)
        val items = parseListing(html)
        return newHomePageResponse(request.name, items, items.isNotEmpty())
    }

    override suspend fun search(query: String): List<SearchResponse> {
        val html = getText("$mainUrl/search/${encodeQuery(query)}") ?: return emptyList()
        return parseListing(html)
    }

    override suspend fun load(url: String): LoadResponse? {
        val doc = getDoc(url) ?: return null
        val title = doc.selectFirst("meta[property=og:title]")?.attr("content")
            ?.trim()?.takeIf { it.isNotEmpty() } ?: return null
        val poster = doc.selectFirst("meta[property=og:image]")?.attr("content")
        val plot = doc.selectFirst("meta[property=og:description]")?.attr("content")
            ?: doc.selectFirst("meta[name=description]")?.attr("content")
        val duration = parseDurationMinutes(
            doc.selectFirst("meta[itemprop=duration]")?.attr("content")
        ) ?: Regex(""""xplayerSettings":\{[^}]*?"duration":(\d+)"""")
            .find(doc.html())?.groupValues?.get(1)?.toIntOrNull()?.div(60)
        val tags = doc.select("a[href*=/categories/]").map { it.text().trim() }
            .filter { it.isNotEmpty() }.distinct().take(8)
        val actors = doc.select("a[href*=/pornstars/]").map { it.text().trim() }
            .filter { it.isNotEmpty() }.distinct().take(6)

        return newMovieLoadResponse(title, url, TvType.Movie, url) {
            posterUrl = poster
            this.plot = plot
            this.duration = duration
            this.tags = tags
            this.actors = actors.map { ActorData(Actor(it, null)) }
        }
    }

    override suspend fun loadLinks(
        data: String,
        isCasting: Boolean,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit,
    ): Boolean {
        val html = getText(data) ?: return false
        val streams = extractM3u8(html).sortedByDescending { qualityFromUrl(it) }
        var found = false
        streams.forEach { stream ->
            val quality = qualityFromUrl(stream)
            callback(
                newExtractorLink(
                    source = name,
                    name = if (quality > 0) "$name ${quality}p" else name,
                    url = stream,
                    type = ExtractorLinkType.M3U8,
                ) {
                    this.quality = quality
                    this.headers = mapOf("Referer" to data, "User-Agent" to UA)
                }
            )
            found = true
        }
        return found
    }

    private fun parseListing(html: String): List<SearchResponse> {
        var cursor = 0
        while (true) {
            val marker = html.indexOf("\"videoThumbProps\":", cursor)
            if (marker < 0) return emptyList()
            val arrayText = jsonArrayAfter(html.substring(marker), "\"videoThumbProps\":")
            if (arrayText != null) {
                val items = runCatching { JSONArray(arrayText).toList() }.getOrDefault(emptyList())
                    .mapNotNull { it.toSearchItem() }
                    .distinctBy { it.url }
                if (items.isNotEmpty()) return items
            }
            cursor = marker + "\"videoThumbProps\":".length
        }
    }

    private fun JSONObject.toSearchItem(): SearchResponse? {
        val pageUrl = optString("pageURL").trim()
        val title = optString("title").trim()
        if (pageUrl.isEmpty() || title.isEmpty()) return null
        return newMovieSearchResponse(title, absoluteUrl(pageUrl, mainUrl), TvType.Movie) {
            posterUrl = optString("thumbURL").takeIf { it.startsWith("http") }
        }
    }
}

package com.cornhub.providers

import com.cornhub.UA
import com.cornhub.absoluteUrl
import com.cornhub.encodeQuery
import com.cornhub.extractM3u8
import com.cornhub.extractMp4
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
        // Some mirrors escape slashes inside the embedded player JSON.
        val normalized = html.replace("\\/", "/")
        val masters = (extractM3u8(html) + extractM3u8(normalized)).distinct()

        var found = false
        val emitted = HashSet<String>()

        suspend fun emit(url: String, quality: Int) {
            if (!emitted.add(url)) return
            val resolved = quality.takeIf { it > 0 } ?: qualityFromUrl(url)
            callback(
                newExtractorLink(
                    source = name,
                    name = if (resolved > 0) "$name ${resolved}p" else name,
                    url = url,
                    type = ExtractorLinkType.M3U8,
                ) {
                    this.quality = resolved
                    this.referer = data
                    this.headers = mapOf(
                        "Referer" to data,
                        "Origin" to mainUrl,
                        "User-Agent" to UA,
                    )
                }
            )
            found = true
        }

        for (master in masters) {
            // Expand the master playlist so every resolution is selectable and
            // the player never has to resolve the variants itself.
            val variants = expandMaster(master, data)
            if (variants.isNotEmpty()) {
                variants.forEach { (url, quality) -> emit(url, quality) }
            } else {
                emit(master, qualityFromUrl(master))
            }
        }

        if (!found) {
            // Last resort: some clips expose a direct MP4 instead of HLS.
            (extractMp4(normalized))
                .distinct()
                .forEach { url ->
                    if (!emitted.add(url)) return@forEach
                    val quality = qualityFromUrl(url)
                    callback(
                        newExtractorLink(
                            source = name,
                            name = if (quality > 0) "$name ${quality}p" else name,
                            url = url,
                            type = ExtractorLinkType.VIDEO,
                        ) {
                            this.quality = quality
                            this.referer = data
                            this.headers = mapOf(
                                "Referer" to data,
                                "User-Agent" to UA,
                            )
                        }
                    )
                    found = true
                }
        }

        return found
    }

    /** Reads a master playlist and returns absolute variant URLs + heights. */
    private suspend fun expandMaster(master: String, referer: String): List<Pair<String, Int>> {
        val body = getText(master, referer) ?: return emptyList()
        if (!body.contains("#EXT-X-STREAM-INF")) return emptyList()

        val lines = body.lines().map { it.trim() }
        val out = mutableListOf<Pair<String, Int>>()
        for (index in lines.indices) {
            val line = lines[index]
            if (!line.startsWith("#EXT-X-STREAM-INF")) continue
            val height = Regex("""RESOLUTION=\d+x(\d+)""")
                .find(line)?.groupValues?.get(1)?.toIntOrNull() ?: 0
            val next = lines.getOrNull(index + 1) ?: continue
            if (next.isEmpty() || next.startsWith("#")) continue
            out.add(resolveVariant(master, next) to height)
        }
        return out
    }

    private fun resolveVariant(master: String, variant: String): String = when {
        variant.startsWith("http://") || variant.startsWith("https://") -> variant
        variant.startsWith("/") -> master.substringBefore("//") + "//" +
            master.substringAfter("//").substringBefore("/") + variant
        else -> master.substringBeforeLast('/') + "/" + variant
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

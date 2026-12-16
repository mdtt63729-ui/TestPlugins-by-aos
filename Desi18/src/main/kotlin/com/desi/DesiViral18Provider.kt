package com.desi

import com.lagradost.cloudstream3.HomePageList
import com.lagradost.cloudstream3.HomePageResponse
import com.lagradost.cloudstream3.LoadResponse
import com.lagradost.cloudstream3.MainAPI
import com.lagradost.cloudstream3.MainPageRequest
import com.lagradost.cloudstream3.SearchResponse
import com.lagradost.cloudstream3.SubtitleFile
import com.lagradost.cloudstream3.TvType
import com.lagradost.cloudstream3.mainPageOf
import com.lagradost.cloudstream3.addQuality
import com.lagradost.cloudstream3.newHomePageResponse
import com.lagradost.cloudstream3.newMovieLoadResponse
import com.lagradost.cloudstream3.newMovieSearchResponse
import com.lagradost.cloudstream3.utils.ExtractorLink
import com.lagradost.cloudstream3.utils.ExtractorLinkType
import com.lagradost.cloudstream3.utils.newExtractorLink
import org.json.JSONArray
import org.jsoup.nodes.Document
import org.jsoup.nodes.Element

/**
 * DesiViral18 — clean rewrite of the second provider inside 18+.48868.cs3.
 *
 * WordPress front end (`/latest/`, `/best/`, `/top/`, `/top/in/`,
 * `/category/...`, search). Every card is `<article class="card">` and the
 * player stores its own sources in `#player[data-sources]` as JSON, with the
 * poster on `data-poster`.
 */
class DesiViral18Provider : MainAPI() {

    override var mainUrl = "https://p4455.com"
    override var name = "DesiViral 18+"
    override var lang = "hi"
    override val hasMainPage = true
    override val supportedTypes = setOf(TvType.NSFW)

    override val mainPage = mainPageOf(
        "/latest/" to "🆕 Latest",
        "/best/" to "⭐ Best",
        "/top/" to "🔥 Top",
        "/top/in/" to "🇮🇳 Top India",
        "/category/onlyfans-video-collection/" to "Onlyfans",
        "/category/premium-clips/" to "Premium Clips",
        "/category/amateur/" to "Amateur",
        "/category/hard/" to "Hard",
        "/category/tango/" to "Tango",
        "/category/village/" to "Village",
        "/category/cam/" to "Cam",
        "/category/chamet/" to "Chamet",
        "/category/watch-desi-hd-porn-video-free/" to "Desi HD",
    )

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        val path = request.data.trimEnd('/')
        val url = if (page <= 1) "$mainUrl$path/" else "$mainUrl$path/page/$page/"
        val doc = getDoc(url) ?: return newHomePageResponse(request.name, emptyList(), false)
        val items = parseCards(doc)
        return newHomePageResponse(
            HomePageList(request.name, items),
            hasNext = items.isNotEmpty() && doc.selectFirst("a[href*=/page/]") != null,
        )
    }

    override suspend fun search(query: String): List<SearchResponse> {
        if (query.isBlank()) return emptyList()
        val doc = getDoc("$mainUrl/search/?q=${encode(query.trim())}") ?: return emptyList()
        return parseCards(doc)
    }

    override suspend fun load(url: String): LoadResponse? {
        val doc = getDoc(url) ?: return null
        val title = doc.selectFirst("h1")?.text()?.trim()?.takeIf { it.isNotEmpty() }
            ?: return null
        val poster = doc.selectFirst("#player[data-poster]")?.attr("data-poster")
            ?.takeIf { it.startsWith("http") }
            ?: doc.selectFirst("meta[property=og:image]")?.attr("content")
                ?.takeIf { it.startsWith("http") }
        val tags = doc.select("a[href*=/category/]").map { it.text().trim() }
            .filter { it.isNotEmpty() && it.length < 40 }.distinct().take(10)
        return newMovieLoadResponse(title, url, TvType.NSFW, url) {
            this.posterUrl = poster
            this.tags = tags
        }
    }

    override suspend fun loadLinks(
        data: String,
        isCasting: Boolean,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit,
    ): Boolean {
        val doc = getDoc(data) ?: return false
        val player = doc.selectFirst("#player") ?: return false

        val sources = LinkedHashSet<String>()
        val raw = player.attr("data-sources")
        if (raw.isNotBlank()) {
            runCatching {
                val arr = JSONArray(unescape(raw))
                for (i in 0 until arr.length()) {
                    val obj = arr.optJSONObject(i) ?: continue
                    val src = obj.optString("src")
                    if (src.startsWith("http")) sources += src
                }
            }
        }
        player.attr("data-src").takeIf { it.startsWith("http") }?.let { sources += it }
        sources += Regex("""https?://[^"'\\\s]+\.mp4[^"'\\\s]*""")
            .findAll(doc.html()).map { it.value }.toList()

        var found = false
        sources.forEach { stream ->
            callback(
                newExtractorLink(
                    source = name,
                    name = "$name ${qualityOf(stream)}p".replace(" 0p", ""),
                    url = stream,
                    type = ExtractorLinkType.VIDEO,
                ) {
                    this.quality = qualityOf(stream)
                    this.referer = "$mainUrl/"
                    this.headers = mapOf("User-Agent" to UA, "Referer" to "$mainUrl/")
                }
            )
            found = true
        }
        return found
    }

    private fun parseCards(doc: Document): List<SearchResponse> =
        doc.select("article.card").mapNotNull { card -> card.toSearchResponse() }

    private fun Element.toSearchResponse(): SearchResponse? {
        val anchor = selectFirst("a.thumb[href]") ?: selectFirst("a.title[href]")
            ?: selectFirst("a[href]") ?: return null
        val href = anchor.attr("href").takeIf { it.startsWith("http") } ?: return null
        if (!href.startsWith("$mainUrl/")) return null
        val title = selectFirst(".title")?.text()?.trim()
            ?.ifBlank { anchor.attr("title").trim() }
            ?.takeIf { it.isNotEmpty() } ?: return null
        val poster = selectFirst("img.thumb-img")?.attr("src")
            ?: selectFirst("img[src]")?.attr("src")
        val badge = selectFirst(".badge")?.text()
        return newMovieSearchResponse(title, href, TvType.NSFW) {
            this.posterUrl = poster?.takeIf { it.startsWith("http") }
            if (!badge.isNullOrBlank()) this.addQuality(badge)
        }
    }
}

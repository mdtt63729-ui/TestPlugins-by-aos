package com.example.xhcustom

import com.lagradost.cloudstream3.HomePageList
import com.lagradost.cloudstream3.HomePageResponse
import com.lagradost.cloudstream3.LoadResponse
import com.lagradost.cloudstream3.MainAPI
import com.lagradost.cloudstream3.MainPageRequest
import com.lagradost.cloudstream3.SearchResponse
import com.lagradost.cloudstream3.SubtitleFile
import com.lagradost.cloudstream3.TvType
import com.lagradost.cloudstream3.network.CloudflareKiller
import com.lagradost.cloudstream3.newHomePageResponse
import com.lagradost.cloudstream3.newMovieLoadResponse
import com.lagradost.cloudstream3.newMovieSearchResponse
import com.lagradost.cloudstream3.utils.ExtractorLink
import com.lagradost.cloudstream3.utils.ExtractorLinkType
import com.lagradost.cloudstream3.utils.Qualities
import com.lagradost.cloudstream3.utils.newExtractorLink
import org.jsoup.Jsoup
import org.jsoup.nodes.Element
import java.net.URLEncoder

class XhCustom : MainAPI() {
    override var mainUrl = "https://xhamster.com"
    override var name = "xH Custom"
    override val hasMainPage = true
    override val hasQuickSearch = true
    override val supportedTypes = setOf(TvType.NSFW)

    // FIX 1: Cloudflare বাইপাস
    private val cf = CloudflareKiller()

    private val headers = mapOf(
        "User-Agent" to "Mozilla/5.0 (Windows NT 10.0; Win64; x64) " +
            "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
        "Accept-Language" to "en-US,en;q=0.9"
    )

    private val sections = listOf(
        "Newest"          to "/newest",
        "Trending"        to "/trending",
        "Best"            to "/best",
        "Indian Newest"   to "/categories/indian/newest",
        "Indian"          to "/categories/indian",
        "Indian Trending" to "/categories/indian/trending"
    )

    private val hlsRegex = Regex("\"hlsMasterPlaylistUrl\"\\s*:\\s*\"([^\"]+)\"")
    private val mp4Regex = Regex("\"mp4File\"\\s*:\\s*\"([^\"]+)\"")

    private fun unescape(s: String) = s.replace("\\/", "/").replace("\\u0026", "&")

    private fun Element.toItem(): SearchResponse? {
        val a = selectFirst("a.video-thumb__image-container")
            ?: selectFirst("a[href*=\"/videos/\"]") ?: return null
        val href = a.attr("href").ifBlank { return null }
        val title = (selectFirst("a.video-thumb-info__name")?.text()
            ?: a.attr("title")).ifBlank { return null }

        val img = selectFirst("img")?.let {
            it.attr("data-src").ifBlank { it.attr("src") }
        }
        val isHd = html().contains("quality-hd", true) || text().contains("HD", true)

        return newMovieSearchResponse(title.trim(), fixUrl(href), TvType.NSFW) {
            posterUrl = fixUrlNull(img)
            quality = if (isHd) Qualities.HD720.value else Qualities.FHD1080.value
        }
    }

    private fun parse(html: String) = Jsoup.parse(html)

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        val rows = sections.map { (title, path) ->
            val url = "$mainUrl$path?page=$page"
            val items = runCatching {
                parse(
                    app.get(url, headers = headers, referer = "$mainUrl/", interceptor = cf).text
                ).select("div.thumb-list__item").mapNotNull { it.toItem() }
            }.getOrDefault(emptyList())

            HomePageList(title, items, isHorizontalImages = true)
        }
        return newHomePageResponse(rows, hasNext = true)
    }

    override suspend fun search(query: String): List<SearchResponse> {
        val q = URLEncoder.encode(query, "UTF-8")
        // FIX 3: সার্চ URL ফরম্যাট
        return runCatching {
            parse(
                app.get("$mainUrl/search/$q", headers = headers, referer = "$mainUrl/", interceptor = cf).text
            ).select("div.thumb-list__item").mapNotNull { it.toItem() }
        }.getOrDefault(emptyList())
    }

    override suspend fun load(url: String): LoadResponse? {
        val doc = parse(app.get(url, headers = headers, referer = "$mainUrl/", interceptor = cf).text)

        val title = doc.selectFirst("h1")?.text()?.trim()?.ifBlank { null } ?: return null
        val poster = doc.selectFirst("img[class*=entity-image], div[class*=entity-image] img")
            ?.let { fixUrlNull(it.attr("data-src").ifBlank { it.attr("src") }) }
        val plot = doc.selectFirst("meta[name=description]")?.attr("content")
            ?: doc.selectFirst("div[class*=entity-info], div.movie-description")?.text()
        val tags = doc.select("a[href*=\"/categories/\"], a[href*=\"/tags/\"]")
            .map { it.text().trim() }.filter { it.isNotBlank() }.distinct()

        return newMovieLoadResponse(title, url, TvType.NSFW, url) {
            posterUrl = poster
            this.plot = plot
            this.tags = tags
        }
    }

    override suspend fun loadLinks(
        data: String,
        isCasting: Boolean,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit
    ): Boolean {
        val html = app.get(data, headers = headers, referer = "$mainUrl/", interceptor = cf).text
        var found = false

        hlsRegex.findAll(html).forEach { m ->
            // FIX 2: headers বাদ, শুধু referer
            callback.invoke(
                newExtractorLink(name, "$name HLS", unescape(m.groupValues[1]), ExtractorLinkType.M3U8) {
                    referer = "$mainUrl/"
                }
            )
            found = true
        }

        if (!found) mp4Regex.findAll(html).forEach { m ->
            callback.invoke(
                newExtractorLink(name, "$name MP4", unescape(m.groupValues[1]), ExtractorLinkType.VIDEO) {
                    referer = "$mainUrl/"
                }
            )
            found = true
        }
        return found
    }
}
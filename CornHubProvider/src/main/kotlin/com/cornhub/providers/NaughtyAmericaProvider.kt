package com.cornhub.providers

import com.cornhub.UA
import com.cornhub.absoluteUrl
import com.cornhub.encodeQuery
import com.cornhub.extractM3u8
import com.cornhub.extractMp4
import com.cornhub.getDoc
import com.cornhub.getText
import com.cornhub.parseDurationMinutes
import com.cornhub.qualityFromUrl
import com.cornhub.yearOf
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
import org.jsoup.nodes.Document

/**
 * NaughtyAmerica. The public site sits behind Cloudflare's managed challenge;
 * on a residential/mobile IP the challenge usually passes, so the provider
 * uses the normal tour pages and digs the HLS/MP4 out of the player config.
 * If Cloudflare answers with a challenge the provider returns no links.
 */
class NaughtyAmericaProvider : MainAPI() {

    override var name = "NaughtyAmerica"
    override var mainUrl = "https://www.naughtyamerica.com"
    override var lang = "en"
    override val hasMainPage = true
    override val supportedTypes = setOf(TvType.Movie)

    override val mainPage = mainPageOf(
        "/scenes" to "Scenes",
        "/movies" to "Movies",
        "/series" to "Series",
    )

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        val separator = if (request.data.contains("?")) "&" else "?"
        val url = "$mainUrl${request.data}${separator}page=$page"
        val doc = getDoc(url) ?: return newHomePageResponse(request.name, emptyList(), false)
        val items = parseCards(doc)
        return newHomePageResponse(request.name, items, items.isNotEmpty())
    }

    override suspend fun search(query: String): List<SearchResponse> {
        val doc = getDoc("$mainUrl/search/${encodeQuery(query)}") ?: return emptyList()
        return parseCards(doc)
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
        )
        val tags = doc.select("a[href*=/category/], a[href*=/niche/]").map { it.text().trim() }
            .filter { it.isNotEmpty() }.distinct().take(8)

        return newMovieLoadResponse(title, url, TvType.Movie, url) {
            posterUrl = poster
            this.plot = plot
            this.year = yearOf(title)
            this.duration = duration
            this.tags = tags
        }
    }

    override suspend fun loadLinks(
        data: String,
        isCasting: Boolean,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit,
    ): Boolean {
        val html = getText(data) ?: return false
        val links = LinkedHashSet<String>()
        links.addAll(extractM3u8(html))
        links.addAll(extractMp4(html))

        var found = false
        links.forEach { link ->
            val quality = qualityFromUrl(link)
            callback(
                newExtractorLink(
                    source = name,
                    name = if (quality > 0) "$name ${quality}p" else name,
                    url = link,
                    type = if (link.contains(".m3u8")) ExtractorLinkType.M3U8
                    else ExtractorLinkType.VIDEO,
                ) {
                    this.quality = quality
                    this.headers = mapOf("Referer" to "$mainUrl/", "User-Agent" to UA)
                }
            )
            found = true
        }
        return found
    }

    private fun parseCards(doc: Document): List<SearchResponse> =
        doc.select("a[href*=/scene/], a[href*=/movie/]").mapNotNull { anchor ->
            val href = anchor.attr("href").trim()
            if (href.isEmpty() || href.endsWith("/scene/") || href.endsWith("/movie/")) {
                return@mapNotNull null
            }
            val title = anchor.attr("title").ifBlank {
                anchor.selectFirst("img")?.attr("alt").orEmpty()
            }.trim()
            if (title.isEmpty()) return@mapNotNull null
            val image = anchor.selectFirst("img")
            newMovieSearchResponse(title, absoluteUrl(href, mainUrl), TvType.Movie) {
                posterUrl = image?.attr("data-src")?.takeIf { it.startsWith("http") }
                    ?: image?.attr("src")?.takeIf { it.startsWith("http") }
            }
        }.distinctBy { it.url }
}

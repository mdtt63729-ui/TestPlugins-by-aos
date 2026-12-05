package com.cornhub.providers

import com.cornhub.UA
import com.cornhub.absoluteUrl
import com.cornhub.encodeQuery
import com.cornhub.extractMp4
import com.cornhub.getDoc
import com.cornhub.getText
import com.cornhub.parseDurationMinutes
import com.cornhub.qualityFromUrl
import com.cornhub.unescapeHtml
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
 * MxPorn. WordPress tube theme with the full MP4 on the post page and
 * normal /page/N/ pagination.
 */
class MxPornProvider : MainAPI() {

    override var name = "MxPorn"
    override var mainUrl = "https://mxporn.gg"
    override var lang = "en"
    override val hasMainPage = true
    override val supportedTypes = setOf(TvType.Movie)

    override val mainPage = mainPageOf(
        "/" to "Latest",
    )

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        val url = if (page <= 1) mainUrl + "/" else "$mainUrl/page/$page/"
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
            ?.substringBefore(" » ")?.trim()?.takeIf { it.isNotEmpty() }
            ?: doc.selectFirst("h1.entry-title")?.text()?.trim()?.takeIf { it.isNotEmpty() }
            ?: return null
        val poster = doc.selectFirst("meta[property=og:image]")?.attr("content")
        val plot = doc.selectFirst("meta[property=og:description]")?.attr("content")
            ?: doc.selectFirst("meta[name=description]")?.attr("content")
        val tags = doc.select("a[rel=tag], .tags a").map { it.text().trim() }
            .filter { it.isNotEmpty() }.distinct().take(8)

        return newMovieLoadResponse(title, url, TvType.Movie, url) {
            posterUrl = poster
            this.plot = plot
            this.year = yearOf(title)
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
        val links = LinkedHashSet<String>()
        doc.select("video source[src]").forEach { links.add(it.attr("src")) }
        doc.select("video[src]").forEach { links.add(it.attr("src")) }
        links.addAll(extractMp4(doc.html()))

        var found = false
        links.filter { it.startsWith("http") }.forEach { link ->
            val quality = qualityFromUrl(link)
            callback(
                newExtractorLink(
                    source = name,
                    name = if (quality > 0) "$name ${quality}p" else name,
                    url = link.unescapeHtml(),
                    type = ExtractorLinkType.VIDEO,
                ) {
                    this.quality = quality
                    this.referer = data
                    this.headers = mapOf("Referer" to data, "User-Agent" to UA)
                }
            )
            found = true
        }
        return found
    }

    private fun parseCards(doc: Document): List<SearchResponse> =
        doc.select("a.video").mapNotNull { card ->
            val href = card.attr("href").trim()
            if (href.isEmpty()) return@mapNotNull null
            val title = card.attr("title").trim().ifEmpty {
                card.selectFirst("h2.vtitle")?.text()?.trim().orEmpty()
            }
            if (title.isEmpty()) return@mapNotNull null
            val poster = Regex("""url\(['"]?([^'")]+)['"]?\)""")
                .find(card.attr("style"))?.groupValues?.get(1)
            newMovieSearchResponse(title, absoluteUrl(href, mainUrl), TvType.Movie) {
                posterUrl = poster?.takeIf { it.startsWith("http") }
            }
        }

    @Suppress("unused")
    private fun durationOf(doc: Document): Int? =
        parseDurationMinutes(doc.selectFirst(".time")?.text())
}

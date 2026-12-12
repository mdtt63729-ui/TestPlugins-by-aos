package com.cornhub.providers

import com.cornhub.UA
import com.cornhub.absoluteUrl
import com.cornhub.encodeQuery
import com.cornhub.getDoc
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
 * BestJavPorn. The card data-mediabook attribute carries the same MP4 the
 * site's player streams, so the JAV code from the title is used to look the
 * card up on the search page and hand the file over directly.
 */
class BestJavPornProvider : MainAPI() {

    override var name = "BestJavPorn"
    override var mainUrl = "https://www.bestjavporn.com"
    override var lang = "en"
    override val hasMainPage = true
    override val supportedTypes = setOf(TvType.Movie)

    override val mainPage = mainPageOf(
        "/" to "Latest",
        "/v30/category/censored/" to "Censored",
        "/v30/category/uncensored/" to "Uncensored",
        "/v30/category/amateur/" to "Amateur",
    )

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        val url = when {
            request.data == "/" -> if (page <= 1) "$mainUrl/" else "$mainUrl/page/$page/"
            page <= 1 -> "$mainUrl${request.data}"
            else -> "${mainUrl}${request.data}page/$page/"
        }
        val doc = getDoc(url) ?: return newHomePageResponse(request.name, emptyList(), false)
        val items = parseCards(doc)
        return newHomePageResponse(request.name, items, items.isNotEmpty())
    }

    override suspend fun search(query: String): List<SearchResponse> {
        val doc = getDoc("$mainUrl/en/search/${encodeQuery(query)}") ?: return emptyList()
        return parseCards(doc)
    }

    override suspend fun load(url: String): LoadResponse? {
        val doc = getDoc(url) ?: return null
        val title = doc.selectFirst("meta[property=og:title]")?.attr("content")
            ?.substringBefore(" - BestJavPorn")?.trim()?.takeIf { it.isNotEmpty() }
            ?: doc.selectFirst("h1.entry-title")?.text()?.trim()?.takeIf { it.isNotEmpty() }
            ?: return null
        val poster = doc.selectFirst("meta[property=og:image]")?.attr("content")
        val plot = doc.selectFirst("meta[property=og:description]")?.attr("content")
            ?: doc.selectFirst("meta[name=description]")?.attr("content")
        val duration = parseDurationMinutes(
            doc.selectFirst("meta[itemprop=duration]")?.attr("content")
        )
        val tags = doc.select(".tags-list a").map { it.text().trim() }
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
        val doc = getDoc(data) ?: return false
        val title = doc.selectFirst("meta[property=og:title]")?.attr("content")
            ?: doc.selectFirst("h1.entry-title")?.text().orEmpty()
        val code = Regex("""[A-Za-z0-9]{2,12}-\d{2,8}""").find(title)?.value
            ?: Regex("""[A-Za-z0-9]{2,12}-\d{2,8}""").find(data)?.value

        val streams = LinkedHashSet<String>()

        if (code != null) {
            val search = getDoc("$mainUrl/en/search/${encodeQuery(code)}")
            val needle = code.lowercase()
            search?.select("article.loop-video")?.forEach { card ->
                val anchor = card.selectFirst("a[href]")
                val haystack = (
                    (anchor?.attr("title") ?: "") + " " +
                        (anchor?.attr("href") ?: "")
                    ).lowercase()
                if (!haystack.contains(needle)) return@forEach
                card.select("[data-mediabook]").forEach { holder ->
                    val video = holder.attr("data-mediabook")
                    if (video.startsWith("http") && video.contains(".mp4")) streams.add(video)
                }
            }
        }

        var found = false
        streams.forEach { link ->
            val quality = qualityFromUrl(link)
            callback(
                newExtractorLink(
                    source = name,
                    name = if (quality > 0) "$name ${quality}p" else name,
                    url = link,
                    type = ExtractorLinkType.VIDEO,
                ) {
                    this.quality = quality
                    this.headers = mapOf("Referer" to data, "User-Agent" to UA)
                }
            )
            found = true
        }
        return found
    }

    private fun parseCards(doc: Document): List<SearchResponse> =
        doc.select("article.loop-video").mapNotNull { card ->
            val anchor = card.selectFirst("a[href]") ?: return@mapNotNull null
            val href = anchor.attr("href")
            if (!href.contains("/video/")) return@mapNotNull null
            val title = anchor.attr("title").ifBlank {
                card.selectFirst("header.entry-header span")?.text().orEmpty()
            }.trim()
            if (title.isEmpty()) return@mapNotNull null
            val image = card.selectFirst("img")
            newMovieSearchResponse(title, absoluteUrl(href, mainUrl), TvType.Movie) {
                posterUrl = image?.attr("data-lazy-src")?.takeIf { it.startsWith("http") }
                    ?: image?.attr("src")?.takeIf { it.startsWith("http") }
            }
        }
}

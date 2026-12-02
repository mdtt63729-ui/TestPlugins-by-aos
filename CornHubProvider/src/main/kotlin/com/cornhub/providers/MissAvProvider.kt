package com.cornhub.providers

import com.cornhub.absoluteUrl
import com.cornhub.extractM3u8
import com.cornhub.getDoc
import com.cornhub.getText
import com.cornhub.parseDurationMinutes
import com.cornhub.qualityFromUrl
import com.cornhub.unpackPacker
import com.cornhub.yearOf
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
import org.jsoup.nodes.Document

/**
 * MissAV. Listing pages and search are server-rendered; the player URL is
 * hidden inside a Dean Edwards packed script on the detail page.
 */
class MissAvProvider : MainAPI() {

    override var name = "MissAV"
    override var mainUrl = "https://missav.live"
    override var lang = "en"
    override val hasMainPage = true
    override val supportedTypes = setOf(TvType.Movie)

    override val mainPage = mainPageOf(
        "/en/new" to "New",
        "/en/release" to "Release",
        "/en/english-subtitle" to "English Subtitled",
        "/en/chinese-subtitle" to "Chinese Subtitled",
    )

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        val url = "$mainUrl${request.data}?page=$page"
        val doc = getDoc(url) ?: return newHomePageResponse(request.name, emptyList(), false)
        val items = parseCards(doc)
        return newHomePageResponse(request.name, items, items.isNotEmpty())
    }

    override suspend fun search(query: String): List<SearchResponse> {
        val doc = getDoc("$mainUrl/en/search/${com.cornhub.encodeQuery(query)}")
            ?: return emptyList()
        return parseCards(doc)
    }

    override suspend fun load(url: String): LoadResponse? {
        val doc = getDoc(url) ?: return null
        val title = doc.selectFirst("meta[property=og:title]")?.attr("content")
            ?.substringBefore(" | ")?.trim()?.takeIf { it.isNotEmpty() }
            ?: doc.selectFirst("h1")?.text()?.trim()?.takeIf { it.isNotEmpty() }
            ?: return null

        val poster = doc.selectFirst("meta[property=og:image]")?.attr("content")
            ?.takeIf { it.startsWith("http") }
        val plot = doc.selectFirst("meta[property=og:description]")?.attr("content")
            ?: doc.selectFirst("meta[name=description]")?.attr("content")
        val tags = doc.select("a[href*=/en/genres/]").map { it.text().trim() }
            .filter { it.isNotEmpty() }.distinct().take(8)
        val duration = doc.selectFirst("meta[property=\"og:video:duration\"]")
            ?.attr("content")?.toIntOrNull()?.div(60)
            ?: parseDurationMinutes(
                Regex("""\d{1,2}:\d{2}:\d{2}""").find(doc.text())?.value
            )
        val actors = doc.select("a[href*=/en/actresses/]")
            .map { it.text().trim() }
            .filter { it.isNotEmpty() }.distinct().take(6)
            .map { ActorData(Actor(it, null)) }

        return newMovieLoadResponse(title, url, TvType.Movie, url) {
            posterUrl = poster
            this.plot = plot
            this.year = yearOf(doc.selectFirst("meta[property=og:title]")?.attr("content"))
            this.tags = tags
            this.duration = duration
            this.actors = actors
        }
    }

    override suspend fun loadLinks(
        data: String,
        isCasting: Boolean,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit,
    ): Boolean {
        val html = getText(data) ?: return false
        val unpacked = unpackPacker(html)

        // The packed blob is itself inside a JS string, so quotes arrive as \'
        val direct = Regex("""source\d*\s*=\s*\\?'([^']+\.m3u8[^']*)'""")
            .findAll(unpacked)
            .map { it.groupValues[1].trimEnd('\\', ' ') }
            .toList()

        val links = LinkedHashSet<String>()
        links.addAll(direct)
        links.addAll(extractM3u8(unpacked))
        links.addAll(extractM3u8(html))

        var found = false
        links.sortedByDescending { qualityFromUrl(it) }.forEach { stream ->
            val quality = qualityFromUrl(stream)
            callback(
                newExtractorLink(
                    source = name,
                    name = if (quality > 0) "$name ${quality}p" else name,
                    url = stream,
                    type = ExtractorLinkType.M3U8,
                ) {
                    this.quality = quality
                    this.headers = mapOf("Referer" to mainUrl + "/", "User-Agent" to com.cornhub.UA)
                }
            )
            found = true
        }
        return found
    }

    private fun parseCards(doc: Document): List<SearchResponse> =
        doc.select("div.thumbnail.group").mapNotNull { card ->
            val anchor = card.selectFirst("a[href]") ?: return@mapNotNull null
            val href = anchor.attr("href")
            if (!href.contains("/en/")) return@mapNotNull null
            val image = card.selectFirst("img")
            val title = image?.attr("alt")?.trim()?.takeIf { it.isNotEmpty() }
                ?: anchor.attr("alt").trim().takeIf { it.isNotEmpty() }
                ?: return@mapNotNull null
            newMovieSearchResponse(title, absoluteUrl(href, mainUrl), TvType.Movie) {
                posterUrl = image?.attr("data-src")?.takeIf { it.startsWith("http") }
                    ?: image?.attr("src")?.takeIf { it.startsWith("http") }
            }
        }
}

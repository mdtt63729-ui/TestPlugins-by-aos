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
import org.jsoup.nodes.Document
import org.jsoup.nodes.Element

/**
 * FSi52 — clean rewrite of the provider inside 18+.48868.cs3.
 *
 * Server-rendered list pages (`/best/`, `/latest/`, `/most/`, `/category/...`,
 * `/search?q=`), one `<article class="vcard">` per video, and a direct MP4 in
 * `<meta itemprop="contentUrl">` on the detail page.
 */
class Fsi52Provider : MainAPI() {

    override var mainUrl = "https://fsi52.com"
    override var name = "FSi52 Desi"
    override var lang = "hi"
    override val hasMainPage = true
    override val supportedTypes = setOf(TvType.NSFW)

    override val mainPage = mainPageOf(
        "/best/" to "⭐ Best",
        "/latest/" to "🆕 Latest",
        "/most/" to "🔥 Most Viewed",
        "/category/indian-bhabhi" to "Indian Bhabhi",
        "/category/desi-blowjob" to "Desi Blowjob",
        "/category/devar-bhabhi" to "Devar Bhabhi",
        "/category/big-boobs" to "Big Boobs",
        "/category/hindi-mms" to "Hindi MMS",
        "/category/homemade-sex" to "Homemade Sex",
        "/category/indian-aunty" to "Indian Aunty",
        "/category/village-sex" to "Village Sex",
        "/category/desi-romance" to "Desi Romance",
        "/category/college" to "College",
        "/category/mature" to "Mature",
    )

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        val path = request.data.trimEnd('/')
        val url = if (page <= 1) "$mainUrl$path" else "$mainUrl$path/page/$page"
        val doc = getDoc(url) ?: return newHomePageResponse(request.name, emptyList(), false)
        val items = parseCards(doc)
        return newHomePageResponse(
            HomePageList(request.name, items),
            hasNext = items.isNotEmpty() && doc.selectFirst("a[href*=/page/]") != null,
        )
    }

    override suspend fun search(query: String): List<SearchResponse> {
        if (query.isBlank()) return emptyList()
        val doc = getDoc("$mainUrl/search?q=${encode(query.trim())}") ?: return emptyList()
        return parseCards(doc)
    }

    override suspend fun load(url: String): LoadResponse? {
        val doc = getDoc(url) ?: return null
        val title = doc.selectFirst("h1.vp-title")?.text()?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?: doc.selectFirst("meta[property=og:title]")?.attr("content")
                ?.substringBefore(" - ")?.trim()?.takeIf { it.isNotEmpty() }
            ?: return null

        val poster = doc.selectFirst("meta[property=og:image]")?.attr("content")
            ?.takeIf { it.startsWith("http") }
        val plot = doc.selectFirst("meta[name=description]")?.attr("content")
            ?.trim()?.takeIf { it.isNotEmpty() }
        val tags = doc.select("a.tpill").map { it.text().trim() }
            .filter { it.isNotEmpty() }.distinct().take(10)
        val duration = doc.select("span.vstat-val").map { it.text().trim() }
            .firstNotNullOfOrNull { durationOf(it) }

        return newMovieLoadResponse(title, url, TvType.NSFW, url) {
            this.posterUrl = poster
            this.plot = plot
            this.tags = tags
            this.duration = duration
        }
    }

    override suspend fun loadLinks(
        data: String,
        isCasting: Boolean,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit,
    ): Boolean {
        val doc = getDoc(data) ?: return false

        val streams = LinkedHashSet<String>()
        doc.selectFirst("meta[itemprop=contentUrl]")?.attr("content")
            ?.takeIf { it.startsWith("http") }?.let { streams += it }
        doc.select("video source[src], video[src]").forEach { el ->
            val src = el.attr("src").ifBlank { el.attr("data-src") }
            if (src.startsWith("http")) streams += src
        }
        Regex("""https?://[^"'\\\s]+\.mp4[^"'\\\s]*""").findAll(doc.html())
            .map { it.value }
            .forEach { streams += it }

        var found = false
        streams.forEach { stream ->
            callback(
                newExtractorLink(
                    source = name,
                    name = name,
                    url = stream,
                    type = ExtractorLinkType.VIDEO,
                ) {
                    this.referer = "$mainUrl/"
                    this.headers = mapOf("User-Agent" to UA, "Referer" to "$mainUrl/")
                }
            )
            found = true
        }
        return found
    }

    private fun parseCards(doc: Document): List<SearchResponse> =
        doc.select("article.vcard").mapNotNull { card -> card.toSearchResponse() }

    private fun Element.toSearchResponse(): SearchResponse? {
        val anchor = selectFirst("a[href]") ?: return null
        val href = anchor.attr("href").takeIf { it.startsWith("http") } ?: return null
        val title = anchor.attr("title").trim().ifBlank { selectFirst(".ct")?.text()?.trim().orEmpty() }
        if (title.isBlank()) return null
        val poster = selectFirst("img[data-src]")?.attr("data-src")
            ?: selectFirst("img[src]")?.attr("src")
        val badge = selectFirst(".hd-badge")?.text()
        return newMovieSearchResponse(title, href, TvType.NSFW) {
            this.posterUrl = poster?.takeIf { it.startsWith("http") }
            if (!badge.isNullOrBlank()) this.addQuality(badge)
        }
    }
}

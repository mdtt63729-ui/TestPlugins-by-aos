package com.cornhub.providers

import com.cornhub.UA
import com.cornhub.absoluteUrl
import com.cornhub.decodeBase64
import com.cornhub.encodeQuery
import com.cornhub.extractM3u8
import com.cornhub.getDoc
import com.cornhub.getText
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
 * JavGuru. The detail page hides each mirror behind a base64 iframe_url.
 * The mirror page loads an obfuscated gateway which, once the token in its
 * data attributes is reversed, serves a JWPlayer config with the real HLS
 * master. Three hops, all plain HTTP.
 */
class JavGuruProvider : MainAPI() {

    override var name = "JavGuru"
    override var mainUrl = "https://jav.guru"
    override var lang = "en"
    override val hasMainPage = true
    override val supportedTypes = setOf(TvType.Movie)

    override val mainPage = mainPageOf(
        "/" to "Latest",
        "/most-watched-rank/" to "Most Watched",
    )

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        val url = when {
            page <= 1 -> if (request.data == "/") "$mainUrl/" else "$mainUrl${request.data}"
            request.data != "/" -> return newHomePageResponse(request.name, emptyList(), false)
            else -> "$mainUrl/page/$page/"
        }
        val doc = getDoc(url) ?: return newHomePageResponse(request.name, emptyList(), false)
        val items = parseCards(doc)
        return newHomePageResponse(request.name, items, items.isNotEmpty())
    }

    override suspend fun search(query: String): List<SearchResponse> {
        val doc = getDoc("$mainUrl/?s=${encodeQuery(query)}") ?: return emptyList()
        return parseCards(doc)
    }

    override suspend fun load(url: String): LoadResponse? {
        val doc = getDoc(url) ?: return null
        val title = doc.selectFirst("meta[property=og:title]")?.attr("content")
            ?.substringBefore(" - Jav Guru")?.trim()?.takeIf { it.isNotEmpty() }
            ?: doc.selectFirst("h1.entry-title")?.text()?.trim()?.takeIf { it.isNotEmpty() }
            ?: return null
        val poster = doc.selectFirst("meta[property=og:image]")?.attr("content")
        val plot = doc.selectFirst("meta[property=og:description]")?.attr("content")
            ?: doc.selectFirst("meta[name=description]")?.attr("content")
        val tags = doc.select("p.tags a").map { it.text().trim() }
            .filter { it.isNotEmpty() }.distinct().take(8)
        val actors = doc.select("a[href*=/actress/]").map { it.text().trim() }
            .filter { it.isNotEmpty() }.distinct().take(6)

        return newMovieLoadResponse(title, url, TvType.Movie, url) {
            posterUrl = poster
            this.plot = plot
            this.year = yearOf(title)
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
        val gateways = Regex(""""iframe_url":"([A-Za-z0-9+/=]+)"""")
            .findAll(html).map { it.groupValues[1] }.distinct()
            .mapNotNull { decodeBase64(it) }
            .toList()

        val streams = LinkedHashSet<String>()
        for (gateway in gateways) {
            val playerHtml = resolvePlayer(gateway, data) ?: continue
            streams.addAll(extractM3u8(playerHtml))
            if (streams.isNotEmpty()) break
        }

        var found = false
        streams.sortedByDescending { qualityFromUrl(it) }.forEach { stream ->
            val quality = qualityFromUrl(stream)
            callback(
                newExtractorLink(
                    source = name,
                    name = if (quality > 0) "$name ${quality}p" else name,
                    url = stream,
                    type = ExtractorLinkType.M3U8,
                ) {
                    this.quality = quality
                    this.headers = mapOf("Referer" to "https://jav.guru/", "User-Agent" to UA)
                }
            )
            found = true
        }
        return found
    }

    /**
     * gateway -> gateway player -> real player config -> m3u8.
     * Returns the raw text of the real player page so the caller can scan it.
     */
    private suspend fun resolvePlayer(gateway: String, referer: String): String? {
        val first = getText(gateway, referer) ?: return null
        val base = Regex("""base:\s*'([^']+)'""").find(first)?.groupValues?.get(1)
            ?: return null
        val rtype = Regex("""rtype:\s*'([^']+)'""").find(first)?.groupValues?.get(1)
            ?: return null
        val box = Regex("""<div[^>]*class="stream-box"[^>]*>""").find(first)?.value
            ?: return null
        val token = Regex("""data-[a-z0-9]+="([0-9a-fA-F]+)"""")
            .findAll(box).map { it.groupValues[1] }.joinToString("")
        if (token.isEmpty()) return null

        val realUrl = "$base?${rtype}r=${token.reversed()}"
        val real = getText(realUrl, gateway) ?: return null
        val unpacked = unpackPacker(real)
        val config = if (unpacked.isNotBlank()) unpacked else real
        val hls2 = Regex(""""hls2":"([^"]+)"""").find(config)?.groupValues?.get(1)
        val hls3 = Regex(""""hls3":"([^"]+)"""").find(config)?.groupValues?.get(1)
        val stream = hls2 ?: hls3?.replace("master.txt", "master.m3u8")
        if (stream.isNullOrBlank()) return null
        return "file=$stream"
    }

    private fun parseCards(doc: Document): List<SearchResponse> =
        doc.select("div.inside-article").mapNotNull { card ->
            val anchor = card.selectFirst("h2 a[href]") ?: card.selectFirst("a[href]")
                ?: return@mapNotNull null
            val href = anchor.attr("href")
            if (!href.contains("jav.guru")) return@mapNotNull null
            val title = anchor.attr("title").ifBlank { anchor.text() }.trim()
            if (title.isEmpty()) return@mapNotNull null
            val image = card.selectFirst("img")
            newMovieSearchResponse(title, absoluteUrl(href, mainUrl), TvType.Movie) {
                posterUrl = image?.attr("src")?.takeIf { it.startsWith("http") }
                    ?: image?.attr("data-src")?.takeIf { it.startsWith("http") }
            }
        }
}

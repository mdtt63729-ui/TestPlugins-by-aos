package com.filmyzilla

import com.allinone.PosterQuality
import android.util.Base64
import com.lagradost.cloudstream3.Actor
import com.lagradost.cloudstream3.ActorData
import com.lagradost.cloudstream3.Episode
import com.lagradost.cloudstream3.HomePageResponse
import com.lagradost.cloudstream3.LoadResponse
import com.lagradost.cloudstream3.MainAPI
import com.lagradost.cloudstream3.MainPageRequest
import com.lagradost.cloudstream3.SearchResponse
import com.lagradost.cloudstream3.SubtitleFile
import com.lagradost.cloudstream3.TvType
import com.lagradost.cloudstream3.app
import com.lagradost.cloudstream3.mainPageOf
import com.lagradost.cloudstream3.newEpisode
import com.lagradost.cloudstream3.newHomePageResponse
import com.lagradost.cloudstream3.newMovieLoadResponse
import com.lagradost.cloudstream3.newMovieSearchResponse
import com.lagradost.cloudstream3.newTvSeriesLoadResponse
import com.lagradost.cloudstream3.utils.ExtractorLink
import com.lagradost.cloudstream3.utils.ExtractorLinkType
import com.lagradost.cloudstream3.utils.newExtractorLink
import org.json.JSONArray
import org.json.JSONObject
import org.jsoup.Jsoup
import org.jsoup.nodes.Document
import org.jsoup.nodes.Element
import java.net.URLDecoder
import java.net.URLEncoder

/**
 * FilmyZilla provider for CloudStream 3.
 *
 * Site: https://filmyzilla.digital
 *
 * Flow:
 *   listing / search -> /movie or /webseries page -> /download-prepare links
 *   -> hubcdn.club/file/<id>  -> signed r2.dev direct file
 *   -> hubcloud.mov/drive/<id> -> signed r2.cloudflarestorage.com direct file
 *
 * Only direct video URLs are handed to the player, never an ad-laden landing
 * page. Posters come from TMDB through the site and are upgraded to 780px.
 */
class FilmyZillaProvider : MainAPI() {

    companion object {
        private const val MAIN = "https://filmyzilla.digital"
        private const val UA =
            "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36"

        private val GENRES = listOf(
            "Bollywood",
            "Hollywood",
            "South",
            "Action",
            "Comedy",
            "Thriller",
            "Romance",
            "Horror",
            "Drama",
            "Animation",
            "Crime",
        )
    }

    override var name = "FilmyZilla"
    override var mainUrl = MAIN
    override var lang = "hi"
    override val hasMainPage = true
    override val hasDownloadSupport = true
    override val supportedTypes = setOf(TvType.Movie, TvType.TvSeries)

    // Row order: Hindi rows first, then Cartoons, then other Indian genres.
    override val mainPage = mainPageOf(
        "latest" to "Hindi • Latest",
        "bollywood" to "Hindi • Bollywood",
        "south" to "Hindi • South",
        "webseries" to "Hindi • Web Series",
        "animation" to "Cartoons",
        "popular" to "Others • Most Popular",
        "genre:Drama" to "Others • Drama",
        "genre:Action" to "Others • Action",
        "genre:Comedy" to "Others • Comedy",
        "genre:Thriller" to "Others • Thriller",
        "genre:Romance" to "Others • Romance",
        "genre:Horror" to "Others • Horror",
        "genre:Crime" to "Others • Crime",
    )

    // ------------------------------------------------------------- pages

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        val simpleGenre = when (request.data) {
            "bollywood" -> "Bollywood"
            "south" -> "South"
            "hollywood" -> "Hollywood"
            "animation" -> "Animation"
            else -> null
        }
        val url = when {
            request.data == "latest" ->
                "$MAIN/?page=$page&genre=&sort=latest&type=all"

            request.data == "popular" ->
                "$MAIN/?page=$page&genre=&sort=popular&type=all"

            request.data == "webseries" ->
                "$MAIN/webseries?page=$page&sort=latest&genre=&year="

            simpleGenre != null ->
                "$MAIN/?page=$page&genre=" +
                    URLEncoder.encode(simpleGenre, "UTF-8") +
                    "&sort=latest&type=all"

            request.data.startsWith("genre:") ->
                "$MAIN/?page=$page&genre=" +
                    URLEncoder.encode(request.data.removePrefix("genre:"), "UTF-8") +
                    "&sort=latest&type=all"

            else -> null
        } ?: return newHomePageResponse(request.name, emptyList(), false)

        val doc = runCatching { getDoc(url) }.getOrNull()
            ?: return newHomePageResponse(request.name, emptyList(), false)
        val items = parseGrid(doc)
        return newHomePageResponse(request.name, items, items.isNotEmpty())
    }

    override suspend fun search(query: String): List<SearchResponse> {
        val url = "$MAIN/search?q=" + URLEncoder.encode(query, "UTF-8")
        val doc = runCatching { getDoc(url) }.getOrNull() ?: return emptyList()
        return parseGrid(doc)
    }

    // -------------------------------------------------------------- load

    override suspend fun load(url: String): LoadResponse? {
        val doc = runCatching { getDoc(url) }.getOrNull() ?: return null

        val rawTitle = doc.selectFirst("h1.movie-title")?.text()
            ?: doc.selectFirst("meta[property=og:title]")?.attr("content")
            ?: return null
        val title = cleanTitle(rawTitle)

        val ld = findJsonLd(doc)
        val rawPlot = ld?.optString("description")?.takeIf { it.isNotBlank() }
        val plot = rawPlot?.let { tidyPlot(it) }

        val poster = hiRes(
            doc.selectFirst("div.poster-float img")?.attr("src")
                ?: doc.selectFirst("meta[property=og:image]")?.attr("content")
        )

        val year = doc.selectFirst(".badge.year")?.text()?.trim()?.toIntOrNull()
            ?: ld?.optString("datePublished")?.take(4)?.toIntOrNull()

        val tags = doc.select("a.genre-pill, span.genre-pill")
            .map { it.text().trim() }
            .filter { it.isNotEmpty() }
            .distinct()
            .take(8)

        val actors = Regex("""Cast:\s*([^\n]+)""")
            .find(rawPlot.orEmpty())
            ?.groupValues?.get(1)
            ?.split(",")
            ?.map { it.trim() }
            ?.filter { it.isNotEmpty() }
            ?.map { ActorData(Actor(it, null)) }
            ?: emptyList()

        val downloads = parseDownloads(doc)

        if (!url.contains("/webseries/")) {
            return newMovieLoadResponse(title, url, TvType.Movie, linksJson(downloads)) {
                posterUrl = poster
                this.plot = plot
                this.year = year
                this.tags = tags
                this.actors = actors
            }
        }

        val season = Regex("""(?i)season\s*(\d+)""")
            .find(title)?.groupValues?.get(1)?.toIntOrNull() ?: 1

        val groups = linkedMapOf<String, MutableList<DownloadLink>>()
        for (link in downloads) {
            val key = if (link.title.startsWith("Episode", true)) link.title.trim() else "Download"
            groups.getOrPut(key) { mutableListOf() }.add(link)
        }
        if (groups.isEmpty()) groups["Download"] = mutableListOf()

        val episodes: List<Episode> = groups.entries.mapIndexed { index, entry ->
            newEpisode(linksJson(entry.value)) {
                name = entry.key
                this.season = season
                episode = Regex("""(\d+)""").find(entry.key)
                    ?.groupValues?.get(1)?.toIntOrNull() ?: (index + 1)
            }
        }

        return newTvSeriesLoadResponse(title, url, TvType.TvSeries, episodes) {
            posterUrl = poster
            this.plot = plot
            this.year = year
            this.tags = tags
            this.actors = actors
        }
    }

    // ---------------------------------------------------------- loadLinks

    override suspend fun loadLinks(
        data: String,
        isCasting: Boolean,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit,
    ): Boolean {
        val arr = runCatching { JSONObject(data).optJSONArray("links") }.getOrNull()
            ?: return false

        var found = false
        for (i in 0 until arr.length()) {
            val obj = arr.optJSONObject(i) ?: continue
            val host = obj.optString("u")
            if (host.isBlank()) continue
            val label = obj.optString("q").trim().ifBlank { "Download" }

            val direct = runCatching { resolve(host) }.getOrNull() ?: continue

            callback(
                newExtractorLink(
                    source = "FilmyZilla",
                    name = "FilmyZilla • $label",
                    url = direct,
                    type = ExtractorLinkType.VIDEO,
                ) {
                    this.quality = qualityOf(label)
                    this.headers = mapOf(
                        "User-Agent" to UA,
                        "Referer" to host,
                    )
                }
            )
            found = true
        }
        return found
    }

    // --------------------------------------------------------- resolvers

    private suspend fun resolve(hostUrl: String): String? {
        val lower = hostUrl.lowercase()
        return when {
            lower.contains("hubcdn.") -> resolveHubCdn(hostUrl)
            lower.contains("hubcloud.") -> resolveHubCloud(hostUrl)
            isDirectMedia(hostUrl) -> hostUrl
            else -> null
        }
    }

    /** hubcdn.club/file/<id> -> https://hubcdn.club/dl/?link=<signed r2.dev url> */
    private suspend fun resolveHubCdn(url: String): String? {
        val body = getText(url)
        if (body.isBlank()) return null

        val reurl = Regex("""var\s+reurl\s*=\s*"([^"]+)"""").find(body)?.groupValues?.get(1)
        if (reurl != null) {
            val b64 = Regex("""[?&]r=([A-Za-z0-9+/=%]+)""").find(reurl)?.groupValues?.get(1)
            if (b64 != null) {
                val decoded = runCatching {
                    String(Base64.decode(percentDecodeBase64(b64), Base64.DEFAULT))
                }.getOrNull()
                if (!decoded.isNullOrBlank()) {
                    val link = Regex("""[?&]link=([^&]+)""").find(decoded)?.groupValues?.get(1)
                    if (link != null) {
                        val direct = if (link.contains("%")) {
                            runCatching { URLDecoder.decode(link, "UTF-8") }.getOrDefault(link)
                        } else {
                            link
                        }
                        if (isDirectMedia(direct)) return direct
                    }
                    if (isDirectMedia(decoded)) return decoded
                }
            }
        }

        return Regex("""https?://[^"'\s<>]+\.r2\.dev[^"'\s<>]*""").find(body)?.value
    }

    /** hubcloud.mov/drive/<id> -> hbplay watch link -> signed r2 direct file */
    private suspend fun resolveHubCloud(url: String): String? {
        val page = getText(url)
        if (page.isBlank()) return null

        val inner = Regex("""var\s+url\s*=\s*'([^']+)'""").find(page)?.groupValues?.get(1)
        val body = if (!inner.isNullOrBlank() && inner.startsWith("http")) {
            runCatching { getText(inner, referer = url) }.getOrDefault(page)
        } else {
            page
        }

        val b64 = Regex("""hbplay\.pages\.dev/\?u=([^"'\s<>]+)""")
            .find(body)?.groupValues?.get(1)
        if (b64 != null) {
            val decoded = runCatching {
                String(Base64.decode(percentDecodeBase64(b64), Base64.DEFAULT))
            }.getOrNull()
            if (!decoded.isNullOrBlank() && decoded.startsWith("http")) return decoded
        }

        Regex("""https?://[^"'\s<>]+\.r2\.cloudflarestorage\.com[^"'\s<>]*""")
            .find(body)?.value?.let { return it }

        val pixel = Regex("""pixeldrain\.(?:dev|com)/u/([A-Za-z0-9]+)""")
            .find(body)?.groupValues?.get(1)
        if (pixel != null) return "https://pixeldrain.dev/api/file/$pixel"

        return null
    }

    /**
     * Base64 values are often pasted into a query string, so only the
     * characters that URL-encoding actually changes are restored. A raw "+"
     * must stay "+" instead of turning into a space, which is what
     * URLDecoder would do.
     */
    private fun percentDecodeBase64(value: String): String = value
        .replace("%2B", "+").replace("%2b", "+")
        .replace("%3D", "=").replace("%3d", "=")
        .replace("%2F", "/").replace("%2f", "/")
        .replace("%3A", ":").replace("%3a", ":")

    private fun isDirectMedia(url: String): Boolean {
        val lower = url.lowercase()
        return lower.contains(".r2.dev/") ||
            lower.contains(".r2.cloudflarestorage.com/") ||
            lower.contains("pixeldrain.") ||
            lower.contains(".workers.dev/") ||
            lower.endsWith(".mkv") ||
            lower.endsWith(".mp4") ||
            lower.contains(".mkv?") ||
            lower.contains(".mp4?")
    }

    // ----------------------------------------------------------- parsing

    private data class DownloadLink(
        val title: String,
        val quality: String,
        val host: String,
    )

    private fun parseGrid(doc: Document): List<SearchResponse> {
        val out = mutableListOf<SearchResponse>()

        for (card in doc.select("div.movie-card")) {
            val anchor = ancestorAnchor(card) ?: continue
            val href = anchor.attr("href")
            if (!href.contains("/movie/") && !href.contains("/webseries/")) continue

            val title = card.selectFirst(".movie-title")?.text()?.trim() ?: continue
            val year = card.selectFirst("[itemprop=datePublished]")?.attr("content")
                ?.take(4)?.toIntOrNull()

            out.add(
                newMovieSearchResponse(
                    cleanTitle(title),
                    absolute(href),
                    if (href.contains("/webseries/")) TvType.TvSeries else TvType.Movie,
                ) {
                    posterUrl = hiRes(card.selectFirst("img")?.attr("src"))
                    this.year = year
                }
            )
        }

        for (card in doc.select("div.webseries-card")) {
            val anchor = ancestorAnchor(card) ?: continue
            val href = anchor.attr("href")
            if (!href.contains("/webseries/")) continue

            val title = card.selectFirst(".card-title")?.text()?.trim() ?: continue
            out.add(
                newMovieSearchResponse(cleanTitle(title), absolute(href), TvType.TvSeries) {
                    posterUrl = hiRes(card.selectFirst("img")?.attr("src"))
                }
            )
        }

        return out.distinctBy { it.url }
    }

    private fun parseDownloads(doc: Document): List<DownloadLink> {
        val out = mutableListOf<DownloadLink>()

        for (anchor in doc.select("a[href*=download-prepare]")) {
            val params = parseQuery(anchor.attr("href"))
            var host = params["url"] ?: continue

            if (host.contains("%3A", true) || host.contains("%2F", true)) {
                host = runCatching { URLDecoder.decode(host, "UTF-8") }.getOrDefault(host)
            }
            if (!host.startsWith("http")) continue

            val quality = params["quality"]?.trim()?.takeIf { it.isNotEmpty() }
                ?: anchor.selectFirst(".quality-label")?.text()?.trim().orEmpty()

            out.add(
                DownloadLink(
                    title = params["title"]?.trim().orEmpty(),
                    quality = cleanQuality(quality),
                    host = host,
                )
            )
        }

        return out.distinctBy { it.host }
    }

    private fun linksJson(links: List<DownloadLink>): String {
        val arr = JSONArray()
        for (link in links) {
            arr.put(
                JSONObject()
                    .put("t", link.title)
                    .put("q", link.quality)
                    .put("u", link.host)
            )
        }
        return JSONObject().put("links", arr).toString()
    }

    private fun parseQuery(href: String): Map<String, String> {
        val query = href.substringAfter('?', "")
        if (query.isEmpty()) return emptyMap()
        return query.split('&').mapNotNull { part ->
            val index = part.indexOf('=')
            if (index <= 0) return@mapNotNull null
            val key = runCatching {
                URLDecoder.decode(part.substring(0, index), "UTF-8")
            }.getOrDefault(part.substring(0, index))
            val value = runCatching {
                URLDecoder.decode(part.substring(index + 1), "UTF-8")
            }.getOrDefault(part.substring(index + 1))
            key to value
        }.toMap()
    }

    private fun findJsonLd(doc: Document): JSONObject? {
        for (el in doc.select("script[type=application/ld+json]")) {
            val raw = el.data().ifBlank { el.html() }
            if (raw.isBlank()) continue

            val root = runCatching { JSONObject(raw) }.getOrNull()
            if (root != null) {
                val graph = root.optJSONArray("@graph")
                if (graph != null) {
                    for (i in 0 until graph.length()) {
                        val obj = graph.optJSONObject(i) ?: continue
                        val type = obj.optString("@type")
                        if (type.contains("Movie", true) || type.contains("TVSeries", true)) {
                            return obj
                        }
                    }
                }
                val type = root.optString("@type")
                if (type.contains("Movie", true) || type.contains("TVSeries", true)) {
                    return root
                }
            }

            val array = runCatching { JSONArray(raw) }.getOrNull()
            if (array != null) {
                for (i in 0 until array.length()) {
                    val obj = array.optJSONObject(i) ?: continue
                    val type = obj.optString("@type")
                    if (type.contains("Movie", true) || type.contains("TVSeries", true)) {
                        return obj
                    }
                }
            }
        }
        return null
    }

    // ------------------------------------------------------------ helpers

    private suspend fun getDoc(url: String): Document =
        Jsoup.parse(getText(url))

    private suspend fun getText(url: String, referer: String? = null): String {
        val headers = mutableMapOf(
            "User-Agent" to UA,
            "Accept" to "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        )
        if (referer != null) headers["Referer"] = referer

        return runCatching {
            app.get(url, headers = headers).body?.string().orEmpty()
        }.getOrDefault("")
    }

    private fun ancestorAnchor(el: Element): Element? {
        var current: Element? = el.parent()
        var depth = 0
        while (current != null && depth < 5) {
            if (current.tagName() == "a") return current
            current = current.parent()
            depth++
        }
        return null
    }

    private fun absolute(url: String): String = when {
        url.startsWith("http") -> url
        url.startsWith("//") -> "https:$url"
        else -> MAIN + url
    }

    /** The site hands out w185/w342/w400/w500 posters; TMDB also serves w780. */
    private fun hiRes(url: String?): String? {
        if (url.isNullOrBlank()) return null
        return PosterQuality.upgrade(absolute(url))
    }

    private fun cleanTitle(title: String): String =
        title.replace(Regex("""^(Download\s+)+""", RegexOption.IGNORE_CASE), "").trim()

    private fun cleanQuality(label: String): String {
        val cleaned = label.replace("⭐", "").replace(Regex("""\s+"""), " ").trim()
        return cleaned.ifBlank { "Download" }
    }

    private fun tidyPlot(text: String): String {
        val synopsis = Regex("""Synopsis:\s*([\s\S]+?)(?:\n\s*\n|⚡|$)""")
            .find(text)?.groupValues?.get(1)?.trim()
        if (!synopsis.isNullOrBlank()) return synopsis
        return text.trim()
    }

    private fun qualityOf(label: String): Int {
        Regex("""(\d{3,4})p""").find(label)?.let {
            return it.groupValues[1].toInt()
        }
        if (label.contains("4K", true) || label.contains("2160", true)) return 2160
        return 0
    }
}

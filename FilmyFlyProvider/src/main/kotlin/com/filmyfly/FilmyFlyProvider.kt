package com.filmyfly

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
import org.json.JSONObject
import org.jsoup.Jsoup
import org.jsoup.nodes.Document
import org.jsoup.nodes.Element
import org.jsoup.nodes.TextNode
import java.net.URLEncoder

/**
 * FilmyFly provider for CloudStream 3.
 *
 * Site: https://filmyfly.haus
 * Search/latest JSON: https://webfind.filmyflydla.space
 *
 * Flow:
 *   detail page -> linkmake.in shortener -> filesdl.in quality pages -> direct R2 .mkv/.mp4
 *
 * Only the /cloud/ variants of filesdl are used: they expose a signed direct
 * link in plain HTML. The /drive/ variants sit behind a JavaScript V-DDoS
 * challenge and are skipped. No page with ads is ever loaded in a player.
 */
class FilmyFlyProvider : MainAPI() {

    companion object {
        private const val MAIN = "https://filmyfly.haus"
        private const val API = "https://webfind.filmyflydla.space"
        private const val UA =
            "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36"

        // site category path -> readable row
        private val CATEGORIES = mapOf(
            "bollywood" to "/movie-category/1/Bollywood-Hindi-Movies.html",
            "south" to "/movie-category/21/South-Hindi-Dubbed-Movie.html",
            "hollywood" to "/movie-category/4/Hollywood-Hindi-Movies.html",
            "webseries" to "/movie-category/42/Web-Series.html",
            "punjabi" to "/movie-category/15/Punjabi-Movies.html",
            "animation" to "/movie-category/73/Animation-Movies.html",
            "anime" to "/movie-category/80/Japanese-Anime.html",
            "marvel" to "/movie-category/78/Marvel-Hollywood-Movies.html",
            "hqdub" to "/movie-category/58/HQ-Dubbed-Movies-UnCut.html",
            "imdb" to "/movie-category/79/imdb-Top-Movies.html",
        )
    }

    override var name = "FilmyFly"
    override var mainUrl = MAIN
    override var lang = "hi"
    override val hasMainPage = true
    override val hasDownloadSupport = true
    override val supportedTypes = setOf(TvType.Movie, TvType.TvSeries)

    override val mainPage = mainPageOf(
        "latest" to "Latest",
        "webseries" to "Web Series",
        "bollywood" to "Bollywood",
        "south" to "South Hindi Dubbed",
        "hollywood" to "Hollywood Hindi",
        "punjabi" to "Punjabi",
        "animation" to "Animation",
        "anime" to "Anime",
        "marvel" to "Marvel",
        "hqdub" to "HQ Dubbed",
        "imdb" to "IMDb Top",
    )

    // ------------------------------------------------------------- pages

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        if (request.data == "latest") {
            val data = jsonGet("$API/latest?page=$page&per_page=20")
            val items = data?.optJSONArray("results")?.let { arr ->
                (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.toSearchItem() }
            } ?: emptyList()
            return newHomePageResponse(request.name, items, items.isNotEmpty())
        }

        val path = CATEGORIES[request.data]
            ?: return newHomePageResponse(request.name, emptyList(), false)
        val doc = runCatching { getDocument("$MAIN$path?page=$page") }.getOrNull()
        val items = doc?.let { parseCards(it) } ?: emptyList()
        return newHomePageResponse(request.name, items, items.isNotEmpty())
    }

    override suspend fun search(query: String): List<SearchResponse> {
        val q = URLEncoder.encode(query, "UTF-8")
        val data = jsonGet("$API/search?q=$q&page=1&per_page=20") ?: return emptyList()
        val arr = data.optJSONArray("results") ?: return emptyList()
        return (0 until arr.length()).mapNotNull { arr.optJSONObject(it)?.toSearchItem() }
    }

    // -------------------------------------------------------------- load

    override suspend fun load(url: String): LoadResponse? {
        val doc = runCatching { getDocument(url) }.getOrNull() ?: return null

        val title = doc.selectFirst("meta[property=og:title]")?.attr("content")
            ?.substringBefore("»")?.trim()?.takeIf { it.isNotEmpty() }
            ?: doc.selectFirst("h2")?.text()?.trim()?.takeIf { it.isNotEmpty() }
            ?: return null

        val pageText = doc.text()
        val poster = doc.selectFirst("meta[property=og:image]")?.attr("content")
            ?.takeIf { it.startsWith("http") }
        val plot = doc.selectFirst("meta[name=description]")?.attr("content")
            ?.takeIf { it.isNotBlank() }
        val year = yearOf(title)
        val tags = Regex("""Genre:\s*(.+?)\s*Duration:""").find(pageText)
            ?.groupValues?.get(1)
            ?.split(",")?.map { it.trim() }?.filter { it.isNotEmpty() }
            ?: emptyList()
        val duration = Regex("""Duration:\s*([0-9]+h\s*[0-9]*m?|[0-9]+\s*min)""")
            .find(pageText)?.groupValues?.get(1)?.let { parseDuration(it) }
        val actors = Regex("""Starcast:\s*(.+?)\s*(?:Size:|Description:)""").find(pageText)
            ?.groupValues?.get(1)
            ?.split(",")?.map { it.trim() }?.filter { it.isNotEmpty() }
            ?.map { ActorData(Actor(it, null)) }
            ?: emptyList()

        val linkmake = doc.selectFirst("div.dlbtn a[href]")?.attr("href")
            ?.takeIf { it.contains("linkmake") }
            ?: doc.selectFirst("a[href*=linkmake]")?.attr("href")

        if (!isSeriesTitle(title)) {
            val data = "movie|${linkmake.orEmpty()}"
            return newMovieLoadResponse(title, url, TvType.Movie, data) {
                posterUrl = poster
                this.plot = plot
                this.year = year
                this.tags = tags
                this.duration = duration
                this.actors = actors
            }
        }

        val parts = linkmake?.let { runCatching { getDocument(it) }.getOrNull() }
            ?.let { parseParts(it) } ?: emptyList()

        val episodes: List<Episode> = if (parts.isEmpty()) {
            listOf(newEpisode("series|${linkmake.orEmpty()}|0") {
                season = 1
                episode = 1
                name = "Download"
            })
        } else {
            parts.mapIndexed { index, part ->
                newEpisode("series|$linkmake|$index") {
                    season = 1
                    episode = index + 1
                    name = part.label
                }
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
        val split = data.split("|")
        val linkmake = split.getOrNull(1).orEmpty()
        val index = split.getOrNull(2)?.toIntOrNull() ?: 0
        if (linkmake.isBlank()) return false

        val doc = runCatching { getDocument(linkmake) }.getOrNull() ?: return false
        val groups = parseParts(doc)
        val links = when {
            groups.isEmpty() -> doc.select("a[href*=filesdl]").map { it.attr("href") }
            index in groups.indices -> groups[index].links
            else -> groups.flatMap { it.links }
        }

        var found = false
        for (link in links.distinct()) {
            if (!link.contains("/cloud/")) continue
            val page = runCatching { getDocument(link, referer = linkmake) }.getOrNull() ?: continue

            val direct = page.selectFirst("a.download-link[href]")?.attr("href")
                ?: page.select("a[href]").map { it.attr("href") }
                    .firstOrNull {
                        it.contains("r2.dev") || it.contains(".mkv") || it.contains(".mp4")
                    }
                ?: continue

            val quality = Regex("""(\d{3,4})p""").find("$link ${page.text()}")
                ?.groupValues?.get(1)?.toIntOrNull() ?: 0
            val size = Regex("""([0-9]+(?:\.[0-9]+)?\s?(?:Mb|Gb))""")
                .find(page.text())?.groupValues?.get(1)

            val label = buildString {
                append("FilmyFly")
                if (quality > 0) append(" ${quality}p")
                if (size != null) append(" ($size)")
            }

            callback(
                newExtractorLink(
                    source = "FilmyFly",
                    name = label,
                    url = direct,
                    type = if (direct.contains(".m3u8")) ExtractorLinkType.M3U8
                    else ExtractorLinkType.VIDEO,
                ) {
                    this.quality = quality
                    this.headers = mapOf(
                        "Referer" to link,
                        "User-Agent" to UA,
                    )
                }
            )
            found = true
        }
        return found
    }

    // ----------------------------------------------------------- helpers

    private suspend fun getDocument(url: String, referer: String? = null): Document {
        val headers = mutableMapOf(
            "User-Agent" to UA,
            "Accept" to "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        )
        if (referer != null) headers["Referer"] = referer
        val response = app.get(url, headers = headers)
        return Jsoup.parse(response.body?.string().orEmpty())
    }

    private suspend fun jsonGet(url: String): JSONObject? = runCatching {
        val response = app.get(
            url,
            headers = mapOf(
                "User-Agent" to UA,
                "Accept" to "application/json",
            ),
        )
        JSONObject(response.body?.string() ?: "{}")
    }.getOrNull()

    private fun JSONObject.toSearchItem(): SearchResponse? {
        val id = optString("filmyfly").trim()
        if (id.isEmpty()) return null
        val title = optString("title").trim()
        if (title.isEmpty()) return null
        val folder = optString("foldern")
        val type = if (folder.contains("Web Series", true) || isSeriesTitle(title))
            TvType.TvSeries else TvType.Movie
        return newMovieSearchResponse(title, "$MAIN/movie/$id/x.html", type) {
            posterUrl = hiResPoster(optString("poster"))
            year = yearOf(title)
        }
    }

    private fun parseCards(doc: Document): List<SearchResponse> =
        doc.select("div.A10").mapNotNull { card ->
            val anchor = card.selectFirst("a.row-thumb-link") ?: return@mapNotNull null
            val href = anchor.attr("href")
            if (!href.contains("/movie/")) return@mapNotNull null

            val title = card.selectFirst("div.row-title")?.text()?.trim()
            if (title.isNullOrEmpty()) return@mapNotNull null

            val badge = card.selectFirst("div.row-badge")?.text().orEmpty()
            val type = if (badge.contains("Web Series", true) || isSeriesTitle(title))
                TvType.TvSeries else TvType.Movie
            val url = if (href.startsWith("http")) href else "$MAIN$href"

            newMovieSearchResponse(title, url, type) {
                posterUrl = hiResPoster(card.selectFirst("img.row-thumb")?.attr("src"))
                year = yearOf(title)
            }
        }

    private data class Part(val label: String, val links: List<String>)

    /**
     * Linkmake pages put a text label ("Part-01 (Ep.01-06)") as a raw text node
     * between blocks of <div class="dlink"><a href="...filesdl..."> links.
     * Walk the container in document order so each link lands in its own part.
     */
    private fun parseParts(doc: Document): List<Part> {
        val root = doc.selectFirst("div.dlink")?.parent() ?: doc.body() ?: return emptyList()
        val result = mutableListOf<Part>()
        var label = ""
        var links = mutableListOf<String>()

        fun flush() {
            if (links.isNotEmpty()) {
                result.add(Part(label.ifBlank { "Download" }, links.toList()))
                links = mutableListOf()
            }
        }

        for (node in root.childNodes()) {
            when (node) {
                is TextNode -> {
                    val text = node.text().trim()
                    if (text.contains("Part", true) ||
                        text.contains("Episode", true) ||
                        text.contains("Ep.", true)
                    ) {
                        flush()
                        label = text
                    }
                }
                is Element -> {
                    val media = node.select("a[href]").map { it.attr("href") }
                        .filter { it.contains("filesdl") }
                    if (media.isNotEmpty()) {
                        links.addAll(media)
                    } else {
                        val text = node.text().trim()
                        if (text.contains("Part", true)) {
                            flush()
                            label = text
                        }
                    }
                }
            }
        }
        flush()

        if (result.isEmpty()) {
            val all = doc.select("a[href*=filesdl]").map { it.attr("href") }
            if (all.isNotEmpty()) result.add(Part("Download", all))
        }
        return result
    }

    // The JSON API and the row cards hand out 60x65 thumbnails. The same image
    // exists at 500x750 on the webp resizer, so swap only the size segment.
    private fun hiResPoster(url: String?): String? {
        if (url.isNullOrBlank() || !url.startsWith("http")) return null
        return url.replace(
            Regex("""/webp/\d+-\d+-\d+x-img\.iwebp\.store/"""),
            "/webp/500-750-3x-img.iwebp.store/",
        )
    }

    private fun isSeriesTitle(title: String): Boolean =
        title.contains("Web Series", true) ||
            title.contains("Season", true) ||
            Regex("""(^|[^A-Za-z])S\d{1,2}([^0-9]|$)""").containsMatchIn(title)

    private fun yearOf(title: String): Int? =
        Regex("""\((19|20)\d{2}\)""").find(title)?.value?.trim('(', ')')?.toIntOrNull()

    private fun parseDuration(value: String): Int? {
        Regex("""(\d+)\s*h""").find(value)?.let {
            val minutes = Regex("""(\d+)\s*m""").find(value)
                ?.groupValues?.get(1)?.toIntOrNull() ?: 0
            return it.groupValues[1].toInt() * 60 + minutes
        }
        return Regex("""(\d+)""").find(value)?.groupValues?.get(1)?.toIntOrNull()
    }
}

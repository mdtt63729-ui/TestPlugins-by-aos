package com.uhdmovies

import com.allinone.PosterQuality
import com.lagradost.cloudstream3.*
import com.lagradost.cloudstream3.utils.*
import org.jsoup.nodes.Element

class UhdMoviesProvider : MainAPI() {
    private val uhdBase = "https://uhdmovies.ceo"
    private val khdBase = "https://4khdhub.one"

    override var mainUrl = uhdBase
    override var name = "UHDMovies+"
    override var lang = "hi"
    override val hasMainPage = true
    override val supportedTypes = setOf(TvType.Movie, TvType.TvSeries)

    // data format: "src|path"  (src = uhd | khd)
    override val mainPage = mainPageOf(
        "uhd|/" to "UHDMovies",
        "khd|/" to "4KHDHub",
        "khd|/category/hindi-movies/" to "Hindi",
        "khd|/category/series/" to "Series"
    )

    private fun split(data: String): Pair<String, String> {
        val i = data.indexOf('|')
        return if (i < 0) "uhd" to data else data.substring(0, i) to data.substring(i + 1)
    }

    private fun baseOf(src: String) = if (src == "khd") khdBase else uhdBase

    private fun abs(src: String, path: String): String =
        if (path.startsWith("http")) path
        else baseOf(src).trimEnd('/') + "/" + path.trimStart('/')

    private fun paged(base: String, path: String, page: Int): String {
        val b = (base.trimEnd('/') + "/" + path.trimStart('/')).trimEnd('/')
        return if (page <= 1) "$b/" else "$b/page/$page/"
    }

    private fun Element.toResultUhd(): SearchResponse? {
        val href = selectFirst("a[href]")?.attr("href")?.ifBlank { null } ?: return null
        val title = selectFirst("h1.sanket")?.text()
            ?: selectFirst("a[title]")?.attr("title")
            ?: return null
        if (title.isBlank()) return null
        val type = if (title.contains("season", true)) TvType.TvSeries else TvType.Movie
        return newMovieSearchResponse("[UHD] ${title.trim()}", abs("uhd", href), type) {
            this.posterUrl = PosterQuality.upgrade(selectFirst("img[src]")?.attr("src"))
        }
    }

    private fun Element.toResultKhd(): SearchResponse? {
        val href = attr("href").ifBlank { return null }
        val title = selectFirst(".movie-card-title")?.text() ?: return null
        if (title.isBlank()) return null
        val type = if (href.contains("-series-")) TvType.TvSeries else TvType.Movie
        return newMovieSearchResponse("[4K] ${title.trim()}", abs("khd", href), type) {
            this.posterUrl = PosterQuality.upgrade(selectFirst("img[src]")?.attr("src"))
        }
    }

    private val junk = Regex(
        "(?i)\\b(2160p|1080p|720p|480p|4k|hevc|x264|x265|web-?dl|hdr|dv|dual audio|esubs|imax|sdr|10bit)\\b"
    )

    private fun dedupeKey(name: String): String = name
        .replace("[UHD]", "")
        .replace("[4K]", "")
        .replace(junk, "")
        .replace(Regex("[^a-zA-Z0-9]"), "")
        .lowercase()

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        val (src, path) = split(request.data)
        val base = baseOf(src)
        val doc = app.get(paged(base, path, page), referer = "$base/").document
        val items = if (src == "khd")
            doc.select("a.movie-card").mapNotNull { it.toResultKhd() }
        else
            doc.select("article.gridlove-post").mapNotNull { it.toResultUhd() }
        return newHomePageResponse(request.name, items)
    }

    override suspend fun search(query: String): List<SearchResponse> {
        val q = java.net.URLEncoder.encode(query, "UTF-8")
        val out = ArrayList<SearchResponse>()

        runCatching {
            app.get("$uhdBase/?s=$q", referer = "$uhdBase/").document
                .select("article.gridlove-post").mapNotNull { it.toResultUhd() }
        }.getOrNull()?.let { out.addAll(it) }

        runCatching {
            app.get("$khdBase/?s=$q", referer = "$khdBase/").document
                .select("a.movie-card").mapNotNull { it.toResultKhd() }
        }.getOrNull()?.let { out.addAll(it) }

        return out.distinctBy { dedupeKey(it.name) }
    }

    override suspend fun load(url: String): LoadResponse? {
        val khd = url.startsWith(khdBase)
        val referer = if (khd) "$khdBase/" else "$uhdBase/"
        val doc = app.get(url, referer = referer).document
        val title = doc.selectFirst("h1")?.text()?.trim() ?: return null
        if (title.isBlank()) return null

        val type = when {
            khd && url.contains("-series-") -> TvType.TvSeries
            !khd && title.contains("season", true) -> TvType.TvSeries
            else -> TvType.Movie
        }
        val poster = if (khd) doc.selectFirst("img[src*=tmdb]")?.attr("src")
        else doc.selectFirst(".entry-content img")?.attr("src")
        val plot = doc.selectFirst("p")?.text()?.trim()

        return newMovieLoadResponse(title, url, type, url) {
            this.posterUrl = PosterQuality.upgrade(poster)
            this.plot = plot
        }
    }

    override suspend fun loadLinks(
        data: String,
        isCasting: Boolean,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit
    ): Boolean {
        val khd = data.startsWith(khdBase)
        val referer = if (khd) "$khdBase/" else "$uhdBase/"
        val doc = runCatching { app.get(data, referer = referer).document }.getOrNull() ?: return false

        var found = false
        for (el in doc.select("a[href]")) {
            val href = el.attr("href")
            val target = if (khd)
                href.contains("greenmotors") || href.contains("hubcloud") || href.contains("hubdrive")
            else href.contains("thenaukriadda")
            if (!target) continue

            val final = runCatching {
                app.get(href, referer = referer, allowRedirects = true).url
            }.getOrNull() ?: continue

            runCatching { loadExtractor(final, referer, subtitleCallback, callback) }
            found = true
        }
        return found
    }
}
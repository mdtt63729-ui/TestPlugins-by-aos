package com.uhdmovies

import com.allinone.PosterQuality
import com.lagradost.cloudstream3.*
import com.lagradost.cloudstream3.utils.*
import org.jsoup.nodes.Document
import org.jsoup.nodes.Element

/**
 * 4KHDHub (the old "UHDMovies+" slot).
 *
 * The old hosts (`uhdmovies.ceo`, `4khdhub.one`) are gone and their DNS no
 * longer resolves, which is why this provider used to show an empty home page.
 * `4khdhub.shop` is live and serves the same catalogue, so every row is read
 * from there.
 *
 * The site is a Next.js app:
 *   listing  /category/hindi-movies , /category/series , /category/anime ...
 *   paging   /category/xxx/page/2  (root: /page/2)
 *   search   /search?q=...
 *   detail   /<slug>-movie-<id> or /<slug>-series-<id>
 *   links    download servers are embedded as escaped JSON in the page, e.g.
 *            \"sourceUrl\":\"https://hubcloud.mov/drive/xxxx\"
 *
 * Row order follows the requested Hindi -> Cartoons -> Others layout. Bengali
 * is not published on this site, so that row is simply absent.
 */
class UhdMoviesProvider : MainAPI() {

    private val hosts = listOf(
        "https://4khdhub.shop",
        "https://4khdhub.link",
        "https://4khdhub.one",
    )

    @Volatile private var base = hosts.first()
    @Volatile private var hostsResolved = false

    private suspend fun ensureHost() {
        if (hostsResolved) return
        for (host in hosts) {
            val ok = runCatching {
                app.get("$host/", allowRedirects = true).code in 200..399
            }.getOrDefault(false)
            if (ok) {
                base = host
                hostsResolved = true
                break
            }
        }
        mainUrl = base
    }

    override var mainUrl = base
    override var name = "UHDMovies+"
    override var lang = "hi"
    override val hasMainPage = true
    override val supportedTypes = setOf(TvType.Movie, TvType.TvSeries)

    // data format: "path"
    // Only Hindi categories are used on home (plus the requested Cartoons row).
    // Generic English categories are intentionally left out.
    override val mainPage = mainPageOf(
        "/category/hindi-movies" to "Hindi Movies",
        "/category/hindi-series" to "Hindi Series",
        "/category/anime" to "Cartoons",
        "/category/hindi" to "Others",
    )

    private fun abs(path: String): String =
        if (path.startsWith("http")) path else base.trimEnd('/') + "/" + path.trimStart('/')

    private fun paged(path: String, page: Int): String {
        val b = abs(path).trimEnd('/')
        return if (page <= 1) b else "$b/page/$page"
    }

    private fun isSeries(href: String): Boolean =
        Regex("""-series-\d+""").containsMatchIn(href) || href.contains("/series", true)

    private fun Element.toResult(): SearchResponse? {
        val href = attr("href").ifBlank { return null }
        val title = selectFirst(".movie-card-title")?.text()?.trim()
            ?: ariaLabel()
            ?: return null
        if (title.isBlank()) return null
        val type = if (isSeries(href)) TvType.TvSeries else TvType.Movie
        val poster = selectFirst("img[src]")?.attr("src")
        return newMovieSearchResponse(title, abs(href), type) {
            posterUrl = PosterQuality.upgrade(poster)
        }
    }

    private fun Element.ariaLabel(): String? =
        selectFirst("[aria-label]")?.attr("aria-label")?.substringBefore(" details")?.trim()
            ?.takeIf { it.isNotBlank() }

    private fun parseCards(doc: Document): List<SearchResponse> =
        doc.select("a.movie-card")
            .mapNotNull { it.toResult() }
            .distinctBy { it.url }

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        ensureHost()
        val doc = runCatching {
            app.get(paged(request.data, page), referer = "$base/").document
        }.getOrNull() ?: return newHomePageResponse(request.name, emptyList(), false)

        val items = parseCards(doc)
        return newHomePageResponse(request.name, items, items.isNotEmpty())
    }

    override suspend fun search(query: String): List<SearchResponse> {
        ensureHost()
        val q = java.net.URLEncoder.encode(query, "UTF-8")
        val doc = runCatching {
            app.get("$base/search?q=$q", referer = "$base/").document
        }.getOrNull() ?: return emptyList()
        return parseCards(doc)
    }

    override suspend fun load(url: String): LoadResponse? {
        ensureHost()
        val doc = runCatching { app.get(url, referer = "$base/").document }.getOrNull()
            ?: return null

        val title = doc.selectFirst("h1")?.text()?.trim()?.takeIf { it.isNotBlank() }
            ?: doc.selectFirst("meta[property=og:title]")?.attr("content")
                ?.substringBefore(" - ")?.trim()?.takeIf { it.isNotBlank() }
            ?: return null

        // Whole series are published as downloadable packs on the detail page,
        // so a Movie load response is the reliable one: it opens the page and
        // shows every pack. Marking TvSeries here would produce an empty
        // episode list and a blank page.
        val type = TvType.Movie
        val poster = doc.selectFirst("img[src*=tmdb]")?.attr("src")
            ?: doc.selectFirst("meta[property=og:image]")?.attr("content")
        val plot = doc.selectFirst("meta[name=description]")?.attr("content")
            ?.takeIf { it.isNotBlank() }
        val year = Regex("""\((\d{4})\)""").find(title)?.groupValues?.get(1)?.toIntOrNull()

        return newMovieLoadResponse(title, url, type, url) {
            this.posterUrl = PosterQuality.upgrade(poster)
            this.plot = plot
            this.year = year
        }
    }

    override suspend fun loadLinks(
        data: String,
        isCasting: Boolean,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit
    ): Boolean {
        ensureHost()
        val doc = runCatching { app.get(data, referer = "$base/").document }.getOrNull()
            ?: return false

        val html = doc.html()
        val hosts = listOf(
            "hubcloud", "hubdrive", "hubcdn", "greenmotors", "filepress",
            "gdflix", "gdtot", "pixeldrain", "drive.google", "mega.nz",
        )
        val urls = Regex("""https?://[^"'\s\\<>]+""")
            .findAll(html)
            .map { it.value }
            .filter { link -> hosts.any { link.contains(it, ignoreCase = true) } }
            .distinct()

        var found = false
        for (link in urls) {
            val ok = runCatching {
                loadExtractor(link, "$base/", subtitleCallback, callback)
            }.getOrDefault(false)
            if (ok) found = true
        }
        return found
    }
}

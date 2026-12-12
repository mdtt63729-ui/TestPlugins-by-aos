package com.maxq.hub.providers

import com.maxq.hub.MaxQHubSettings
import com.maxq.hub.QualityEngine
import com.maxq.hub.QualityVariant
import com.maxq.hub.UA
import com.maxq.hub.absoluteUrl
import com.maxq.hub.encodeQuery
import com.maxq.hub.getDoc
import com.maxq.hub.getText
import com.maxq.hub.parseDurationMinutes
import com.lagradost.cloudstream3.Actor
import com.lagradost.cloudstream3.ActorData
import com.lagradost.cloudstream3.HomePageResponse
import com.lagradost.cloudstream3.LoadResponse
import com.lagradost.cloudstream3.MainAPI
import com.lagradost.cloudstream3.MainPageRequest
import com.lagradost.cloudstream3.SearchResponse
import com.lagradost.cloudstream3.SearchResponseList
import com.lagradost.cloudstream3.SubtitleFile
import com.lagradost.cloudstream3.TvType
import com.lagradost.cloudstream3.mainPageOf
import com.lagradost.cloudstream3.newHomePageResponse
import com.lagradost.cloudstream3.newMovieLoadResponse
import com.lagradost.cloudstream3.newMovieSearchResponse
import com.lagradost.cloudstream3.newSearchResponseList
import com.lagradost.cloudstream3.utils.ExtractorLink
import com.lagradost.cloudstream3.utils.ExtractorLinkType
import com.lagradost.cloudstream3.utils.newExtractorLink
import org.json.JSONObject
import java.math.BigInteger

/**
 * Eporner (P0).
 *
 * Listing pages are plain HTML; the player endpoint is an XHR JSON call that
 * needs a hash derived from the embed page. That JSON exposes every MP4
 * rendition, which the shared [QualityEngine] sorts highest-first.
 */
class EpornerProvider : MainAPI() {

    override var name = "Eporner"
    override var mainUrl = "https://www.eporner.com"
    override var lang = "en"
    override val hasMainPage = true
    override val hasQuickSearch = false
    override val supportedTypes = setOf(TvType.NSFW)

    override val mainPage = mainPageOf(
        "$mainUrl/" to "Most Recent",
        "$mainUrl/most-viewed/" to "Most Viewed",
        "$mainUrl/top-rated/" to "Top Rated",
        "$mainUrl/longest/" to "Longest",
        "$mainUrl/tag/cowgirl/" to "Cowgirl",
        "$mainUrl/tag/riding/" to "Riding",
        "$mainUrl/tag/indian/" to "Indian",
        "$mainUrl/cat/housewives/" to "Housewives",
    )

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        val doc = getDoc(pageUrl(request.data, page))
            ?: return newHomePageResponse(request.name, emptyList(), false)
        val items = parseCards(doc)
        return newHomePageResponse(request.name, items, items.isNotEmpty())
    }

    override suspend fun search(query: String): List<SearchResponse> {
        val doc = getDoc(searchUrl(query, 1)) ?: return emptyList()
        return parseCards(doc)
    }

    override suspend fun search(query: String, page: Int): SearchResponseList {
        val doc = getDoc(searchUrl(query, page))
        val items = doc?.let { parseCards(it) } ?: emptyList()
        return newSearchResponseList(items, items.isNotEmpty())
    }

    override suspend fun load(url: String): LoadResponse? {
        val doc = getDoc(url) ?: return null
        val title = doc.selectFirst("h1")?.text()?.trim()
            ?.takeIf { it.isNotEmpty() }
            ?: doc.selectFirst("meta[property=og:title]")?.attr("content")
                ?.substringBefore(" - EPORNER")?.trim()
                ?.takeIf { it.isNotEmpty() }
            ?: return null

        val poster = doc.selectFirst("meta[property=og:image]")?.attr("content")
            ?.takeIf { it.isNotBlank() }
            ?: doc.selectFirst("video#EPvideo")?.attr("poster")?.takeIf { it.isNotBlank() }
        val plot = doc.selectFirst("meta[property=og:description]")?.attr("content")?.trim()
        val tags = doc.select("#video-info-tags ul li.vit-category a, a[href^=/tag/]")
            .map { it.text().trim() }
            .filter { it.isNotEmpty() }
            .distinct()
            .take(10)
        val actors = doc.select("#video-info-tags ul li.vit-pornstar a, span.valor a, div.vit-actors a")
            .map { it.text().trim() }
            .filter { it.isNotEmpty() }
            .distinct()
            .map { ActorData(Actor(it, null)) }
        val year = doc.selectFirst("span.C a")?.text()?.trim()?.toIntOrNull()
        val duration = parseDurationMinutes(
            doc.selectFirst("meta[property=og:video:duration]")?.attr("content")
                ?: doc.selectFirst("meta[itemprop=duration]")?.attr("content")
                ?: doc.selectFirst("span.vid-length")?.text()
        )
        val recommendations = doc.select("div#relateddiv div.mb")
            .mapNotNull { it.toSearchResult() }
            .distinctBy { it.url }

        return newMovieLoadResponse(title, url, TvType.NSFW, url) {
            this.posterUrl = poster
            this.plot = plot
            this.year = year
            this.tags = tags
            this.duration = duration
            this.recommendations = recommendations
            this.actors = actors
        }
    }

    override suspend fun loadLinks(
        data: String,
        isCasting: Boolean,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit,
    ): Boolean = runCatching {
        val videoUrl = absoluteUrl(mainUrl, data)
        val videoId = Regex("""(?:(?:embed|video)-|hd-porn/)([A-Za-z0-9]+)""")
            .find(videoUrl)?.groupValues?.get(1) ?: return@runCatching false

        val embedUrl = "$mainUrl/embed/$videoId/"
        val embedHtml = getText(embedUrl, referer = videoUrl) ?: return@runCatching false

        val rawHash = Regex("""EP\.video\.player\.hash\s*=\s*['"]([^'"]+)['"]""")
            .find(embedHtml)?.groupValues?.get(1)
            ?: Regex("""hash\s*[:=]\s*["']([\da-fA-F]{32})["']""")
                .find(embedHtml)?.groupValues?.get(1)
            ?: return@runCatching false

        val hash = rawHash.chunked(8).joinToString("") { chunk ->
            runCatching { BigInteger(chunk, 16).toString(36) }.getOrDefault(chunk)
        }

        val xhrUrl = "$mainUrl/xhr/video/$videoId" +
            "?hash=$hash&domain=www.eporner.com&pixelRatio=1&playerWidth=0&playerHeight=0" +
            "&fallback=false&embed=true&supportedFormats=hls,dash,h265,vp9,av1,mp4" +
            "&_=${System.currentTimeMillis()}"

        val body = getText(xhrUrl, referer = embedUrl) ?: return@runCatching false
        val variants = parseVariants(body)
        if (variants.isEmpty()) return@runCatching false

        val config = MaxQHubSettings.runtime()
        val selected = QualityEngine.select(variants, config.minQuality, config.strictMax)

        selected.forEach { variant ->
            val label = when {
                variant.quality > 0 -> "$name ${variant.quality}p"
                variant.type == ExtractorLinkType.M3U8 -> "$name HLS"
                else -> name
            }
            callback(
                newExtractorLink(
                    source = name,
                    name = label,
                    url = variant.url,
                    type = variant.type,
                ) {
                    this.referer = mainUrl
                    this.headers = variant.headers
                    this.quality = variant.quality
                }
            )
        }
        selected.isNotEmpty()
    }.getOrDefault(false)

    // ---------------------------------------------------------------- listing

    private fun pageUrl(base: String, page: Int): String {
        val clean = base.trimEnd('/')
        return if (page <= 1) "$clean/" else "$clean/$page/"
    }

    private fun searchUrl(query: String, page: Int): String {
        val slug = encodeQuery(query.trim()).replace("+", "-")
        return if (page <= 1) "$mainUrl/search/$slug/" else "$mainUrl/search/$slug/$page/"
    }

    private fun parseCards(container: org.jsoup.nodes.Document): List<SearchResponse> =
        container.select("div#vidresults div.mb")
            .mapNotNull { it.toSearchResult() }
            .distinctBy { it.url }

    private fun org.jsoup.nodes.Element.toSearchResult(): SearchResponse? {
        val anchor = selectFirst("p.mbtit a") ?: return null
        val href = anchor.attr("href").trim()
        if (href.isEmpty()) return null

        val image = selectFirst("div.mbimg img")
        val poster = image?.attr("data-src")?.takeIf { it.isNotBlank() && !it.startsWith("data:") }
            ?: image?.attr("src")?.takeIf { it.isNotBlank() && !it.startsWith("data:") }

        return newMovieSearchResponse(
            anchor.text().trim(),
            absoluteUrl(mainUrl, href),
            TvType.NSFW,
        ) {
            this.posterUrl = poster?.let { absoluteUrl(mainUrl, it) }
        }
    }

    // -------------------------------------------------------------- extraction

    /**
     * The XHR body is shaped as:
     * `{ "sources": { "mp4": { "2160p": { "src": "...", "labelShort": "2160p" }, ... },
     *                 "hls": { "auto": { "src": "...m3u8..." } } } }`
     */
    private fun parseVariants(body: String): List<QualityVariant> {
        val root = runCatching { JSONObject(body) }.getOrNull() ?: return emptyList()
        val sources = root.optJSONObject("sources") ?: return emptyList()
        val variants = mutableListOf<QualityVariant>()

        sources.keys().forEach { kind ->
            val group = sources.optJSONObject(kind) ?: return@forEach
            group.keys().forEach { key ->
                val node = group.optJSONObject(key) ?: return@forEach
                val url = node.optString("src")
                    .ifBlank { node.optString("srcFallback") }
                    .trim()
                if (!url.startsWith("http")) return@forEach
                if (url.contains("/dload/")) return@forEach

                val label = node.optString("labelShort")
                    .ifBlank { node.optString("label") }
                    .ifBlank { key }
                val type = if (kind.equals("hls", ignoreCase = true) ||
                    url.contains(".m3u8", ignoreCase = true)
                ) ExtractorLinkType.M3U8 else ExtractorLinkType.VIDEO

                variants.add(
                    QualityVariant(
                        url = url,
                        quality = QualityEngine.normalize(label, url),
                        type = type,
                        headers = mapOf(
                            "Referer" to mainUrl,
                            "User-Agent" to UA,
                        ),
                    )
                )
            }
        }

        return variants
    }
}

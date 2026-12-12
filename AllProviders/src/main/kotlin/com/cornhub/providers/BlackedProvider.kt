package com.cornhub.providers

import com.cornhub.UA
import com.cornhub.absoluteUrl
import com.cornhub.getDoc
import com.cornhub.getText
import com.cornhub.parseDurationMinutes
import com.cornhub.postJson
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
import org.json.JSONObject

/**
 * Blacked (Vixen Media Group). The public site only serves a short preview
 * MP4 to guests; the full scene is behind a membership. The provider lists
 * the catalogue and returns the matching preview from the public feed.
 */
class BlackedProvider : MainAPI() {

    override var name = "Blacked"
    override var mainUrl = "https://www.blacked.com"
    override var lang = "en"
    override val hasMainPage = true
    override val supportedTypes = setOf(TvType.Movie)

    override val mainPage = mainPageOf(
        "/videos" to "Latest",
        "/videos?sort=rating" to "Top Rated",
        "/videos?sort=most-viewed" to "Most Viewed",
    )

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        val separator = if (request.data.contains("?")) "&" else "?"
        val url = "$mainUrl${request.data}${separator}page=$page"
        val doc = getDoc(url) ?: return newHomePageResponse(request.name, emptyList(), false)
        val items = doc.select("a[title][href^=/videos/]").mapNotNull { anchor ->
            val href = anchor.attr("href")
            if (href == "/videos" || href.count { it == '/' } < 2) return@mapNotNull null
            val title = anchor.attr("title").trim()
            if (title.isEmpty()) return@mapNotNull null
            newMovieSearchResponse(title, absoluteUrl(href, mainUrl), TvType.Movie)
        }.distinctBy { it.url }
        return newHomePageResponse(request.name, items, items.isNotEmpty())
    }

    override suspend fun search(query: String): List<SearchResponse> {
        // Search is client-rendered on the live site; try the query URL and
        // fall back to an empty list instead of guessing results.
        val doc = getDoc("$mainUrl/search?q=${com.cornhub.encodeQuery(query)}") ?: return emptyList()
        return doc.select("a[title][href^=/videos/]").mapNotNull { anchor ->
            val href = anchor.attr("href")
            if (href == "/videos" || href.count { it == '/' } < 2) return@mapNotNull null
            val title = anchor.attr("title").trim()
            if (title.isEmpty()) return@mapNotNull null
            newMovieSearchResponse(title, absoluteUrl(href, mainUrl), TvType.Movie)
        }.distinctBy { it.url }
    }

    override suspend fun load(url: String): LoadResponse? {
        val html = getText(url) ?: return null
        val video = videoJson(html) ?: return null

        val title = video.optString("title").trim().takeIf { it.isNotEmpty() } ?: return null
        val plot = video.optString("description").trim().takeIf { it.isNotEmpty() }
        val release = video.optString("releaseDate")
        val duration = parseDurationMinutes(video.optString("runLength"))
        val actors = video.optJSONArray("modelsSlugged")?.let { arr ->
            (0 until arr.length()).mapNotNull { index ->
                arr.optJSONObject(index)?.optString("name")?.trim()
                    ?.takeIf { it.isNotEmpty() }
                    ?.let { ActorData(Actor(it, null)) }
            }
        } ?: emptyList()

        val poster = runCatching {
            val carousel = video.getJSONArray("carousel").getJSONObject(0)
            val images = carousel.optJSONArray("listing") ?: carousel.getJSONArray("main")
            images.getJSONObject(0).getString("src")
        }.getOrNull()

        val data = "$url|${video.optString("videoId")}"

        return newMovieLoadResponse(title, url, TvType.Movie, data) {
            posterUrl = poster
            this.plot = plot
            this.year = yearOf(release)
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
        val parts = data.split("|")
        val pageUrl = parts.getOrNull(0).orEmpty()
        var videoId = parts.getOrNull(1)?.trim().orEmpty()

        val previews = LinkedHashSet<String>()

        // The public GraphQL API hands guests the signed preview MP4s for the
        // exact scene, which is more reliable than scraping the home feed.
        val slug = pageUrl.trimEnd('/').substringAfterLast('/').substringBefore('?')
        if (slug.isNotEmpty()) {
            val query = "query { findOneVideo(input: {slug: \"$slug\", site: BLACKED}) " +
                "{ videoId previews { listing { src } } } }"
            val body = JSONObject().put("query", query).toString()
            val raw = postJson("$mainUrl/graphql", body, referer = "$mainUrl/", origin = mainUrl)
            runCatching {
                val node = JSONObject(raw ?: "{}")
                    .getJSONObject("data").getJSONObject("findOneVideo")
                if (videoId.isEmpty()) videoId = node.optString("videoId")
                val listing = node.getJSONObject("previews").getJSONArray("listing")
                for (index in 0 until listing.length()) {
                    val src = listing.optJSONObject(index)?.optString("src").orEmpty()
                    if (src.startsWith("http")) previews.add(src)
                }
            }
        }

        if (previews.isEmpty() && videoId.isNotEmpty()) {
            for (feed in listOf("$mainUrl/", "$mainUrl/videos", "$mainUrl/videos?sort=rating")) {
                val html = getText(feed) ?: continue
                Regex("""https://cdn\.blacked\.com/previewvideos/(\d+)/[^"'\s<>]+\.mp4[^"'\s<>]*""")
                    .findAll(html).forEach { match ->
                        if (match.groupValues[1] == videoId) previews.add(match.value)
                    }
                if (previews.isNotEmpty()) break
            }
        }

        var found = false
        previews.forEach { link ->
            callback(
                newExtractorLink(
                    source = name,
                    name = "$name preview",
                    url = link,
                    type = ExtractorLinkType.VIDEO,
                ) {
                    this.headers = mapOf("Referer" to "$mainUrl/", "User-Agent" to UA)
                }
            )
            found = true
        }
        return found
    }

    private fun videoJson(html: String): JSONObject? = runCatching {
        val raw = Regex(
            """<script id="__NEXT_DATA__"[^>]*>(.*?)</script>""",
            setOf(RegexOption.DOT_MATCHES_ALL),
        ).find(html)?.groupValues?.get(1) ?: return null
        JSONObject(raw).getJSONObject("props").getJSONObject("pageProps")
            .getJSONObject("video")
    }.getOrNull()
}

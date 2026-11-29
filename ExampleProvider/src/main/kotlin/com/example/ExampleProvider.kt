package com.example.xhamster

import com.fasterxml.jackson.databind.JsonNode
import com.lagradost.cloudstream3.*
import com.lagradost.cloudstream3.network.CloudflareKiller
import com.lagradost.cloudstream3.utils.ExtractorLink
import com.lagradost.cloudstream3.utils.ExtractorLinkType
import com.lagradost.cloudstream3.utils.newExtractorLink
import org.jsoup.nodes.Element
import java.net.URLEncoder

class XHamster : MainAPI() {
    override var mainUrl = "https://xhamster.com"
    override var name = "xHamster"
    override val hasMainPage = true
    override val hasQuickSearch = true
    override val supportedTypes = setOf(TvType.NSFW)

    private val cf = CloudflareKiller()
    private val hdrs = mapOf(
        "User-Agent" to "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
        "Accept-Language" to "en-US,en;q=0.9"
    )

    private fun Element.toCard(): SearchResponse? {
        val a = selectFirst("a.video-thumb__image") ?: return null
        val href = a.attr("href")
        val title = a.attr("title").ifBlank { selectFirst("span.video-thumb-info__name")?.text() ?: "" }
        if (href.isBlank() || title.isBlank()) return null
        return newMovieSearchResponse(title, fixUrl(href), TvType.NSFW) {
            this.posterUrl = fixUrlNull(
                selectFirst("img")?.attr("data-src") ?: selectFirst("img")?.attr("src")
            )
        }
    }

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        val base = fixUrl(request.data.ifBlank { "/" })
        val doc = app.get("$base?page=$page", headers = hdrs, interceptor = cf).document
        val items = doc.select("div.thumb-list__item").mapNotNull { it.toCard() }
        return newHomePageResponse(HomePageList(request.name, items), items.isNotEmpty())
    }

    override suspend fun search(query: String): List<SearchResponse> {
        val doc = app.get(
            "$mainUrl/search/${URLEncoder.encode(query, "UTF-8")}",
            headers = hdrs,
            interceptor = cf
        ).document
        return doc.select("div.thumb-list__item").mapNotNull { it.toCard() }
    }

    override suspend fun load(url: String): LoadResponse {
        val html = app.get(url, headers = hdrs, interceptor = cf).text
        val json = Regex("""window\.initials = (\{.+?\});\s*\n""").find(html)?.groupValues?.get(1)
            ?: throw ErrorLoadingException("initials পাওয়া যায়নি")
        val model = app.parseJson<JsonNode>(json)["videoModel"]
            ?: throw ErrorLoadingException("videoModel নেই")

        val title = model["title"]?.asText() ?: throw ErrorLoadingException("টাইটেল নেই")
        return newMovieLoadResponse(
            title, url, TvType.NSFW, url,
            model["description"]?.asText() ?: ""
        ) {
            this.posterUrl = fixUrlNull(model["thumbURL"]?.asText() ?: model["imageURL"]?.asText())
            this.duration = model["duration"]?.asInt()?.div(60)
            this.tags = model["tags"]?.mapNotNull { it["name"]?.asText() } ?: emptyList()
            this.year = model["created"]?.asText()?.take(4)?.toIntOrNull()
        }
    }

    override suspend fun loadLinks(
        data: String,
        isCasting: Boolean,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit
    ): Boolean {
        val html = app.get(data, headers = hdrs, interceptor = cf).text
        val json = Regex("""window\.initials = (\{.+?\});\s*\n""").find(html)?.groupValues?.get(1)
            ?: return false
        val sources = app.parseJson<JsonNode>(json)["videoModel"]?.get("sources") ?: return false

        val found = mutableListOf<Pair<String, String>>()
        fun walk(n: JsonNode?, label: String?) {
            if (n == null) return
            when {
                n.isObject -> n.fields().forEach { (k, v) ->
                    walk(v, if (k.matches(Regex("""\d{3,4}p"""))) k else label)
                }
                n.isArray -> n.forEach { walk(it, label) }
                n.isTextual -> n.asText().let { t ->
                    if (t.startsWith("http") && (t.contains(".m3u8") || t.contains(".mp4")))
                        found += (label ?: "auto") to t
                }
            }
        }
        walk(sources, null)
        if (found.isEmpty()) return false

        val byQ = found.sortedByDescending { it.first.filter(Char::isDigit).toIntOrNull() ?: 0 }
        val ordered = listOfNotNull(byQ.firstOrNull { it.second.contains(".m3u8") }) +
                byQ.filter { !it.second.contains(".m3u8") }

        ordered.distinctBy { it.second }.forEach { (q, link) ->
            callback(
                newExtractorLink(
                    "xHamster",
                    "xHamster $q",
                    link,
                    type = if (link.contains(".m3u8")) ExtractorLinkType.M3U8 else ExtractorLinkType.VIDEO
                ) {
                    this.referer = "$mainUrl/"
                    this.quality = q.filter(Char::isDigit).toIntOrNull() ?: 0
                }
            )
        }
        return true
    }
}
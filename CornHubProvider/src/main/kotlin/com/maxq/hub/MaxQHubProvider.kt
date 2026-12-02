package com.maxq.hub

import android.util.Base64
import com.cornhub.providers.BestJavPornProvider
import com.cornhub.providers.JavGuruProvider
import com.cornhub.providers.MissAvProvider
import com.cornhub.providers.MxPornProvider
import com.cornhub.providers.XHamsterProvider
import com.lagradost.cloudstream3.HomePageResponse
import com.lagradost.cloudstream3.LoadResponse
import com.lagradost.cloudstream3.MainAPI
import com.lagradost.cloudstream3.MainPageRequest
import com.lagradost.cloudstream3.MovieLoadResponse
import com.lagradost.cloudstream3.MovieSearchResponse
import com.lagradost.cloudstream3.SearchResponse
import com.lagradost.cloudstream3.SubtitleFile
import com.lagradost.cloudstream3.TvType
import com.lagradost.cloudstream3.mainPageOf
import com.lagradost.cloudstream3.newHomePageResponse
import com.lagradost.cloudstream3.newMovieSearchResponse
import com.lagradost.cloudstream3.utils.ExtractorLink
import com.maxq.hub.providers.EpornerProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withTimeoutOrNull

/**
 * The single provider the user sees.
 *
 * Every site is an internal delegate. Home is one row per source, search fans
 * out to all sources in parallel, and load/loadLinks route the internal URL back
 * to the owning delegate. A failing source only produces an empty row/result.
 *
 * Blacked and NaughtyAmerica are deliberately not in this list: both are paid
 * sites that only expose previews to guests.
 */
class MaxQHubProvider : MainAPI() {

    private data class HubSource(
        val id: String,
        val provider: MainAPI,
    )

    private val sources = listOf(
        HubSource("eporner", EpornerProvider()),
        HubSource("xhamster", XHamsterProvider()),
        HubSource("missav", MissAvProvider()),
        HubSource("bestjavporn", BestJavPornProvider()),
        HubSource("javguru", JavGuruProvider()),
        HubSource("mxporn", MxPornProvider()),
    )

    private val sourcesById = sources.associateBy { it.id }

    override var name = "MaxQ Hub"
    override var mainUrl = "https://maxq.hub"
    override var lang = "en"
    override val hasMainPage = true
    override val hasQuickSearch = false
    override val supportedTypes = setOf(TvType.NSFW)
    override val searchTimeoutMs = 12_000L
    override val getMainPageTimeoutMs = 12_000L

    override val mainPage = mainPageOf(
        "eporner" to "Eporner",
        "xhamster" to "xHamster",
        "missav" to "MissAV",
        "bestjavporn" to "BestJavPorn",
        "javguru" to "JavGuru",
        "mxporn" to "MxPorn",
    )

    // ------------------------------------------------------------------- home

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        val source = sourcesById[request.data]
            ?: return newHomePageResponse(request.name, emptyList(), false)

        val result = runCatching {
            val first = source.provider.mainPage.firstOrNull() ?: return@runCatching null
            val subRequest = MainPageRequest(
                name = first.name,
                data = first.data,
                horizontalImages = first.horizontalImages,
            )
            source.provider.getMainPage(page, subRequest)
        }.getOrNull()

        val items = result?.items
            ?.flatMap { it.list }
            ?.mapNotNull { wrapSearch(it, source) }
            ?.distinctBy { it.url }
            ?: emptyList()

        return newHomePageResponse(request.name, items, result?.hasNext ?: false)
    }

    // ----------------------------------------------------------------- search

    override suspend fun search(query: String): List<SearchResponse> = coroutineScope {
        sources.map { source ->
            async(Dispatchers.IO) {
                runCatching {
                    withTimeoutOrNull(SEARCH_TIMEOUT_MS) {
                        source.provider.search(query).orEmpty()
                    }
                }.getOrNull()
                    .orEmpty()
                    .mapNotNull { wrapSearch(it, source) }
            }
        }.awaitAll()
            .flatten()
            .distinctBy { it.url }
    }

    // ------------------------------------------------------------------- load

    override suspend fun load(url: String): LoadResponse? {
        val (source, originalUrl) = decodeInternal(url) ?: return null

        val response = runCatching { source.provider.load(originalUrl) }.getOrNull() ?: return null

        if (response is MovieLoadResponse) {
            response.dataUrl = url
        }
        response.url = url
        response.uniqueUrl = url
        response.apiName = name
        response.recommendations = response.recommendations
            ?.mapNotNull { wrapSearch(it, source) }

        return response
    }

    // -------------------------------------------------------------- loadLinks

    override suspend fun loadLinks(
        data: String,
        isCasting: Boolean,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit,
    ): Boolean {
        val (source, originalUrl) = decodeInternal(data) ?: return false

        val collected = mutableListOf<ExtractorLink>()
        runCatching {
            source.provider.loadLinks(
                originalUrl,
                isCasting,
                subtitleCallback,
            ) { link -> collected.add(link) }
        }

        val config = MaxQHubSettings.runtime()
        val selected = collected.asSequence()
            .filter { config.minQuality <= 0 || it.quality <= 0 || it.quality >= config.minQuality }
            .distinctBy { it.url }
            .sortedByDescending { it.quality }
            .toList()
            .let { if (config.strictMax) it.take(1) else it }

        selected.forEach(callback)
        return selected.isNotEmpty()
    }

    // --------------------------------------------------------------- internal

    private fun wrapSearch(item: SearchResponse, source: HubSource): SearchResponse {
        val internal = encodeInternal(source.id, item.url)
        return newMovieSearchResponse(
            name = item.name,
            url = internal,
            type = item.type ?: TvType.NSFW,
            fix = false,
        ) {
            this.posterUrl = item.posterUrl
            this.posterHeaders = item.posterHeaders
            this.quality = item.quality
            this.score = item.score
            this.id = item.id
            this.year = (item as? MovieSearchResponse)?.year
        }
    }

    private fun encodeInternal(sourceId: String, url: String): String {
        val encoded = Base64.encodeToString(
            url.toByteArray(Charsets.UTF_8),
            Base64.URL_SAFE or Base64.NO_WRAP,
        )
        return "$SCHEME:$sourceId:$encoded"
    }

    private fun decodeInternal(value: String): Pair<HubSource, String>? {
        val parts = value.split(':', limit = 3)
        if (parts.size != 3 || parts[0] != SCHEME) return null
        val source = sourcesById[parts[1]] ?: return null
        val url = runCatching {
            String(
                Base64.decode(parts[2], Base64.URL_SAFE or Base64.NO_WRAP),
                Charsets.UTF_8,
            )
        }.getOrNull() ?: return null
        return source to url
    }

    private companion object {
        const val SCHEME = "maxqhub"
        const val SEARCH_TIMEOUT_MS = 8_000L
    }
}

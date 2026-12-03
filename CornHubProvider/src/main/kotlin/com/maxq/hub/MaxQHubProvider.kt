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
import com.lagradost.cloudstream3.utils.ExtractorLinkType
import com.maxq.hub.providers.EpornerProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import java.util.concurrent.ConcurrentHashMap

/**
 * The single provider the user sees.
 *
 * Every site is an internal delegate. Home has many rows (including Indian and
 * Desi rows), search fans out to all sources in parallel, and load/loadLinks
 * route the internal URL back to the owning delegate. A failing source only
 * produces an empty row/result instead of breaking the whole screen.
 *
 * Blacked and NaughtyAmerica are deliberately not in this list: both are paid
 * sites that only expose previews to guests.
 */
class MaxQHubProvider : MainAPI() {

    private data class HubSource(
        val id: String,
        val provider: MainAPI,
    )

    private data class HubRow(
        val id: String,
        val sourceId: String,
        val title: String,
        val data: String,
        /** When set, this row is a cross-source search instead of a category. */
        val query: String? = null,
    )

    private data class CachedRow(
        val savedAt: Long,
        val items: List<SearchResponse>,
        val hasNext: Boolean,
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

    /** Sources that actually have Indian/Desi material. */
    private val indianSourceIds = setOf("eporner", "xhamster", "mxporn")

    /**
     * Search results are shown source by source. xHamster and MxPorn go first
     * so their results always appear at the top, then the remaining sources.
     */
    private val searchPriority = listOf("xhamster", "mxporn")

    private fun searchRank(id: String): Int =
        searchPriority.indexOf(id).let { if (it < 0) searchPriority.size else it }

    private val rows = listOf(
        // First rows: the freshest and the most watched / best-liked content.
        HubRow("xhamster-new", "xhamster", "xHamster • Latest", "/newest"),
        HubRow("xhamster-viewed", "xhamster", "xHamster • Most Viewed", "/most-viewed"),
        HubRow("xhamster-best", "xhamster", "xHamster • Best Rated", "/best"),
        HubRow("mxporn-latest", "mxporn", "MxPorn • Latest", "/"),
        HubRow("eporner-recent", "eporner", "Eporner • Most Recent", "/"),
        HubRow("eporner-viewed", "eporner", "Eporner • Most Viewed", "/most-viewed/"),
        HubRow("eporner-top", "eporner", "Eporner • Top Rated", "/top-rated/"),

        // Indian / Desi across all sources, right after the trending rows.
        HubRow("indian-all", "*", "Indian • All Sources", "", query = "indian"),
        HubRow("desi-all", "*", "Desi • All Sources", "", query = "desi"),

        // xHamster categories, each sorted by the site's "best" ranking
        // (most watched / highest rated) so the top items are the popular ones.
        HubRow("xhamster-japanese", "xhamster", "xHamster • Japanese", "/categories/japanese/best"),
        HubRow("xhamster-indian", "xhamster", "xHamster • Indian", "/categories/indian/best"),
        HubRow("xhamster-desi", "xhamster", "xHamster • Desi", "/categories/desi/best"),
        HubRow("xhamster-bangladeshi", "xhamster", "xHamster • Bangladeshi", "/categories/bangladeshi/best"),
        HubRow("xhamster-pakistani", "xhamster", "xHamster • Pakistani", "/categories/pakistani/best"),
        HubRow("xhamster-bhabhi", "xhamster", "xHamster • Bhabhi", "/categories/bhabhi/best"),
        HubRow("xhamster-hindi", "xhamster", "xHamster • Hindi", "/categories/hindi/best"),
        HubRow("xhamster-tamil", "xhamster", "xHamster • Tamil", "/categories/tamil/best"),
        HubRow("xhamster-punjabi", "xhamster", "xHamster • Punjabi", "/categories/punjabi/best"),
        HubRow("xhamster-milf", "xhamster", "xHamster • MILF", "/categories/milf/best"),
        HubRow("xhamster-anal", "xhamster", "xHamster • Anal", "/categories/anal/best"),
        HubRow("xhamster-bigtits", "xhamster", "xHamster • Big Tits", "/categories/big-tits/best"),

        // MissAV / BestJavPorn / JavGuru.
        HubRow("missav-new", "missav", "MissAV • New", "/en/new"),
        HubRow("missav-release", "missav", "MissAV • Release", "/en/release"),
        HubRow("bestjavporn-latest", "bestjavporn", "BestJavPorn • Latest", "/"),
        HubRow("bestjavporn-uncensored", "bestjavporn", "BestJavPorn • Uncensored", "/v30/category/uncensored/"),
        HubRow("javguru-latest", "javguru", "JavGuru • Latest", "/"),

        // Eporner tags.
        HubRow("eporner-indian", "eporner", "Eporner • Indian", "/tag/indian/"),
        HubRow("eporner-milf", "eporner", "Eporner • MILF", "/tag/milf/"),
        HubRow("eporner-anal", "eporner", "Eporner • Anal", "/tag/anal/"),
        HubRow("eporner-4k", "eporner", "Eporner • 4K", "/tag/4k/"),
        HubRow("eporner-bigtits", "eporner", "Eporner • Big Tits", "/tag/big-tits/"),

        // MxPorn - Indian web-series categories.
        HubRow("mxporn-bhabhi", "mxporn", "MxPorn • Bhabhi", "/category/bhabhi/"),
        HubRow("mxporn-desi", "mxporn", "MxPorn • Desi Flix", "/category/desi-flix/"),
        HubRow("mxporn-prime", "mxporn", "MxPorn • Desi Prime", "/category/desi-prime/"),
    )

    private val rowsById = rows.associateBy { it.id }
    private val rowCache = ConcurrentHashMap<String, CachedRow>()

    /** xHamster has the most rows; cap concurrent page requests to avoid rate limits. */
    private val xhamsterLimiter = Semaphore(4)

    override var name = "MaxQ Hub"
    override var mainUrl = HUB_BASE
    override var lang = "en"
    override val hasMainPage = true
    override val hasQuickSearch = false
    override val supportedTypes = setOf(TvType.NSFW)
    override val searchTimeoutMs = 10_000L
    override val getMainPageTimeoutMs = HOME_TIMEOUT_MS + 2_000L

    override val mainPage = mainPageOf(
        *rows.map { it.id to it.title }.toTypedArray()
    )

    // ------------------------------------------------------------------- home

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        val row = rowsById[request.data]
            ?: return newHomePageResponse(request.name, emptyList(), false)

        val cacheKey = "${row.id}:$page"
        rowCache[cacheKey]?.takeIf { System.currentTimeMillis() - it.savedAt < ROW_CACHE_MS }
            ?.let { return newHomePageResponse(request.name, it.items, it.hasNext) }

        val (items, hasNext) = loadRow(row, page)
        rowCache[cacheKey] = CachedRow(System.currentTimeMillis(), items, hasNext)

        return newHomePageResponse(request.name, items, hasNext)
    }

    private suspend fun loadRow(row: HubRow, page: Int): Pair<List<SearchResponse>, Boolean> {
        if (row.query != null) {
            val items = searchSources(row.query, indianSourceIds)
            return items to false
        }

        val source = sourcesById[row.sourceId] ?: return emptyList<SearchResponse>() to false
        val response = runCatching {
            withTimeoutOrNull(HOME_TIMEOUT_MS) {
                val subRequest = MainPageRequest(
                    name = row.title,
                    data = row.data,
                    horizontalImages = false,
                )
                if (source.id == "xhamster") {
                    xhamsterLimiter.withPermit {
                        source.provider.getMainPage(page, subRequest)
                    }
                } else {
                    source.provider.getMainPage(page, subRequest)
                }
            }
        }.getOrNull()

        val items = response?.items
            ?.flatMap { it.list }
            ?.mapNotNull { wrapSearch(it, source) }
            ?.distinctBy { it.url }
            .orEmpty()

        return items to (response?.hasNext ?: false)
    }

    // ----------------------------------------------------------------- search

    override suspend fun search(query: String): List<SearchResponse> =
        searchSources(query, sources.map { it.id }.toSet())

    private suspend fun searchSources(query: String, ids: Set<String>): List<SearchResponse> =
        coroutineScope {
            sources.asSequence()
                .filter { it.id in ids }
                .sortedBy { searchRank(it.id) }
                .map { source ->
                    async(Dispatchers.IO) {
                        runCatching {
                            withTimeoutOrNull(SEARCH_TIMEOUT_MS) {
                                source.provider.search(query).orEmpty()
                            }
                        }.getOrNull()
                            .orEmpty()
                            .mapNotNull { wrapSearch(it, source) }
                    }
                }
                .toList()
                .awaitAll()
                .flatten()
                .distinctBy { it.url }
        }

    // ------------------------------------------------------------------- load

    override suspend fun load(url: String): LoadResponse? {
        val (source, originalUrl) = decodeInternal(url) ?: return null

        val response = runCatching {
            withTimeoutOrNull(LOAD_TIMEOUT_MS) { source.provider.load(originalUrl) }
        }.getOrNull() ?: return null

        if (response is MovieLoadResponse) {
            response.dataUrl = url
        }
        response.url = url
        response.uniqueUrl = url
        response.apiName = name
        response.posterUrl = Thumbnails.upgrade(response.posterUrl)
        response.backgroundPosterUrl = Thumbnails.upgrade(response.backgroundPosterUrl)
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
            withTimeoutOrNull(LINK_TIMEOUT_MS) {
                source.provider.loadLinks(
                    originalUrl,
                    isCasting,
                    subtitleCallback,
                ) { link -> collected.add(link) }
            }
        }

        val config = MaxQHubSettings.runtime()
        val selected = collected.asSequence()
            .filter { config.minQuality <= 0 || it.quality <= 0 || it.quality >= config.minQuality }
            .distinctBy { it.url }
            .sortedWith(
                compareByDescending<ExtractorLink> { it.quality }
                    .thenBy { if (it.type == ExtractorLinkType.M3U8) 1 else 0 }
            )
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
            this.posterUrl = Thumbnails.upgrade(item.posterUrl)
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
        return "$HUB_BASE/watch/$sourceId/$encoded"
    }

    private fun decodeInternal(value: String): Pair<HubSource, String>? {
        val prefix = "$HUB_BASE/watch/"
        if (!value.startsWith(prefix)) return null

        val rest = value.removePrefix(prefix)
        val slash = rest.indexOf('/')
        if (slash <= 0) return null

        val source = sourcesById[rest.substring(0, slash)] ?: return null
        val encoded = rest.substring(slash + 1)
        val url = runCatching {
            String(
                Base64.decode(encoded, Base64.URL_SAFE or Base64.NO_WRAP),
                Charsets.UTF_8,
            )
        }.getOrNull() ?: return null

        return source to url
    }

    private companion object {
        const val HUB_BASE = "https://maxq.hub"
        const val HOME_TIMEOUT_MS = 6_000L
        const val SEARCH_TIMEOUT_MS = 6_000L
        const val LOAD_TIMEOUT_MS = 10_000L
        const val LINK_TIMEOUT_MS = 15_000L
        const val ROW_CACHE_MS = 2 * 60 * 1000L
    }
}

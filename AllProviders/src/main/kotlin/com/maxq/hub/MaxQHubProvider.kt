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
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withTimeoutOrNull
import java.util.concurrent.ConcurrentHashMap

/**
 * The single provider the user sees.
 *
 * Every site is an internal delegate. Home has many rows, search fans out to
 * all sources in parallel, and load/loadLinks route the internal URL back to
 * the owning delegate. A failing source only produces an empty row/result
 * instead of breaking the whole screen.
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
        /** How many site pages to merge for one home page (more = more cards). */
        val pages: Int = 1,
        /** When set, fetch these sources and interleave their newest items. */
        val mixSourceIds: List<String>? = null,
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
        // Mixed newest: xHamster and MxPorn cards alternating on the first row.
        HubRow(
            "mixed-latest",
            "*",
            "Latest • xHamster + MxPorn",
            "",
            mixSourceIds = listOf("xhamster", "mxporn"),
            pages = 2,
        ),

        // First rows: the freshest and the most watched / best-liked content.
        HubRow("xhamster-new", "xhamster", "xHamster • Latest", "/newest", pages = 3),
        HubRow("xhamster-viewed", "xhamster", "xHamster • Most Viewed", "/most-viewed", pages = 3),
        HubRow("xhamster-best", "xhamster", "xHamster • Best Rated", "/best", pages = 3),
        HubRow("mxporn-latest", "mxporn", "MxPorn • Latest", "/", pages = 3),
        HubRow("eporner-recent", "eporner", "Eporner • Most Recent", "/"),
        HubRow("eporner-viewed", "eporner", "Eporner • Most Viewed", "/most-viewed/"),
        HubRow("eporner-top", "eporner", "Eporner • Top Rated", "/top-rated/"),

        // Indian / Desi across all sources.
        HubRow("indian-all", "*", "Indian • All Sources", "", query = "indian"),
        HubRow("desi-all", "*", "Desi • All Sources", "", query = "desi"),

        // xHamster categories, sorted by the site's "best" ranking.
        HubRow("xhamster-japanese", "xhamster", "xHamster • Japanese", "/categories/japanese/best", pages = 3),
        HubRow("xhamster-indian", "xhamster", "xHamster • Indian", "/categories/indian/best", pages = 3),
        HubRow("xhamster-desi", "xhamster", "xHamster • Desi", "/categories/desi/best", pages = 3),
        HubRow("xhamster-bangladeshi", "xhamster", "xHamster • Bangladeshi", "/categories/bangladeshi/best", pages = 3),
        HubRow("xhamster-pakistani", "xhamster", "xHamster • Pakistani", "/categories/pakistani/best", pages = 2),
        HubRow("xhamster-bhabhi", "xhamster", "xHamster • Bhabhi", "/categories/bhabhi/best", pages = 2),
        HubRow("xhamster-hindi", "xhamster", "xHamster • Hindi", "/categories/hindi/best", pages = 2),
        HubRow("xhamster-tamil", "xhamster", "xHamster • Tamil", "/categories/tamil/best", pages = 2),
        HubRow("xhamster-punjabi", "xhamster", "xHamster • Punjabi", "/categories/punjabi/best", pages = 2),
        HubRow("xhamster-milf", "xhamster", "xHamster • MILF", "/categories/milf/best", pages = 2),
        HubRow("xhamster-anal", "xhamster", "xHamster • Anal", "/categories/anal/best", pages = 2),
        HubRow("xhamster-bigtits", "xhamster", "xHamster • Big Tits", "/categories/big-tits/best", pages = 2),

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
    private val xhamsterLimiter = Semaphore(6)

    override var name = "MaxQ Hub"
    override var mainUrl = HUB_BASE
    // Same language tag as the other providers so the provider-language filter
    // does not hide the hub. (NSFW still needs to be enabled in settings.)
    override var lang = "hi"
    override val hasMainPage = true
    override val hasQuickSearch = false
    override val supportedTypes = setOf(TvType.NSFW)
    override val searchTimeoutMs = 12_000L
    override val getMainPageTimeoutMs = 20_000L
    override val loadLinksTimeoutMs = 40_000L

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
        row.query?.let { query ->
            return searchSources(query, indianSourceIds) to false
        }

        row.mixSourceIds?.let { mixIds ->
            val items = coroutineScope {
                mixIds.map { id ->
                    async(Dispatchers.IO) {
                        val source = sourcesById[id] ?: return@async emptyList()
                        fetchPages(source, mixPageData(id), page, row.title, row.pages)
                    }
                }.toList().awaitAll()
            }.let { interleave(it) }
            return items to false
        }

        val source = sourcesById[row.sourceId]
            ?: return emptyList<SearchResponse>() to false

        val items = fetchPages(source, row.data, page, row.title, row.pages)
        return items to (items.size >= MIN_ROW_ITEMS)
    }

    private fun mixPageData(sourceId: String): String = when (sourceId) {
        "xhamster" -> "/newest"
        "mxporn" -> "/"
        else -> "/"
    }

    /**
     * Merges [pages] consecutive site pages into one CloudStream page.
     * Page 1 -> site pages 1..pages, page 2 -> pages+1..2*pages, and so on.
     */
    private suspend fun fetchPages(
        source: HubSource,
        data: String,
        page: Int,
        title: String,
        pages: Int,
    ): List<SearchResponse> {
        val safePages = pages.coerceAtLeast(1)
        val first = (page - 1) * safePages + 1
        return coroutineScope {
            (first until first + safePages).map { sitePage ->
                async(Dispatchers.IO) {
                    fetchOnePage(source, data, sitePage, title)
                }
            }.toList().awaitAll()
                .flatten()
                .distinctBy { it.url }
        }
    }

    private suspend fun fetchOnePage(
        source: HubSource,
        data: String,
        sitePage: Int,
        title: String,
    ): List<SearchResponse> {
        val response = runCatching {
            withTimeoutOrNull(HOME_TIMEOUT_MS) {
                val request = MainPageRequest(
                    name = title,
                    data = data,
                    horizontalImages = false,
                )
                if (source.id == "xhamster") {
                    xhamsterLimiter.withPermit {
                        source.provider.getMainPage(sitePage, request)
                    }
                } else {
                    source.provider.getMainPage(sitePage, request)
                }
            }
        }.getOrNull() ?: return emptyList()

        return response.items
            .flatMap { it.list }
            .mapNotNull { wrapSearch(it, source) }
            .distinctBy { it.url }
    }

    private fun interleave(lists: List<List<SearchResponse>>): List<SearchResponse> {
        val result = mutableListOf<SearchResponse>()
        val longest = lists.maxOfOrNull { it.size } ?: 0
        for (index in 0 until longest) {
            lists.forEach { list ->
                list.getOrNull(index)?.let { result.add(it) }
            }
        }
        return result.distinctBy { it.url }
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
        response.type = TvType.NSFW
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

        val collected = java.util.Collections.synchronizedList(mutableListOf<ExtractorLink>())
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
        val all = collected.toList()
            .distinctBy { it.url }
            .sortedWith(
                compareByDescending<ExtractorLink> { it.quality }
                    .thenBy { if (it.type == ExtractorLinkType.M3U8) 1 else 0 }
            )

        // The quality floor is a preference, not a hard block. If a video only
        // exists below the floor (very common for older free xHamster clips),
        // fall back to the best available link instead of showing no sources.
        val aboveFloor = if (config.minQuality > 0) {
            all.filter { it.quality <= 0 || it.quality >= config.minQuality }
        } else {
            all
        }
        val selected = (aboveFloor.ifEmpty { all })
            .let { if (config.strictMax) it.take(1) else it }

        selected.forEach { link ->
            if (link.referer.isBlank()) link.referer = originalUrl
            callback(link)
        }
        return selected.isNotEmpty()
    }

    // --------------------------------------------------------------- internal

    private fun wrapSearch(item: SearchResponse, source: HubSource): SearchResponse {
        val internal = encodeInternal(source.id, item.url)
        return newMovieSearchResponse(
            name = item.name,
            url = internal,
            type = TvType.NSFW,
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
        const val HOME_TIMEOUT_MS = 10_000L
        const val SEARCH_TIMEOUT_MS = 8_000L
        const val LOAD_TIMEOUT_MS = 15_000L
        const val LINK_TIMEOUT_MS = 30_000L
        const val ROW_CACHE_MS = 2 * 60 * 1000L
        const val MIN_ROW_ITEMS = 10
    }
}

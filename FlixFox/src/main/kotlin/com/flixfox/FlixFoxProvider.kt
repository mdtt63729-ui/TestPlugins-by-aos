package com.flixfox

import com.allinone.PosterQuality
import android.util.Base64
import com.lagradost.cloudstream3.Actor
import com.lagradost.cloudstream3.ActorData
import com.lagradost.cloudstream3.Episode
import com.lagradost.cloudstream3.HomePageList
import com.lagradost.cloudstream3.HomePageResponse
import com.lagradost.cloudstream3.LoadResponse
import com.lagradost.cloudstream3.MainAPI
import com.lagradost.cloudstream3.MainPageRequest
import com.lagradost.cloudstream3.Score
import com.lagradost.cloudstream3.SearchResponse
import com.lagradost.cloudstream3.SubtitleFile
import com.lagradost.cloudstream3.TvType
import com.lagradost.cloudstream3.app
import com.lagradost.cloudstream3.mainPageOf
import com.lagradost.cloudstream3.newEpisode
import com.lagradost.cloudstream3.newHomePageResponse
import com.lagradost.cloudstream3.newMovieLoadResponse
import com.lagradost.cloudstream3.newMovieSearchResponse
import com.lagradost.cloudstream3.newSubtitleFile
import com.lagradost.cloudstream3.newTvSeriesLoadResponse
import com.lagradost.cloudstream3.utils.ExtractorLink
import com.lagradost.cloudstream3.utils.ExtractorLinkType
import com.lagradost.cloudstream3.utils.newExtractorLink
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import javax.crypto.Cipher
import javax.crypto.spec.IvParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * FlixFox (com.tenacious.flixfox) provider.
 *
 * Castle / Daqiandy template:
 *   base       https://api.fxmox.com   (backup https://api.humzm.com)
 *   security   GET  /v0.1/system/getSecurityKey/1
 *              -> {"data":"ZkpBVG0qa2dmSg=="}
 *   AES key/IV = base64decode(data) + "T!BgJB"
 *   response   base64 AES-CBC(PKCS5), plaintext may carry trailing padding
 *
 *   home       GET  /film-api/v2.0.0/movie/getSearchRank                 (trending)
 *              GET  /film-api/v1.7.0/movie/getByPremium                 (paged)
 *              GET  /film-api/v1.8.7/category/getShortShowContent       (paged)
 *              GET  /film-api/v1.1.0/movie/getMovieBySearchCondition    (paged catalog)
 *              GET  /film-api/v1.9.7/movie/getMovieTypeTagRank          (tag rows)
 *   search     GET  /film-api/v2.1.2/movie/searchByKeyword               (paged)
 *   detail     GET  /film-api/v2.1.2/movie?movieId=                      (seasons + episodes)
 *   episodes   GET  /film-api/v1.8.7/movie/getEpisodes?movieId=          (fallback)
 *   stream     POST /film-api/v2.0.7/movie/getVideo2
 *              body { movieId, episodeId, resolution, mode, androidVersion,
 *                     isNewUser, appMarket, woolUser, packageName, clientType,
 *                     apkSignKey }
 *              resolution: 1=480p, 2=720p, 3=1080p, 4=2160p
 *
 * Free titles return 480/720. 1080p/4K are server-gated (`permissionDenied`)
 * unless the account has the entitlement; VIP-only titles come back as
 * `isPreview` and are skipped so users never get a 2-minute preview pretending
 * to be the movie.
 */
class FlixFoxProvider : MainAPI() {

    companion object {
        private val HOSTS = listOf(
            "https://api.fxmox.com",
            "https://api.humzm.com",
        )

        private const val PKG = "com.tenacious.flixfox"
        private const val VERSION = "2.1.4"
        private const val CHANNEL = "googleplay"
        private const val DEVICE = "7f3c9a2b5d8e4f10a6c1b9d2e3f40758"
        private const val SIGN = "711C0EFB78E89D8399A7CD3CD1EC81AEA8D2FB57"
        private const val UA = "okhttp/4.12.0"
        private const val FALLBACK_SECURITY_KEY = "ZkpBVG0qa2dmSg=="
        private const val KEY_SUFFIX = "T!BgJB"

        private val LINK_HEADERS = mapOf(
            "User-Agent" to
                "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36",
        )

        /**
         * One shelf from the app's own catalogue (`getMovieTypeTagRank`).
         * Unlike the international/dubbed feed these shelves carry the real
         * Indian originals and include `countries`.
         *
         * `rowTitle` non-null means the shelf is also rendered as its own row
         * on the home page (exactly like the real app). Every shelf is used to
         * build the content pool.
         */
        private data class Shelf(
            val movieType: Int,
            val tagId: Long? = null,
            val rowTitle: String? = null,
        )

        private val SHELVES = listOf(
            Shelf(2, rowTitle = "🔥 Top Movies"),
            Shelf(1, rowTitle = "📺 Top Web Series"),
            Shelf(2, 1003L, "💥 Action"),
            Shelf(2, 1006L, "😂 Comedy"),
            Shelf(2, 1007L, "❤️ Romance"),
            Shelf(2, 5820275802491904L, "👻 Horror"),
            Shelf(4, 1004L, "📱 Short Dramas"),
            Shelf(5, 1008L, "🧸 Cartoons"),
        )

        private const val CACHE_MS = 15 * 60 * 1000L
        private const val CATALOG = "/film-api/v1.1.0/movie/getMovieBySearchCondition"
        private const val PREMIUM = "/film-api/v1.7.0/movie/getByPremium"
        private const val SHORT_SHOWS = "/film-api/v1.8.7/category/getShortShowContent"
        private const val TRENDING = "/film-api/v2.0.0/movie/getSearchRank"

        @Volatile
        private var aesKeyCache: ByteArray? = null
    }

    override var name = "FlixFox"
    override var mainUrl = "https://api.fxmox.com"
    // Indian catalogue. Must match the other providers' language tag, otherwise
    // CloudStream's provider-language filter hides it from the provider list.
    override var lang = "hi"
    override val hasMainPage = true
    override val hasDownloadSupport = true
    override val supportedTypes = setOf(TvType.Movie, TvType.TvSeries, TvType.Anime)

    // Home rows: Trending first, Hindi next, Bengali at the very bottom.
    // Every row is filtered to content whose `languages` list contains Hindi
    // or Bengali, so English/other-language titles never reach the home feed.
    override val mainPage = mainPageOf(
        "home" to "Home",
        "trending" to "🔥 Trending",
        "upcoming" to "Upcoming • India",
        "hindi" to "Hindi",
        "cartoons" to "Cartoons",
        "others" to "Others",
        "bengali" to "Bengali",
    )

    // ------------------------------------------------------------- transport

    private fun headers(): Map<String, String> = mapOf(
        "User-Agent" to UA,
        "Accept" to "application/json",
        "version" to VERSION,
        "clientType" to "1",
        "deviceId" to DEVICE,
        "guid" to DEVICE,
        "channel" to CHANNEL,
        "timestamp" to System.currentTimeMillis().toString(),
        "nonce" to (100000..999999).random().toString(),
    )

    private fun commonQuery(withMode: Boolean): String =
        "clientType=1&packageName=$PKG&lang=en-US&channel=$CHANNEL" +
            if (withMode) "&mode=1" else ""

    private suspend fun aesKey(): ByteArray {
        aesKeyCache?.let { return it }
        val securityKey = runCatching {
            app.get(
                "${HOSTS.first()}/v0.1/system/getSecurityKey/1" +
                    "?clientType=1&packageName=$PKG&lang=en-US&channel=$CHANNEL",
                headers = mapOf("User-Agent" to UA, "Accept" to "application/json"),
            ).body?.string()
        }.getOrNull()

        val encoded = runCatching {
            JSONObject(securityKey ?: "").optString("data")
        }.getOrNull()?.takeIf { it.isNotBlank() } ?: FALLBACK_SECURITY_KEY

        val candidate = runCatching {
            Base64.decode(encoded, Base64.DEFAULT) + KEY_SUFFIX.toByteArray(Charsets.UTF_8)
        }.getOrNull()

        val key = if (candidate != null && candidate.size == 16) {
            candidate
        } else {
            Base64.decode(FALLBACK_SECURITY_KEY, Base64.DEFAULT) +
                KEY_SUFFIX.toByteArray(Charsets.UTF_8)
        }
        aesKeyCache = key
        return key
    }

    /** Returns the decrypted JSON payload (object or array) or null. */
    private fun decryptPayload(body: String, key: ByteArray): String? = runCatching {
        val compact = body.filterNot { it.isWhitespace() }
        val raw = Base64.decode(compact, Base64.DEFAULT)
        val cipher = Cipher.getInstance("AES/CBC/PKCS5Padding")
        cipher.init(
            Cipher.DECRYPT_MODE,
            SecretKeySpec(key, "AES"),
            IvParameterSpec(key),
        )
        val text = String(cipher.doFinal(raw), Charsets.UTF_8)
        // The server pads the plaintext with spaces/tabs; keep only the JSON.
        val starts = listOf(text.indexOf('{'), text.indexOf('[')).filter { it >= 0 }
        val start = starts.minOrNull() ?: return@runCatching null
        val ends = listOf(text.lastIndexOf('}'), text.lastIndexOf(']')).filter { it >= start }
        val end = ends.maxOrNull() ?: return@runCatching null
        text.substring(start, end + 1)
    }.getOrNull()

    private suspend fun fetch(
        path: String,
        extra: String = "",
        useMode: Boolean = true,
        postBody: String? = null,
    ): String? {
        val key = aesKey()
        for (host in HOSTS) {
            val url = buildString {
                append(host)
                append(path)
                append('?')
                append(commonQuery(useMode))
                if (extra.isNotEmpty()) {
                    append('&')
                    append(extra)
                }
            }
            val response = runCatching {
                if (postBody != null) {
                    app.post(
                        url,
                        headers = headers(),
                        requestBody = postBody.toRequestBody(
                            "application/json; charset=utf-8".toMediaType(),
                        ),
                    )
                } else {
                    app.get(url, headers = headers())
                }
            }.getOrNull() ?: continue

            if (response.code == 200) {
                val text = response.body?.string() ?: continue
                decryptPayload(text, key)?.let { return it }
            }
        }
        return null
    }

    private suspend fun fetchObject(
        path: String,
        extra: String = "",
        useMode: Boolean = true,
    ): JSONObject? = runCatching { JSONObject(fetch(path, extra, useMode) ?: "") }.getOrNull()

    private suspend fun fetchArray(
        path: String,
        extra: String = "",
        useMode: Boolean = true,
    ): JSONArray? = runCatching { JSONArray(fetch(path, extra, useMode) ?: "") }.getOrNull()

    private suspend fun fetchData(
        path: String,
        extra: String = "",
        useMode: Boolean = true,
    ): JSONObject? = fetchObject(path, extra, useMode)?.optJSONObject("data")

    // --------------------------------------------------------------- helpers

    private fun JSONArray?.objects(): List<JSONObject> {
        val array = this ?: return emptyList()
        return (0 until array.length()).mapNotNull { array.optJSONObject(it) }
    }

    private fun JSONObject.arr(name: String): List<JSONObject> =
        optJSONArray(name).objects()

    private fun bestPoster(json: JSONObject): String? {
        val candidates = listOf(
            json.optString("coverVerticalImage"),
            json.optString("coverHorizontalImage"),
            json.optString("coverImage"),
        )
        return PosterQuality.upgrade(candidates.firstOrNull { it.startsWith("http") })
    }

    private fun JSONObject.toSearchResponse(): SearchResponse? {
        val id = optString("id").ifBlank { optString("redirectId") }
            .takeIf { it.isNotBlank() } ?: return null
        val title = optString("title").trim().takeIf { it.isNotBlank() } ?: return null
        val type = if (optInt("movieType", 2) == 2) TvType.Movie else TvType.TvSeries
        return newMovieSearchResponse(title, id, type) {
            posterUrl = bestPoster(this@toSearchResponse)
            val rating = optDouble("score", 0.0)
            if (rating.isFinite() && rating > 0.0) {
                score = Score.from10(rating)
            }
        }
    }

    private fun yearOf(millis: Long): Int? {
        if (millis <= 0L) return null
        return runCatching {
            SimpleDateFormat("yyyy", Locale.US).format(Date(millis)).toIntOrNull()
        }.getOrNull()
    }

    private fun durationMinutes(seconds: Long): Int? {
        if (seconds <= 0L) return null
        val minutes = (seconds / 60L).toInt()
        return minutes.takeIf { it > 0 }
    }

    // ----------------------------------------------------------------- pages

    private suspend fun shelfItems(shelf: Shelf): List<JSONObject> = runCatching {
        fetchData(
            "/film-api/v1.9.7/movie/getMovieTypeTagRank",
            "movieType=${shelf.movieType}" +
                (shelf.tagId?.let { "&tagId=$it" } ?: "") +
                "&page=1&size=20",
        )?.arr("tagRanks") ?: emptyList()
    }.getOrDefault(emptyList())

    /** One page of the paged catalogue (19k+ titles). */
    private suspend fun catalogPage(page: Int, size: Int = 100): List<JSONObject> = runCatching {
        fetchData(CATALOG, "page=$page&size=$size")?.arr("rows") ?: emptyList()
    }.getOrDefault(emptyList())

    private suspend fun pagedRows(path: String, extra: String): List<JSONObject> = runCatching {
        fetchData(path, extra)?.arr("rows") ?: emptyList()
    }.getOrDefault(emptyList())

    private fun filterPool(all: List<JSONObject>): List<JSONObject> =
        all.filter { it.isHindiBengali() }
            .filter { !it.isBangladeshi() }
            .filter { it.sid().isNotBlank() }
            .sortedByDescending { it.isIndian() }
            .distinctBy { it.sid() }

    /** Everything the home screen needs, fetched once and shared by all tabs. */
    private data class HomeData(
        val shelves: List<Pair<Shelf, List<JSONObject>>>,
        val pool: List<JSONObject>,
        val trending: List<JSONObject>,
        val fetchedAt: Long,
    )

    private suspend fun buildHome(): HomeData = coroutineScope {
        val shelfTask = SHELVES.map { shelf -> async { shelf to shelfItems(shelf) } }
        val catalogTask = async { catalogPage(1, 100) }
        val premiumTask = async { pagedRows(PREMIUM, "page=1&size=50") }
        val shortTask = async { pagedRows(SHORT_SHOWS, "page=1&size=50") }
        val trendingTask = async {
            runCatching {
                fetchObject(TRENDING, "page=1&perPage=20")
                    ?.optJSONArray("data")
                    ?.objects()
                    ?: emptyList()
            }.getOrDefault(emptyList())
        }

        val shelved = shelfTask.awaitAll()
        val trending = trendingTask.await()
        val all = shelved.flatMap { it.second } + catalogTask.await() +
            premiumTask.await() + shortTask.await() + trending
        HomeData(shelved, filterPool(all), filterPool(trending), System.currentTimeMillis())
    }

    @Volatile
    private var homeCache: HomeData? = null
    private val homeLock = Mutex()

    /**
     * Cached home data. CloudStream calls `getMainPage` once per tab in
     * parallel when the home screen opens, so without this one screen refresh
     * would fire dozens of requests and hit the API rate limit.
     */
    private suspend fun homeData(): HomeData {
        homeCache?.let {
            if (System.currentTimeMillis() - it.fetchedAt < CACHE_MS) return it
        }
        return homeLock.withLock {
            homeCache?.let {
                if (System.currentTimeMillis() - it.fetchedAt < CACHE_MS) return@withLock it
            }
            buildHome().also { homeCache = it }
        }
    }

    /** Pool for the requested page: cached page 1, paged catalogue afterwards. */
    private suspend fun pagePool(page: Int): List<JSONObject> =
        if (page <= 1) homeData().pool
        else filterPool(catalogPage(page * 2 - 1, 50) + catalogPage(page * 2, 50))


    // ----------------------------------------------------- language helpers

    private fun JSONObject.langs(): List<String> =
        optJSONArray("languages")?.let { arr ->
            (0 until arr.length())
                .mapNotNull { i -> arr.optString(i).takeIf { it.isNotBlank() } }
        } ?: emptyList()

    private fun JSONObject.hasLang(lang: String): Boolean =
        langs().any { it.equals(lang, true) }

    private fun JSONObject.isHindiBengali(): Boolean =
        hasLang("Hindi") || hasLang("Bengali")

    private fun JSONObject.countryList(): List<String> =
        optJSONArray("countries")?.let { arr ->
            (0 until arr.length())
                .mapNotNull { i -> arr.optString(i).takeIf { it.isNotBlank() } }
        } ?: emptyList()

    /** True for titles the API marks as produced in India. */
    private fun JSONObject.isIndian(): Boolean =
        countryList().any { it.equals("India", true) }

    /** Home must stay Indian: Bangladesh productions are dropped outright. */
    private fun JSONObject.isBangladeshi(): Boolean =
        countryList().any { it.equals("Bangladesh", true) }

    private fun JSONObject.publishTime(): Long = optLong("publishTime", 0L)

    /** Hours until the next episode, when the app shows a countdown badge. */
    private fun JSONObject.countdownHours(): Int =
        maxOf(optInt("countdownHour", 0), optInt("countdownHourNew", 0))

    /**
     * The app's "Upcoming" shelf: titles with a running new-episode countdown
     * or a release date that is still in the future.
     */
    private fun List<JSONObject>.upcoming(): List<JSONObject> {
        val now = System.currentTimeMillis()
        return filter { it.countdownHours() > 0 || it.publishTime() > now }
            .sortedWith(
                compareByDescending<JSONObject> { it.countdownHours() }
                    .thenByDescending { it.publishTime() },
            )
    }

    private fun JSONObject.isCartoon(): Boolean {
        if (optInt("movieType", 0) == 5) return true
        val tags = optJSONArray("tags") ?: return false
        return (0 until tags.length()).any { i ->
            val t = tags.optString(i).lowercase()
            t.contains("anim") || t.contains("cartoon")
        }
    }

    private fun JSONObject.sid(): String =
        optString("id").ifBlank { optString("redirectId") }

    private fun List<JSONObject>.responses(): List<SearchResponse> =
        mapNotNull { it.toSearchResponse() }

    // ----------------------------------------------------------------- pages

    /**
     * Page 1 mirrors the real app: one row per shelf plus Upcoming. Later pages
     * stream the paged catalogue so the user can keep scrolling forever.
     */
    private suspend fun homePage(page: Int): HomePageResponse {
        val out = mutableListOf<HomePageList>()
        if (page <= 1) {
            val data = homeData()
            val pool = data.pool.filter { !it.isBangladeshi() }
            val hindiPool = pool.filter { it.hasLang("Hindi") }
            val bengaliOnly = pool.filter { !it.hasLang("Hindi") && it.hasLang("Bengali") }

            data.trending.filter { it.hasLang("Hindi") }.responses().takeIf { it.isNotEmpty() }
                ?.let { out += HomePageList("🔥 Trending", it) }
            upcomingShelf(hindiPool).responses().takeIf { it.isNotEmpty() }
                ?.let { out += HomePageList("⏳ Upcoming • India", it) }
            data.shelves.forEach { (shelf, items) ->
                val title = shelf.rowTitle ?: return@forEach
                val list = items.filter { !it.isBangladeshi() && it.hasLang("Hindi") }.responses()
                if (list.isNotEmpty()) out += HomePageList(title, list)
            }
            bengaliOnly.responses().takeIf { it.isNotEmpty() }
                ?.let { out += HomePageList("Bengali", it) }
            return newHomePageResponse(out, true)
        }

        val pool = pagePool(page)
        val hindi = pool.filter { it.hasLang("Hindi") }
        val bengaliOnly = pool.filter { !it.hasLang("Hindi") && it.hasLang("Bengali") }
        val cartoons = hindi.filter { it.isCartoon() }
        val cartoonIds = cartoons.map { it.sid() }.toSet()
        hindi.filter { it.sid() !in cartoonIds }.responses().takeIf { it.isNotEmpty() }
            ?.let { out += HomePageList("🎬 Hindi", it) }
        cartoons.responses().takeIf { it.isNotEmpty() }
            ?.let { out += HomePageList("🧸 Cartoons", it) }
        bengaliOnly.responses().takeIf { it.isNotEmpty() }
            ?.let { out += HomePageList("Bengali", it) }
        return newHomePageResponse(out, pool.isNotEmpty())
    }

    private suspend fun trendingPage(page: Int): HomePageResponse {
        val items = runCatching {
            fetchObject(TRENDING, "page=$page&perPage=20")
                ?.optJSONArray("data")
                ?.objects()
                ?: emptyList()
        }.getOrDefault(emptyList())
            .filter { it.isHindiBengali() && !it.isBangladeshi() }
            .sortedByDescending { it.hasLang("Hindi") }
        return newHomePageResponse("🔥 Trending", items.responses(), items.isNotEmpty())
    }

    /**
     * The "Upcoming" row content. Countdown titles come first; when the API has
     * no countdown/future data the row is topped up with the freshest Indian
     * releases so it never renders empty.
     */
    private fun upcomingShelf(pool: List<JSONObject>): List<JSONObject> {
        val upcoming = pool.upcoming()
        val shelf = if (upcoming.size >= 4) {
            upcoming
        } else {
            (upcoming + pool.sortedByDescending { it.publishTime() }).distinctBy { it.sid() }
        }
        return shelf.take(20)
    }

    private suspend fun upcomingPage(page: Int): HomePageResponse {
        if (page > 1) return newHomePageResponse("Upcoming • India", emptyList(), false)
        val items = upcomingShelf(pagePool(1)).responses()
        return newHomePageResponse("Upcoming • India", items, items.isNotEmpty())
    }

    private suspend fun languagePage(label: String, page: Int): HomePageResponse {
        val items = pagePool(page).filter { it.hasLang(label) }.responses()
        return newHomePageResponse(label, items, items.isNotEmpty())
    }

    private suspend fun cartoonPage(page: Int): HomePageResponse {
        val items = pagePool(page).filter { it.isCartoon() }.responses()
        return newHomePageResponse("Cartoons", items, items.isNotEmpty())
    }

    private suspend fun otherPage(page: Int): HomePageResponse {
        val items = pagePool(page).responses()
        return newHomePageResponse("Others", items, items.isNotEmpty())
    }

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse =
        runCatching {
            when (request.data) {
                "trending" -> trendingPage(page)
                "upcoming" -> upcomingPage(page)
                "hindi" -> languagePage("Hindi", page)
                "bengali" -> languagePage("Bengali", page)
                "cartoons" -> cartoonPage(page)
                "others" -> otherPage(page)
                else -> homePage(page)
            }
        }.getOrElse {
            newHomePageResponse(request.data, emptyList(), false)
        }

    override suspend fun search(query: String): List<SearchResponse> {
        val encoded = URLEncoder.encode(query, "UTF-8")
        val data = fetchData(
            "/film-api/v2.1.2/movie/searchByKeyword",
            "keyword=$encoded&page=1&size=20",
        ) ?: return emptyList()
        return data.arr("rows").mapNotNull { it.toSearchResponse() }
    }

    // ------------------------------------------------------------------ load

    private data class Detail(
        val id: String,
        val json: JSONObject,
        val title: String,
        val poster: String?,
        /** Landscape 1280x720+ art used by the app for the detail header. */
        val backdrop: String?,
        val plot: String?,
        val year: Int?,
        val tags: List<String>,
        val score: Score?,
        val actors: List<ActorData>,
    )

    private fun parseDetail(id: String, json: JSONObject): Detail? {
        val title = json.optString("title").trim().ifBlank { return null }
        val tags = json.optJSONArray("tags")?.let { array ->
            (0 until array.length()).mapNotNull { index ->
                array.optString(index).takeIf { it.isNotBlank() }
            }
        } ?: emptyList()
        val actors = json.arr("actors").mapNotNull { actor ->
            val person = actor.optString("name").trim().takeIf { it.isNotBlank() }
                ?: return@mapNotNull null
            ActorData(
                Actor(
                    person,
                    actor.optString("avatar").takeIf { it.startsWith("http") },
                ),
            )
        }.distinctBy { it.actor.name }
        val rating = json.optDouble("score", 0.0)
        val backdrop = PosterQuality.upgrade(
            json.optString("coverHorizontalImage").takeIf { it.startsWith("http") },
        )
        return Detail(
            id = id,
            json = json,
            title = title,
            poster = bestPoster(json),
            backdrop = backdrop,
            plot = json.optString("briefIntroduction").takeIf { it.isNotBlank() },
            year = yearOf(json.optLong("publishTime", 0L)),
            tags = tags,
            score = if (rating.isFinite() && rating > 0.0) Score.from10(rating) else null,
            actors = actors,
        )
    }

    private fun seasonEpisodes(
        detail: Detail,
        episodes: List<JSONObject>,
        seasonNumber: Int,
    ): List<Episode> = episodes.mapIndexedNotNull { index, ep ->
        val epId = ep.optString("id").takeIf { it.isNotBlank() } ?: return@mapIndexedNotNull null
        val number = ep.optInt("number", index + 1)
        newEpisode("${detail.id}|$epId|$seasonNumber|$number") {
            this.season = seasonNumber
            this.episode = number
            this.name = ep.optString("title").trim().ifBlank { "Episode $number" }
            this.posterUrl = PosterQuality.upgrade(
                ep.optString("coverImage").takeIf { it.startsWith("http") },
            )
        }
    }

    private suspend fun seasonDetail(movieId: String): JSONObject? =
        fetchData("/film-api/v2.1.2/movie", "movieId=$movieId")

    override suspend fun load(url: String): LoadResponse? {
        val id = Regex("""\d{10,}""").find(url)?.value ?: return null
        val json = seasonDetail(id) ?: return null
        val detail = parseDetail(id, json) ?: return null

        val episodeObjects = detail.json.arr("episodes")
        val seasonObjects = detail.json.arr("seasons")
        val isSeries = detail.json.optInt("movieType", 2) != 2 || seasonObjects.isNotEmpty()

        suspend fun movieResponse(): LoadResponse? {
            val epId = episodeObjects
                .firstOrNull { (it.optJSONArray("videos")?.length() ?: 0) > 0 }
                ?.optString("id")
                ?.takeIf { it.isNotBlank() }
                ?: episodeObjects.firstOrNull()?.optString("id")
                ?: "0"
            val duration = durationMinutes(episodeObjects.firstOrNull()?.optLong("duration", 0L) ?: 0L)
            return newMovieLoadResponse(
                detail.title,
                id,
                TvType.Movie,
                "$id|$epId|0|0",
            ) {
                posterUrl = detail.poster
                backgroundPosterUrl = detail.backdrop ?: detail.poster
                plot = detail.plot
                year = detail.year
                tags = detail.tags
                score = detail.score
                actors = detail.actors
                this.duration = duration
            }
        }

        if (!isSeries) return movieResponse()

        val episodes = mutableListOf<Episode>()
        if (seasonObjects.isNotEmpty()) {
            val ordered = seasonObjects.sortedBy { it.optInt("number", 1) }.take(60)
            for (chunk in ordered.chunked(4)) {
                coroutineScope {
                    val results = chunk.map { season ->
                        async {
                            val seasonId = season.optString("movieId")
                                .takeIf { it.isNotBlank() } ?: return@async emptyList()
                            val number = season.optInt("number", 1)
                            val seasonJson = seasonDetail(seasonId) ?: return@async emptyList()
                            val seasonInfo = parseDetail(seasonId, seasonJson)
                                ?: return@async emptyList()
                            seasonEpisodes(seasonInfo, seasonJson.arr("episodes"), number)
                        }
                    }.awaitAll()
                    results.forEach { episodes += it }
                }
            }
        }

        // Current-season detail is always present even when the `seasons`
        // lookup is empty or a season detail request failed.
        if (episodes.isEmpty()) {
            val currentSeason = detail.json.optInt("seasonNumber", 1).coerceAtLeast(1)
            episodes += seasonEpisodes(detail, episodeObjects, currentSeason)
        }

        if (episodes.isEmpty()) return movieResponse()

        return newTvSeriesLoadResponse(
            detail.title,
            id,
            TvType.TvSeries,
            episodes,
        ) {
            posterUrl = detail.poster
            backgroundPosterUrl = detail.backdrop ?: detail.poster
            plot = detail.plot
            year = detail.year
            tags = detail.tags
            score = detail.score
            actors = detail.actors
        }
    }

    // -------------------------------------------------------------- playback

    private suspend fun fetchVideo(movieId: String, episodeId: String, resolution: Int): JSONObject? {
        val body = JSONObject()
            .put("movieId", movieId)
            .put("episodeId", episodeId)
            .put("resolution", resolution.toString())
            .put("mode", "1")
            .put("androidVersion", "13")
            .put("isNewUser", "false")
            .put("appMarket", "Google")
            .put("woolUser", "false")
            .put("packageName", PKG)
            .put("clientType", "1")
            .put("apkSignKey", SIGN)
            .toString()

        val text = fetch(
            "/film-api/v2.0.7/movie/getVideo2",
            useMode = false,
            postBody = body,
        ) ?: return null
        return runCatching { JSONObject(text).optJSONObject("data") }.getOrNull()
    }

    private fun qualityOf(url: String, resolution: Int): Int {
        Regex("""/(\d{3,4})/""").find(url)?.groupValues?.getOrNull(1)?.toIntOrNull()
            ?.takeIf { it in 144..4320 }
            ?.let { return it }
        return when (resolution) {
            1 -> 480
            2 -> 720
            3 -> 1080
            4 -> 2160
            else -> 0
        }
    }

    override suspend fun loadLinks(
        data: String,
        isCasting: Boolean,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit,
    ): Boolean {
        val parts = data.split("|")
        val movieId = parts.getOrNull(0)?.takeIf { it.isNotBlank() } ?: return false
        val episodeId = parts.getOrNull(1)?.takeIf { it.isNotBlank() } ?: "0"

        val links = mutableListOf<ExtractorLink>()
        val subtitles = mutableListOf<SubtitleFile>()
        val seenLinks = mutableSetOf<String>()
        val seenSubs = mutableSetOf<String>()

        coroutineScope {
            val jobs = listOf(1, 2, 3, 4).map { resolution ->
                async { resolution to fetchVideo(movieId, episodeId, resolution) }
            }
            for (job in jobs) {
                val (resolution, video) = job.await()
                if (video == null) continue
                // Preview-only responses are the VIP paywall: a 2 minute teaser.
                if (video.optBoolean("isPreview", false)) continue

                val url = video.optString("videoUrl")
                if (url.startsWith("http") && seenLinks.add(url)) {
                    val quality = qualityOf(url, resolution)
                    links += newExtractorLink(
                        source = name,
                        name = "$name ${quality}p",
                        url = url,
                        type = ExtractorLinkType.M3U8,
                    ) {
                        this.quality = quality
                        this.headers = LINK_HEADERS
                    }
                }

                video.optJSONArray("subtitles").objects().forEach { subtitle ->
                    val subUrl = subtitle.optString("url")
                    if (subUrl.startsWith("http") && seenSubs.add(subUrl)) {
                        val label = subtitle.optString("title")
                            .ifBlank { subtitle.optString("abbreviate") }
                            .ifBlank { "Unknown" }
                        subtitles += newSubtitleFile(label, subUrl)
                    }
                }
            }
        }

        links.forEach(callback)
        subtitles.forEach(subtitleCallback)
        return links.isNotEmpty()
    }
}

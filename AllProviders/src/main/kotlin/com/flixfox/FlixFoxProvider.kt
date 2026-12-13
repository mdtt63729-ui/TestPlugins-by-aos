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

        private data class TagRow(val title: String, val tagId: String, val movieType: Int)

        private val TAG_ROWS = listOf(
            TagRow("🔥 Action Movies", "1003", 2),
            TagRow("😂 Comedy Movies", "1006", 2),
            TagRow("💥 Thriller Movies", "1005", 2),
            TagRow("❤️ Romance Movies", "1007", 2),
            TagRow("🚀 Sci-Fi Movies", "1001", 2),
            TagRow("👻 Horror Movies", "5820275802491904", 2),
            TagRow("🕵️ Crime Movies", "1011", 2),
            TagRow("🎨 Animation", "8702164779707392", 2),
            TagRow("📺 TV Shows", "1004", 1),
            TagRow("🍿 Anime", "1004", 5),
            TagRow("🎤 Reality Shows", "1004", 3),
            TagRow("📱 Short Dramas", "1004", 4),
        )

        @Volatile
        private var aesKeyCache: ByteArray? = null
    }

    override var name = "FlixFox"
    override var mainUrl = "https://api.fxmox.com"
    override var lang = "en"
    override val hasMainPage = true
    override val hasDownloadSupport = true
    override val supportedTypes = setOf(TvType.Movie, TvType.TvSeries, TvType.Anime)

    // Home rows: Hindi -> Bengali -> Cartoons -> Others.
    // Every row is filtered to content whose `languages` list contains Hindi
    // or Bengali, so English/other-language titles never reach the home feed.
    override val mainPage = mainPageOf(
        "home" to "Home",
        "hindi" to "Hindi",
        "bengali" to "Bengali",
        "cartoons" to "Cartoons",
        "others" to "Others",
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

    private suspend fun trending(): List<SearchResponse> =
        fetchObject("/film-api/v2.0.0/movie/getSearchRank", "page=1&perPage=20")
            ?.optJSONArray("data")
            ?.objects()
            ?.mapNotNull { it.toSearchResponse() }
            ?: emptyList()

    private suspend fun listRows(path: String, page: Int): List<SearchResponse> {
        val data = fetchData(path, "page=$page&size=20") ?: return emptyList()
        return data.arr("rows").mapNotNull { it.toSearchResponse() }
    }

    // ----------------------------------------------------------------- pages

    private suspend fun tagRows(): List<HomePageList> = coroutineScope {
        TAG_ROWS.map { tag ->
            async {
                val data = fetchData(
                    "/film-api/v1.9.7/movie/getMovieTypeTagRank",
                    "movieType=${tag.movieType}&tagId=${tag.tagId}&page=1&size=10",
                )
                val items = data?.arr("tagRanks")?.mapNotNull { it.toSearchResponse() }
                    ?: emptyList()
                if (items.isNotEmpty()) HomePageList(tag.title, items) else null
            }
        }.awaitAll().filterNotNull()
    }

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

    /**
     * Pool for one home page: trending + anime (page 1 only), catalog, premium
     * and short dramas, all filtered to Hindi/Bengali audio.
     */
    private suspend fun homePool(page: Int): List<JSONObject> = coroutineScope {
        val catalog = async {
            fetchData("/film-api/v1.1.0/movie/getMovieBySearchCondition", "page=$page&size=20")
                ?.arr("rows") ?: emptyList()
        }
        val premium = async {
            fetchData("/film-api/v1.7.0/movie/getByPremium", "page=$page&size=20")
                ?.arr("rows") ?: emptyList()
        }
        val short = async {
            fetchData("/film-api/v1.8.7/category/getShortShowContent", "page=$page&size=20")
                ?.arr("rows") ?: emptyList()
        }
        val trending = if (page <= 1) async {
            fetchObject("/film-api/v2.0.0/movie/getSearchRank", "page=1&perPage=20")
                ?.optJSONArray("data")
                ?.objects()
                ?: emptyList()
        } else null
        val anime = if (page <= 1) async {
            fetchData(
                "/film-api/v1.9.7/movie/getMovieTypeTagRank",
                "movieType=5&tagId=1004&page=1&size=20",
            )?.arr("tagRanks") ?: emptyList()
        } else null

        val all = catalog.await() + premium.await() + short.await() +
            (trending?.await() ?: emptyList()) + (anime?.await() ?: emptyList())

        all.filter { it.isHindiBengali() }
            .filter { it.sid().isNotBlank() }
            .distinctBy { it.sid() }
    }

    private fun List<JSONObject>.responses(): List<SearchResponse> =
        mapNotNull { it.toSearchResponse() }

    // ----------------------------------------------------------------- pages

    private suspend fun homePage(page: Int): HomePageResponse {
        val pool = homePool(page)
        val cartoons = pool.filter { it.isCartoon() }
        val cartoonIds = cartoons.map { it.sid() }.toSet()
        val hindi = pool.filter { it.hasLang("Hindi") && it.sid() !in cartoonIds }
        val bengali = pool.filter { it.hasLang("Bengali") && it.sid() !in cartoonIds }
        val others = (hindi + bengali).distinctBy { it.sid() }

        val rows = mutableListOf<HomePageList>()
        hindi.responses().takeIf { it.isNotEmpty() }?.let { rows += HomePageList("Hindi", it) }
        bengali.responses().takeIf { it.isNotEmpty() }?.let { rows += HomePageList("Bengali", it) }
        cartoons.responses().takeIf { it.isNotEmpty() }?.let { rows += HomePageList("Cartoons", it) }
        others.responses().takeIf { it.isNotEmpty() }?.let { rows += HomePageList("Others", it) }

        return newHomePageResponse(rows, pool.isNotEmpty())
    }

    private suspend fun languagePage(label: String, page: Int): HomePageResponse {
        val items = homePool(page).filter { it.hasLang(label) }.responses()
        return newHomePageResponse(label, items, items.isNotEmpty())
    }

    private suspend fun cartoonPage(page: Int): HomePageResponse {
        val items = homePool(page).filter { it.isCartoon() }.responses()
        return newHomePageResponse("Cartoons", items, items.isNotEmpty())
    }

    private suspend fun otherPage(page: Int): HomePageResponse {
        val items = homePool(page).filter { it.isHindiBengali() }.responses()
        return newHomePageResponse("Others", items, items.isNotEmpty())
    }

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse =
        when (request.data) {
            "hindi" -> languagePage("Hindi", page)
            "bengali" -> languagePage("Bengali", page)
            "cartoons" -> cartoonPage(page)
            "others" -> otherPage(page)
            else -> homePage(page)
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

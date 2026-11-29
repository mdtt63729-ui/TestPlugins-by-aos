package com.moviebox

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
import com.lagradost.cloudstream3.utils.Qualities
import com.lagradost.cloudstream3.utils.newExtractorLink
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLDecoder
import java.security.MessageDigest
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * MovieBox (com.community.oneroom) provider.
 *
 * All mobile BFF calls are signed:
 *   x-client-token = "<ms>,<md5(reverse(<ms>))>"
 *   x-tr-signature = "<ms>|2|<base64(hmac-md5(secret, canonical))>"
 *   canonical      = METHOD \n Accept \n Content-Type \n bodyLen \n ms \n md5(body) \n sortedPath?query
 * For a GET (no body) bodyLen and md5(body) are both empty strings.
 *
 * Anonymous token is fetched from visitor-login (x-client-info must contain a
 * device_id); tab-operating can also return it in the x-user header.
 */
class MovieBoxProvider : MainAPI() {

    companion object {
        // India-first: api.inmoviebox.com is the Indian gateway and is tried
        // before the global hosts.
        private val HOSTS = listOf(
            "https://api.inmoviebox.com",
            "https://api6.aoneroom.com",
            "https://api5.aoneroom.com",
            "https://api4.aoneroom.com",
            "https://api4sg.aoneroom.com",
            "https://api3.aoneroom.com",
        )

        // Web/H5 player hosts. Used for real episode streams; the mobile
        // play-info endpoint only returns a short bumper for series.
        private val WEB_HOSTS = listOf(
            "https://movie-box.co",
            "https://moviebox.ph",
            "https://movieboxhd.net",
        )

        private const val SECRET_B64 = "NzZpUmwwN3MweFNOOWpxbUVXQXQ3OUVCSlp1bElRSXNWNjRGWnIyTw=="
        private const val JSON = "application/json"

        // The gateway now requires a device id inside x-client-info; without it
        // visitor-login answers "DeviceId is required".
        private val DEVICE_ID: String = (1..32)
            .map { "0123456789abcdef".random() }
            .joinToString("")

        private val CLIENT_INFO =
            "{\"package_name\":\"com.community.oneroom\",\"os\":\"android\",\"os_version\":\"14\"," +
                "\"device_id\":\"$DEVICE_ID\",\"region\":\"IN\",\"timezone\":\"Asia/Kolkata\"}"

        @Volatile
        private var bearer: String? = null
    }

    override var name = "MovieBox"
    override var mainUrl = HOSTS[0]
    override var lang = "en"
    override val hasMainPage = true
    override val hasDownloadSupport = true
    override val supportedTypes = setOf(TvType.Movie, TvType.TvSeries)

    override val mainPage = mainPageOf(
        "indian_movies" to "Indian Movies",
        "indian_series" to "Indian TV Series",
        "indian_trending" to "Indian Trending",
        "tab" to "Home",
        "trending" to "Trending",
        "movies" to "Movies",
        "series" to "TV Series",
    )

    // ------------------------------------------------------------- signing

    private fun md5Hex(input: ByteArray): String =
        MessageDigest.getInstance("MD5").digest(input).joinToString("") { "%02x".format(it) }

    private fun secret(): ByteArray {
        val once = Base64.decode(SECRET_B64, Base64.DEFAULT)
        return Base64.decode(String(once), Base64.DEFAULT)
    }

    private fun canonicalPath(pathWithQuery: String): String {
        val q = pathWithQuery.indexOf('?')
        if (q < 0) return pathWithQuery
        val base = pathWithQuery.substring(0, q)
        val parts = pathWithQuery.substring(q + 1)
            .split("&")
            .filter { it.isNotEmpty() }
            .map { URLDecoder.decode(it, "UTF-8") }
            .sortedBy { it.substringBefore("=") }
        return base + "?" + parts.joinToString("&")
    }

    private fun signature(method: String, pathWithQuery: String, body: String?, ms: Long): String {
        val bodyBytes = body?.toByteArray(Charsets.UTF_8)
        val canonical = listOf(
            method.uppercase(),
            JSON,
            JSON,
            bodyBytes?.size?.toString() ?: "",
            ms.toString(),
            bodyBytes?.let { md5Hex(it) } ?: "",
            canonicalPath(pathWithQuery),
        ).joinToString("\n")
        val mac = Mac.getInstance("HmacMD5")
        mac.init(SecretKeySpec(secret(), "HmacMD5"))
        return "$ms|2|" + Base64.encodeToString(mac.doFinal(canonical.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)
    }

    private fun absorbToken(header: String?) {
        if (header.isNullOrBlank()) return
        try {
            JSONObject(header).optString("token").takeIf { it.isNotBlank() }?.let { bearer = it }
        } catch (_: Exception) {
        }
    }

    private suspend fun ensureToken(force: Boolean = false) {
        if (!force && !bearer.isNullOrBlank()) return
        bearer = null

        // visitor-login is the reliable bootstrap; the device id lives in
        // x-client-info. Try every API host before giving up.
        val loginPath = "/wefeed-mobile-bff/user-api/visitor-login"
        for (host in HOSTS) {
            val token = runCatching {
                val ms = System.currentTimeMillis()
                val response = app.post(
                    host + loginPath,
                    headers = headersFor("POST", loginPath, "{}", ms, withAuth = false),
                    requestBody = "{}".toRequestBody(JSON.toMediaType()),
                )
                JSONObject(response.body?.string() ?: "{}")
                    .optJSONObject("data")?.optString("token")
            }.getOrNull()
            if (!token.isNullOrBlank()) {
                bearer = token
                mainUrl = host
                return
            }
        }

        // Fallback: some gateway versions return a token in the x-user header.
        val tabPath = "/wefeed-mobile-bff/tab-operating?host=api.inmoviebox.com&page=1&pageSize=1&tabId=1"
        for (host in HOSTS) {
            val xUser = runCatching {
                val ms = System.currentTimeMillis()
                val response = app.get(host + tabPath, headers = headersFor("GET", tabPath, null, ms, withAuth = false))
                response.headers["x-user"]
            }.getOrNull()
            absorbToken(xUser)
            if (!bearer.isNullOrBlank()) {
                mainUrl = host
                return
            }
        }
    }

    private fun headersFor(method: String, pathWithQuery: String, body: String?, ms: Long, withAuth: Boolean = true): Map<String, String> {
        val headers = mutableMapOf(
            "Accept" to JSON,
            "Content-Type" to JSON,
            "x-client-token" to "$ms,${md5Hex(ms.toString().reversed().toByteArray())}",
            "x-tr-signature" to signature(method, pathWithQuery, body, ms),
            "x-client-info" to CLIENT_INFO,
            "x-forwarded-for" to "unknown",
        )
        if (withAuth) bearer?.takeIf { it.isNotBlank() }?.let { headers["Authorization"] = "Bearer $it" }
        return headers
    }

    private suspend fun request(
        pathWithQuery: String,
        method: String = "GET",
        body: String? = null,
        bootstrap: Boolean = false,
    ): JSONObject {
        if (!bootstrap) ensureToken()
        var lastError: String? = null

        for (host in HOSTS) {
            var retried = false
            while (true) {
                val ms = System.currentTimeMillis()
                val headers = headersFor(method, pathWithQuery, body, ms, withAuth = !bootstrap)
                val response = try {
                    if (method == "POST") {
                        app.post(
                            host + pathWithQuery,
                            headers = headers,
                            requestBody = (body ?: "").toRequestBody(JSON.toMediaType()),
                        )
                    } else {
                        app.get(host + pathWithQuery, headers = headers)
                    }
                } catch (e: Exception) {
                    lastError = e.message
                    break
                }

                absorbToken(response.headers["x-user"])

                if (response.code == 200) {
                    mainUrl = host
                    return try {
                        JSONObject(response.body?.string() ?: "{}")
                    } catch (e: Exception) {
                        JSONObject("{}")
                    }
                }

                lastError = "HTTP ${response.code}"
                // Expired / missing token: re-login once, then retry same host.
                if (!bootstrap && !retried && response.code in listOf(401, 403, 407, 441)) {
                    retried = true
                    ensureToken(force = true)
                    continue
                }
                if (response.code !in listOf(429, 500, 502, 503, 504)) break
                break
            }
        }
        throw Exception("MovieBox request failed: $lastError")
    }

    private suspend fun dataOf(pathWithQuery: String, method: String = "GET", body: String? = null): JSONObject? =
        runCatching { request(pathWithQuery, method, body).optJSONObject("data") }.getOrNull()

    // --------------------------------------------------------------- helpers

    private fun JSONArray.objects(): List<JSONObject> =
        (0 until length()).mapNotNull { optJSONObject(it) }

    private fun JSONObject.arr(name: String): List<JSONObject> =
        optJSONArray(name)?.objects() ?: emptyList()

    private fun JSONObject.subjectType(): TvType =
        if (optInt("subjectType", 1) in listOf(2, 4, 7)) TvType.TvSeries else TvType.Movie

    private fun JSONObject.toSearchResponse(): SearchResponse? {
        val id = optString("subjectId").takeIf { it.isNotBlank() } ?: return null
        val title = optString("title").ifBlank { optString("name") }.trim().takeIf { it.isNotBlank() } ?: return null
        val type = subjectType()
        val poster = optJSONObject("cover")?.optString("url")?.takeIf { it.startsWith("http") }
        return newMovieSearchResponse(title, "$id|0|0", type) {
            posterUrl = poster
            year = optString("releaseDate").take(4).toIntOrNull()
        }
    }

    private fun JSONObject.year(): Int? = optString("releaseDate").take(4).toIntOrNull()

    private fun parseDuration(value: String): Int? {
        if (value.isBlank()) return null
        Regex("(\\d+)h").find(value)?.let { hours ->
            val minutes = Regex("(\\d+)m").find(value)?.groupValues?.get(1)?.toIntOrNull() ?: 0
            return hours.groupValues[1].toInt() * 60 + minutes
        }
        return Regex("(\\d+)").find(value)?.groupValues?.get(1)?.toIntOrNull()
    }

    // ---------------------------------------------------------------- pages

    override suspend fun getMainPage(page: Int, request: MainPageRequest): HomePageResponse {
        when (request.data) {
            "movies", "series", "indian_movies", "indian_series", "indian_trending" -> {
                val indian = request.data.startsWith("indian_")
                val channel = if (request.data in listOf("series", "indian_series")) "2" else "1"
                val sort = if (request.data == "indian_trending") "Trending" else "Latest"
                val body = JSONObject()
                    .put("page", page).put("perPage", 20).put("channelId", channel)
                    .put("classify", "All").put("country", if (indian) "India" else "All")
                    .put("year", "All").put("genre", "All").put("sort", sort)
                    .toString()
                val data = dataOf("/wefeed-mobile-bff/subject-api/list", "POST", body)
                val items = data?.arr("items")?.mapNotNull { it.toSearchResponse() } ?: emptyList()
                val hasNext = data?.optJSONObject("pager")?.optBoolean("hasMore", false) ?: false
                return newHomePageResponse(listOf(HomePageList(request.name, items)), hasNext)
            }

            "trending" -> {
                val data = dataOf("/wefeed-mobile-bff/tab/ranking-list?tabId=0&categoryType=62133389738001440&page=$page&perPage=20")
                val items = data?.arr("subjects")?.mapNotNull { it.toSearchResponse() } ?: emptyList()
                val hasNext = data?.optJSONObject("pager")?.optBoolean("hasMore", false) ?: false
                return newHomePageResponse(listOf(HomePageList(request.name, items)), hasNext)
            }

            else -> {
                val data = dataOf("/wefeed-mobile-bff/tab-operating?host=api.inmoviebox.com&page=$page&pageSize=24&tabId=2")
                val rows = mutableListOf<HomePageList>()
                val seen = mutableSetOf<String>()
                data?.arr("items")?.forEach { item ->
                    val title = item.optString("title").trim().ifBlank { "More" }
                    if (!seen.add(title)) return@forEach
                    val subjects = item.arr("subjects").ifEmpty {
                        item.optJSONObject("banner")?.arr("banners")
                            ?.mapNotNull { it.optJSONObject("subject") } ?: emptyList()
                    }
                    val list = subjects.mapNotNull { it.toSearchResponse() }
                    if (list.isNotEmpty()) rows += HomePageList(title, list)
                }
                // India-first: add curated Indian rows to the Home page.
                listOf("Indian Movies" to "1", "Indian TV Series" to "2", "Indian Trending" to "1").forEach { (rowName, channel) ->
                    if (seen.add(rowName)) {
                        val sort = if (rowName == "Indian Trending") "Trending" else "Latest"
                        val body = JSONObject()
                            .put("page", page).put("perPage", 20).put("channelId", channel)
                            .put("classify", "All").put("country", "India").put("year", "All")
                            .put("genre", "All").put("sort", sort)
                            .toString()
                        val data = dataOf("/wefeed-mobile-bff/subject-api/list", "POST", body)
                        val list = data?.arr("items")?.mapNotNull { it.toSearchResponse() } ?: emptyList()
                        if (list.isNotEmpty()) rows += HomePageList(rowName, list)
                    }
                }
                return newHomePageResponse(rows, page < 2)
            }
        }
    }

    override suspend fun search(query: String): List<SearchResponse> {
        val body = JSONObject().put("keyword", query).put("page", 1).put("perPage", 20).toString()
        val data = dataOf("/wefeed-mobile-bff/subject-api/search", "POST", body) ?: return emptyList()
        return data.arr("items").mapNotNull { it.toSearchResponse() }
    }

    // ----------------------------------------------------------------- load

    override suspend fun load(url: String): LoadResponse? {
        val id = Regex("""\d{10,}""").find(url)?.value ?: url.substringBefore("|")
        val root = runCatching { request("/wefeed-mobile-bff/subject-api/get?subjectId=$id&host=api6.aoneroom.com") }.getOrNull()
            ?: return null
        val data = root.optJSONObject("data") ?: root.optJSONObject("subject") ?: return null
        val title = data.optString("title").ifBlank { data.optString("name") }.trim().ifBlank { return null }
        val isSeries = data.subjectType() == TvType.TvSeries

        val poster = data.optJSONObject("cover")?.optString("url")?.takeIf { it.startsWith("http") }
        val plot = data.optString("description").takeIf { it.isNotBlank() }
        val year = data.year()
        val tags = data.optString("genre").split(",").map { it.trim() }.filter { it.isNotEmpty() }
        val score = data.optString("imdbRatingValue").toDoubleOrNull()?.let { Score.from10(it) }
        val actors = data.arr("staffList")
            .filter { it.optInt("staffType") == 1 }
            .mapNotNull { staff ->
                val person = staff.optString("name").takeIf { it.isNotBlank() } ?: return@mapNotNull null
                ActorData(Actor(person, staff.optString("avatarUrl").takeIf { it.startsWith("http") }), roleString = staff.optString("character"))
            }
            .distinctBy { it.actor.name }

        if (!isSeries) {
            return newMovieLoadResponse(title, "$id|0|0", TvType.Movie, "$id|0|0") {
                this.posterUrl = poster
                this.plot = plot
                this.year = year
                this.tags = tags
                this.score = score
                this.actors = actors
                this.duration = parseDuration(data.optString("duration"))
            }
        }

        // Season info for the original audio, with dub ids as a fallback.
        val subjectIds = mutableListOf(id)
        data.arr("dubs").forEach { dub ->
            val sid = dub.optString("subjectId")
            if (sid.isNotBlank() && sid !in subjectIds) subjectIds += sid
        }

        val episodes = mutableListOf<Episode>()
        val seen = mutableSetOf<String>()
        for (sid in subjectIds) {
            val seasons = dataOf("/wefeed-mobile-bff/subject-api/season-info?subjectId=$sid")?.arr("seasons")
                ?: continue
            if (seasons.isEmpty()) continue
            for (season in seasons) {
                val se = season.optInt("se", 1)
                val maxEp = season.optInt("maxEp", 0)
                for (ep in 1..maxEp) {
                    val key = "$sid|$se|$ep"
                    if (!seen.add(key)) continue
                    episodes += newEpisode(key) {
                        this.season = se
                        this.episode = ep
                        this.name = "S$se E$ep"
                    }
                }
            }
            if (episodes.isNotEmpty()) break
        }

        if (episodes.isEmpty()) {
            val total = data.arr("resourceDetectors").firstOrNull()?.optInt("totalEpisode", 0) ?: 0
            if (total > 0) {
                for (ep in 1..total) {
                    episodes += newEpisode("$id|1|$ep") {
                        this.season = 1
                        this.episode = ep
                        this.name = "Episode $ep"
                    }
                }
            }
        }

        return newTvSeriesLoadResponse(title, "$id|0|0", TvType.TvSeries, episodes) {
            this.posterUrl = poster
            this.plot = plot
            this.year = year
            this.tags = tags
            this.score = score
            this.actors = actors
        }
    }

    // ------------------------------------------------------------ loadLinks

    private fun isPlayable(url: String): Boolean {
        if (!url.startsWith("http")) return false
        val lower = url.lowercase()
        // macdn /other/... is a 23 second bumper that the mobile API returns
        // instead of the real file.
        if (lower.contains("macdn.aoneroom.com/other/")) return false
        if (lower.contains("placeholder") || lower.contains("anti_piracy") || lower.contains("antipiracy")) return false
        // Only emit actual media/CDN URLs, never external landing pages.
        return lower.contains(".mp4") || lower.contains(".mkv") || lower.contains(".m3u8") ||
            lower.contains(".mpd") || lower.contains("hakunaymatata.com") || lower.contains("aoneroom.com")
    }

    private suspend fun emitStream(
        url: String,
        quality: Int,
        headers: Map<String, String>,
        callback: (ExtractorLink) -> Unit,
    ) {
        if (!isPlayable(url)) return
        val type = when {
            url.contains(".mpd") -> ExtractorLinkType.DASH
            url.contains(".m3u8") -> ExtractorLinkType.M3U8
            else -> ExtractorLinkType.VIDEO
        }
        callback(newExtractorLink(
            source = name,
            name = "$name ${if (quality > 0) "${quality}p" else "auto"}",
            url = url,
            type = type,
        ) {
            this.quality = if (quality > 0) quality else Qualities.Unknown.value
            if (headers.isNotEmpty()) this.headers = headers
        })
    }

    private fun maxQuality(resolutions: String): Int =
        resolutions.split(",").mapNotNull { it.trim().toIntOrNull() }.maxOrNull() ?: 0

    private suspend fun emitCaptions(item: JSONObject, subtitleCallback: (SubtitleFile) -> Unit) {
        item.arr("extCaptions").forEach { caption ->
            val url = caption.optString("url").takeIf { it.startsWith("http") } ?: return@forEach
            val lang = caption.optString("lanName")
                .ifBlank { caption.optString("language") }
                .ifBlank { caption.optString("lan") }
                .ifBlank { "Unknown" }
            subtitleCallback(newSubtitleFile(lang, url))
        }
    }

    // Series use the web H5 player; the mobile play-info returns a bumper.
    private suspend fun webPlay(sid: String, se: Int, ep: Int, detailPath: String): JSONObject? {
        if (detailPath.isBlank()) return null
        val query = "subjectId=$sid&se=$se&ep=$ep&detailPath=$detailPath" +
            "&streamSignType=1&supportCodecs%5Bhevc%5D=1&supportCodecs%5Bh264%5D=1"
        for (host in WEB_HOSTS) {
            val response = runCatching {
                app.get(
                    "$host/wefeed-h5api-bff/subject/play?$query",
                    headers = mapOf(
                        "User-Agent" to "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Mobile Safari/537.36",
                        "Accept" to "application/json",
                        "Origin" to host,
                        "Referer" to "$host/movies/$detailPath?id=$sid&type=/movie/detail&detailSe=&detailEp=&lang=en",
                        "x-client-info" to "{\"timezone\":\"Asia/Calcutta\"}",
                        "x-request-lang" to "en",
                        "x-vip-restrict" to "0",
                        "x-no-high-risk-restrict" to "0",
                    ),
                )
            }.getOrNull() ?: continue
            if (response.code != 200) continue
            return runCatching { JSONObject(response.body?.string().orEmpty()).optJSONObject("data") }.getOrNull()
        }
        return null
    }

    override suspend fun loadLinks(
        data: String,
        isCasting: Boolean,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit,
    ): Boolean {
        val normalized = data.replace("%7C", "|")
        val id = Regex("""\d{10,}""").find(normalized)?.value ?: return false
        val tail = Regex("""\|(\d+)\|(\d+)$""").find(normalized)
        val season = tail?.groupValues?.getOrNull(1)?.toIntOrNull() ?: 0
        val episode = tail?.groupValues?.getOrNull(2)?.toIntOrNull() ?: 0
        var found = false

        val detail = dataOf("/wefeed-mobile-bff/subject-api/get?subjectId=$id&host=api6.aoneroom.com")

        // 1) Real series episodes come from the web H5 player.
        if (season > 0 && episode > 0) {
            val detailPath = detail?.optString("detailUrl").orEmpty().substringAfterLast("/")
            val web = webPlay(id, season, episode, detailPath)
            web?.arr("streams")?.forEach { stream ->
                val url = stream.optString("url")
                val quality = maxQuality(stream.optString("resolutions"))
                if (isPlayable(url)) {
                    emitStream(url, quality, mapOf("Referer" to "https://movie-box.co/"), callback)
                    found = true
                }
            }
        }

        // 2) Ready-made files from the subject detail (mostly movies).
        detail?.arr("resourceDetectors")?.forEach { detector ->
            val direct = detector.optString("downloadUrl")
            if (isPlayable(direct)) {
                emitStream(direct, 0, emptyMap(), callback)
                found = true
            }
            val detectorLink = detector.optString("resourceLink")
            if (isPlayable(detectorLink)) {
                emitStream(detectorLink, 0, emptyMap(), callback)
                found = true
            }
            detector.arr("resolutionList").forEach { res ->
                val resSeason = res.optInt("se", 0)
                val resEpisode = res.optInt("episode", 0)
                if (episode > 0 && resEpisode != 0 && resEpisode != episode) return@forEach
                if (episode > 0 && resSeason != 0 && resSeason != season) return@forEach
                val url = res.optString("resourceLink").ifBlank { res.optString("url") }
                if (isPlayable(url)) {
                    emitStream(url, res.optInt("resolution", 0), emptyMap(), callback)
                    found = true
                }
            }
        }

        // 3) Mobile play-info (movies; also used as a final fallback).
        val sids = linkedSetOf(id)
        detail?.arr("dubs")?.forEach { dub ->
            dub.optString("subjectId").takeIf { it.isNotBlank() }?.let { sids += it }
        }
        for (sid in sids) {
            val play = dataOf("/wefeed-mobile-bff/subject-api/play-info/v2?subjectId=$sid&se=$season&ep=$episode&isVip=true")
                ?: continue
            play.arr("streams").forEach { stream ->
                val url = stream.optString("url")
                if (!isPlayable(url)) return@forEach
                val quality = maxQuality(stream.optString("resolutions"))
                emitStream(url, quality, emptyMap(), callback)
                found = true
                val streamId = stream.optString("id")
                if (streamId.isNotBlank()) {
                    dataOf("/wefeed-mobile-bff/subject-api/get-stream-captions?subjectId=$sid&streamId=$streamId")
                        ?.let { emitCaptions(it, subtitleCallback) }
                }
            }
        }

        // 4) Per-episode resource list (captions + alternate links).
        for (sid in sids) {
            val list = dataOf("/wefeed-mobile-bff/subject-api/resource?subjectId=$sid&se=$season&ep=$episode")
                ?.arr("list") ?: continue
            val wanted = listOf(season * 10000 + episode, season * 100 + episode, episode)
            val chosen = list.filter { it.optInt("episode", 0) in wanted }.ifEmpty { list }
            chosen.forEach { item ->
                emitCaptions(item, subtitleCallback)
                val url = item.optString("resourceLink")
                if (isPlayable(url)) {
                    emitStream(url, item.optInt("resolution", 0), emptyMap(), callback)
                    found = true
                }
            }
        }

        return found
    }
}

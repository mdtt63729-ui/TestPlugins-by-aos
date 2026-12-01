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
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.net.URLDecoder
import java.security.MessageDigest
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * MovieBox India provider.
 *
 * API/signing/playback are the same as the shipped MovieBoxProviderIN (v55):
 *
 *   token      GET  apig.inmoviebox.com/wefeed-mobile-bff/tab/ranking-list
 *                   -> token from the x-user response header (cached 1h)
 *   home       GET  api3.aoneroom.com/wefeed-mobile-bff/tab-operating
 *   search     POST api3.aoneroom.com/wefeed-mobile-bff/subject-api/search/v2
 *   detail     GET  api3.aoneroom.com/wefeed-mobile-bff/subject-api/get
 *   seasons    GET  api3.aoneroom.com/wefeed-mobile-bff/subject-api/season-info
 *   play       GET  {detailUrl origin}/wefeed-h5api-bff/subject/play
 *   dubs       GET  https://movie-box.co/wefeed-h5api-bff/detail
 *   captions   GET  .../subject-api/get-stream-captions
 *                   .../subject-api/get-ext-captions
 *
 * Signed gateway:
 *   x-client-token = "<ms>,<md5(reverse(<ms>))>"
 *   x-tr-signature = "<ms>|2|<base64(hmac-md5(secret, canonical))>"
 *   canonical      = METHOD \n accept \n content-type \n bodyLen \n ms \n md5(body) \n sortedPath?query
 *   GET has an empty bodyLen and an empty body md5.
 */
class MovieBoxProvider : MainAPI() {

    companion object {
        private const val API = "https://api3.aoneroom.com"

        // Native mobile pipeline hosts (play-info / resource). api3 first.
        private val API_HOSTS = listOf(
            API,
            "https://api6.aoneroom.com",
            "https://api5.aoneroom.com",
            "https://api4.aoneroom.com",
            "https://api4sg.aoneroom.com",
        )

        private val PLAY_INFO_PATHS = listOf("play-info/v2", "play-info")
        private const val TOKEN_URL =
            "https://apig.inmoviebox.com/wefeed-mobile-bff/tab/ranking-list?tabId=0&categoryType=4516404531735022304&page=1&perPage=1"

        // H5 BFF. movie-box.co / moviebox.* are DNS-poisoned or blocked on many ISPs,
        // but the direct BFF host answers on IPv4. Try the remembered host first.
        private const val H5_API = "https://h5-api.aoneroom.com"
        private val H5_WEB_HOSTS = listOf(
            "https://movie-box.co",
            "https://moviebox.ph",
            "https://movieboxonline.net",
            "https://movieboxhd.net",
        )
        private const val SECRET_B64 = "NzZpUmwwN3MweFNOOWpxbUVXQXQ3OUVCSlp1bElRSXNWNjRGWnIyTw=="
        private const val JSON = "application/json"

        private const val UA_APP =
            "com.community.mbox.in/50020126 (Linux; U; Android 14; en_IN; Pixel 8; Build/UD1A.230803.041; Cronet/145.0.7582.0)"
        private const val UA_WEB =
            "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Mobile Safari/537.36"

        private val CLIENT_INFO = JSONObject()
            .put("package_name", "com.community.mbox.in")
            .put("version_name", "4.0.02.0831.03")
            .put("version_code", 50020126)
            .put("os", "android")
            .put("os_version", "14")
            .put("install_ch", "official")
            .put("device_id", "7f3c9a2b5d8e4f10a6c1b9d2e3f40758")
            .put("install_store", "official")
            .put("gaid", "1b2212c1-dadf-43c3-a0c8-bd6ce48ae22d")
            .put("brand", "Google")
            .put("model", "Pixel 8")
            .put("system_language", "en")
            .put("net", "NETWORK_WIFI")
            .put("region", "IN")
            .put("timezone", "Asia/Calcutta")
            .put("sp_code", "")
            .toString()

        private const val WEB_CLIENT_INFO = "{\"timezone\":\"Asia/Calcutta\"}"

        @Volatile
        private var guestToken: String? = null
        @Volatile
        private var tokenAt: Long = 0L

        @Volatile
        private var h5Host: String? = null
    }

    override var name = "MovieBox"
    override var mainUrl = API
    override var lang = "en"
    override val hasMainPage = true
    override val hasDownloadSupport = true
    override val supportedTypes = setOf(TvType.Movie, TvType.TvSeries)

    override val mainPage = mainPageOf(
        "home" to "Home",
    )

    // --------------------------------------------------------------- signing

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

    private fun signature(
        method: String,
        accept: String,
        contentType: String,
        pathWithQuery: String,
        body: String?,
        ms: Long,
    ): String {
        val bodyBytes = body?.toByteArray(Charsets.UTF_8)
        // The app hashes at most the first 100 KB of the body.
        val hashed = bodyBytes?.let { if (it.size > 102400) it.copyOf(102400) else it }
        val canonical = listOf(
            method.uppercase(),
            accept,
            contentType,
            bodyBytes?.size?.toString() ?: "",
            ms.toString(),
            hashed?.let { md5Hex(it) } ?: "",
            canonicalPath(pathWithQuery),
        ).joinToString("\n")
        val mac = Mac.getInstance("HmacMD5")
        mac.init(SecretKeySpec(secret(), "HmacMD5"))
        return "$ms|2|" + Base64.encodeToString(
            mac.doFinal(canonical.toByteArray(Charsets.UTF_8)),
            Base64.NO_WRAP,
        )
    }

    private fun absorbToken(header: String?) {
        if (header.isNullOrBlank()) return
        runCatching {
            JSONObject(header).optString("token").takeIf { it.isNotBlank() }?.let {
                guestToken = it
                tokenAt = System.currentTimeMillis()
            }
        }
    }

    private fun appHeaders(
        method: String,
        accept: String,
        contentType: String,
        pathWithQuery: String,
        body: String?,
        ms: Long,
        token: String?,
    ): Map<String, String> = buildMap {
        put("user-agent", UA_APP)
        put("accept", accept)
        put("content-type", contentType)
        put("connection", "keep-alive")
        put("x-client-token", "$ms,${md5Hex(ms.toString().reversed().toByteArray())}")
        put("x-tr-signature", signature(method, accept, contentType, pathWithQuery, body, ms))
        put("x-client-info", CLIENT_INFO)
        put("x-client-status", "0")
        put("x-play-mode", "2")
        if (!token.isNullOrBlank()) put("Authorization", "Bearer $token")
    }

    private suspend fun ensureToken(force: Boolean = false): String? {
        val now = System.currentTimeMillis()
        if (!force) {
            guestToken?.takeIf { it.isNotBlank() && now - tokenAt < 3_600_000L }?.let { return it }
        }
        val ms = System.currentTimeMillis()
        val response = runCatching {
            app.get(
                TOKEN_URL,
                headers = appHeaders("GET", JSON, JSON, TOKEN_URL.substringAfter("inmoviebox.com"), null, ms, null),
            )
        }.getOrNull() ?: return guestToken
        absorbToken(response.headers["x-user"])
        return guestToken
    }

    private suspend fun apiGet(pathWithQuery: String, allowRetry: Boolean = true): JSONObject? =
        apiGetAt(API, pathWithQuery, allowRetry)

    private suspend fun apiGetAt(
        host: String,
        pathWithQuery: String,
        allowRetry: Boolean = true,
    ): JSONObject? {
        val token = ensureToken()
        val ms = System.currentTimeMillis()
        val response = runCatching {
            app.get(host + pathWithQuery, headers = appHeaders("GET", JSON, JSON, pathWithQuery, null, ms, token))
        }.getOrNull() ?: return null
        absorbToken(response.headers["x-user"])
        if (response.code == 200) {
            return runCatching { JSONObject(response.body?.string() ?: "{}") }.getOrNull()
        }
        if (allowRetry && response.code in listOf(401, 403, 407, 441)) {
            ensureToken(force = true)
            return apiGetAt(host, pathWithQuery, allowRetry = false)
        }
        return null
    }

    private suspend fun apiPost(pathWithQuery: String, body: String, allowRetry: Boolean = true): JSONObject? {
        val token = ensureToken()
        val contentType = "application/json; charset=utf-8"
        val ms = System.currentTimeMillis()
        val response = runCatching {
            app.post(
                API + pathWithQuery,
                headers = appHeaders("POST", JSON, contentType, pathWithQuery, body, ms, token),
                requestBody = body.toRequestBody(contentType.toMediaType()),
            )
        }.getOrNull() ?: return null
        absorbToken(response.headers["x-user"])
        if (response.code == 200) {
            return runCatching { JSONObject(response.body?.string() ?: "{}") }.getOrNull()
        }
        if (allowRetry && response.code in listOf(401, 403, 407, 441)) {
            ensureToken(force = true)
            return apiPost(pathWithQuery, body, allowRetry = false)
        }
        return null
    }

    private suspend fun dataOf(pathWithQuery: String): JSONObject? =
        apiGet(pathWithQuery)?.optJSONObject("data")

    // --------------------------------------------------------------- helpers

    private fun JSONArray.objects(): List<JSONObject> =
        (0 until length()).mapNotNull { optJSONObject(it) }

    private fun JSONObject.arr(name: String): List<JSONObject> =
        optJSONArray(name)?.objects() ?: emptyList()

    private fun JSONObject.subjectType(): TvType =
        if (optInt("subjectType", 1) == 2) TvType.TvSeries else TvType.Movie

    private fun JSONObject.toSearchResponse(): SearchResponse? {
        val id = optString("subjectId").takeIf { it.isNotBlank() } ?: return null
        val title = optString("title").ifBlank { optString("name") }.trim().takeIf { it.isNotBlank() } ?: return null
        val type = subjectType()
        val poster = optJSONObject("cover")?.optString("url")?.takeIf { it.startsWith("http") }
        return newMovieSearchResponse(title, id, type) {
            posterUrl = poster
            score = optString("imdbRatingValue").toDoubleOrNull()?.let { Score.from10(it) }
        }
    }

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
        val data = dataOf("/wefeed-mobile-bff/tab-operating?page=1&tabId=0&version=")
        val rows = mutableListOf<HomePageList>()

        data?.arr("items")?.forEach { section ->
            var title = section.optString("title").trim().ifBlank { "More" }
            if (title.equals("banner", ignoreCase = true)) title = "🔥Top Picks"
            val subjects = when (section.optString("type")) {
                "SUBJECTS_MOVIE" -> section.arr("subjects")
                "BANNER" -> section.optJSONObject("banner")?.arr("banners")
                    ?.mapNotNull { it.optJSONObject("subject") } ?: emptyList()
                "CUSTOM" -> section.optJSONObject("customData")?.arr("items")
                    ?.mapNotNull { it.optJSONObject("subject") } ?: emptyList()
                else -> emptyList()
            }
            val list = subjects.mapNotNull { it.toSearchResponse() }
            if (list.isNotEmpty()) rows += HomePageList(title, list)
        }
        return newHomePageResponse(rows, false)
    }

    override suspend fun search(query: String): List<SearchResponse> {
        return searchPage(query, 1)
    }

    private suspend fun searchPage(query: String, page: Int): List<SearchResponse> {
        val body = JSONObject()
            .put("page", page)
            .put("perPage", 20)
            .put("keyword", query)
            .toString()
        val data = apiPost("/wefeed-mobile-bff/subject-api/search/v2", body)?.optJSONObject("data")
            ?: return emptyList()
        val subjects = data.optJSONArray("results")?.objects()
            ?.flatMap { it.arr("subjects") }
            ?: data.arr("items")
        return subjects.mapNotNull { it.toSearchResponse() }
    }

    // ----------------------------------------------------------------- load

    override suspend fun load(url: String): LoadResponse? {
        val id = Regex("""\d{10,}""").find(url)?.value ?: url.substringBefore("|")
        val data = dataOf("/wefeed-mobile-bff/subject-api/get?subjectId=$id") ?: return null
        val title = data.optString("title").ifBlank { data.optString("name") }.trim()
            .ifBlank { return null }
        val isSeries = data.subjectType() == TvType.TvSeries

        val poster = data.optJSONObject("cover")?.optString("url")?.takeIf { it.startsWith("http") }
        val plot = data.optString("description").takeIf { it.isNotBlank() }
        val year = data.optString("releaseDate").take(4).toIntOrNull()
        val tags = data.optString("genre").split(",").map { it.trim() }.filter { it.isNotEmpty() }
        val score = data.optString("imdbRatingValue").toDoubleOrNull()?.let { Score.from10(it) }
        val actors = data.arr("staffList")
            .filter { it.optInt("staffType") == 1 }
            .mapNotNull { staff ->
                val person = staff.optString("name").takeIf { it.isNotBlank() } ?: return@mapNotNull null
                ActorData(
                    Actor(person, staff.optString("avatarUrl").takeIf { it.startsWith("http") }),
                    roleString = staff.optString("character"),
                )
            }
            .distinctBy { it.actor.name }

        if (!isSeries) {
            return newMovieLoadResponse(title, id, TvType.Movie, id) {
                this.posterUrl = poster
                this.plot = plot
                this.year = year
                this.tags = tags
                this.score = score
                this.actors = actors
                this.duration = parseDuration(data.optString("duration"))
            }
        }

        val episodes = mutableListOf<Episode>()
        val seasons = dataOf("/wefeed-mobile-bff/subject-api/season-info?subjectId=$id")?.arr("seasons")
            ?: emptyList()
        val wantedSeason = data.optInt("seNum", 0)
        seasons.forEach { season ->
            val se = season.optInt("se", 1)
            if (wantedSeason > 0 && se != wantedSeason) return@forEach
            val maxEp = season.optInt("maxEp", 0)
            for (ep in 1..maxEp) {
                episodes += newEpisode("$id|$se|$ep") {
                    this.season = se
                    this.episode = ep
                    this.name = "S${se}E$ep"
                }
            }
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

        return newTvSeriesLoadResponse(title, id, TvType.TvSeries, episodes) {
            this.posterUrl = poster
            this.plot = plot
            this.year = year
            this.tags = tags
            this.score = score
            this.actors = actors
        }
    }

    // ------------------------------------------------------------ playback

    private data class Audio(val subjectId: String, val label: String, val detailPath: String)

    private fun JSONObject.quality(): Int {
        val resolutions = optString("resolutions")
        for (q in listOf("2160", "1440", "1080", "720", "480", "360", "240")) {
            if (resolutions.contains(q)) return q.toInt()
        }
        return 0
    }

    private fun linkType(format: String, url: String): ExtractorLinkType = when {
        format.equals("DASH", true) || url.contains(".mpd") -> ExtractorLinkType.DASH
        format.equals("HLS", true) || url.contains(".m3u8") -> ExtractorLinkType.M3U8
        format.equals("MP4", true) || url.contains(".mp4") || url.contains(".mkv") -> ExtractorLinkType.VIDEO
        else -> ExtractorLinkType.VIDEO
    }

    private fun playable(url: String): Boolean {
        if (!url.startsWith("http")) return false
        val lower = url.lowercase()
        if (lower.contains("macdn.aoneroom.com/other/")) return false
        if (lower.contains("placeholder") || lower.contains("anti_piracy") || lower.contains("antipiracy")) return false
        return true
    }

    private suspend fun emitStream(
        origin: String,
        label: String,
        node: JSONObject,
        format: String,
        callback: (ExtractorLink) -> Unit,
    ): Boolean {
        val url = node.optString("url")
        if (!playable(url)) return false
        val quality = node.quality()
        val type = linkType(format, url)
        val suffix = when (type) {
            ExtractorLinkType.DASH -> "DASH"
            ExtractorLinkType.M3U8 -> "HLS"
            else -> "MP4"
        }
        val signCookie = node.optString("signCookie")
        val signHeaderKey = node.optString("signHeaderKey").ifBlank { "X-MB-Token" }
        val headers = mutableMapOf(
            "User-Agent" to UA_WEB,
            "Referer" to "$origin/",
            "Origin" to origin,
        )
        if (signCookie.isNotBlank()) headers[signHeaderKey] = signCookie

        callback(newExtractorLink(
            source = name,
            name = "$name $label ${if (quality > 0) "${quality}p" else "auto"} ($suffix)",
            url = url,
            type = type,
        ) {
            this.quality = if (quality > 0) quality else Qualities.Unknown.value
            this.headers = headers
        })
        return true
    }

    // Captions are fetched without touching the callback so many can run in parallel.
    private suspend fun fetchCaptions(subjectId: String, streamId: String): List<SubtitleFile> {
        if (streamId.isBlank()) return emptyList()
        val paths = listOf(
            "/wefeed-mobile-bff/subject-api/get-stream-captions?subjectId=$subjectId&streamId=$streamId",
            "/wefeed-mobile-bff/subject-api/get-ext-captions?subjectId=$subjectId&resourceId=$streamId&episode=0",
        )
        val out = mutableListOf<SubtitleFile>()
        for (path in paths) {
            val data = dataOf(path) ?: continue
            data.arr("extCaptions").forEach { caption ->
                val url = caption.optString("url").takeIf { it.startsWith("http") } ?: return@forEach
                val lang = caption.optString("lanName")
                    .ifBlank { caption.optString("lan") }
                    .ifBlank { caption.optString("language") }
                    .ifBlank { "Unknown" }
                out += newSubtitleFile(lang, url)
            }
        }
        return out
    }

    private suspend fun h5Get(host: String, pathWithQuery: String, referer: String): JSONObject? {
        val response = runCatching {
            app.get(
                "$host/wefeed-h5api-bff/$pathWithQuery",
                headers = mapOf(
                    "Accept" to JSON,
                    "User-Agent" to UA_WEB,
                    "Referer" to referer,
                    "Origin" to host,
                    "x-client-info" to WEB_CLIENT_INFO,
                    "x-request-lang" to "en",
                    "x-vip-restrict" to "0",
                    "x-no-high-risk-restrict" to "0",
                    "x-source" to "",
                ),
            )
        }.getOrNull() ?: return null
        if (response.code != 200) return null
        return runCatching { JSONObject(response.body?.string() ?: "{}") }.getOrNull()
    }

    private fun h5Hosts(origin: String): List<String> = buildList {
        h5Host?.let { add(it) }
        add(H5_API)
        add(origin)
        addAll(H5_WEB_HOSTS)
    }.distinct()

    private suspend fun fetchDubPaths(origin: String, detailPath: String): Map<String, String> {
        if (detailPath.isBlank()) return emptyMap()
        for (host in h5Hosts(origin)) {
            val data = h5Get(host, "detail?detailPath=$detailPath", "$host/")
                ?.optJSONObject("data") ?: continue
            val dubs = data.optJSONObject("subject")?.optJSONArray("dubs") ?: return emptyMap()
            if (dubs.length() == 0) return emptyMap()
            return buildMap {
                dubs.objects().forEach { dub ->
                    val sid = dub.optString("subjectId")
                    val path = dub.optString("detailPath")
                    if (sid.isNotBlank() && path.isNotBlank()) put(sid, path)
                }
            }
        }
        return emptyMap()
    }

    private fun base64UrlDecode(input: String): String? = runCatching {
        var std = input.replace('-', '+').replace('_', '/')
        std += "=".repeat((4 - std.length % 4) % 4)
        String(Base64.decode(std, Base64.DEFAULT), Charsets.UTF_8)
    }.getOrNull()

    // CloudFront / Edge-Cache signed cookie -> real manifest prefix.
    private fun extractPolicyResource(signCookie: String): String? {
        if (signCookie.isBlank()) return null
        Regex("Edge-Cache-Cookie=urlprefix=([^:;\\s]+)").find(signCookie)?.let { match ->
            val decoded = base64UrlDecode(match.groupValues[1]) ?: return null
            return decoded.trimEnd('/') + "/index.mpd"
        }
        val policyRaw = Regex("CloudFront-Policy=([^;]+)").find(signCookie)?.groupValues?.get(1)
            ?: return null
        val normalized = policyRaw.replace('-', '+').replace('~', '/').replace('_', '=')
        val policy = base64UrlDecode(normalized) ?: base64UrlDecode(policyRaw) ?: return null
        val resource = runCatching {
            JSONObject(policy).optJSONArray("Statement")?.optJSONObject(0)?.optString("Resource")
        }.getOrNull() ?: return null
        val trimmed = resource.trimEnd('*', '/')
        return if (trimmed.endsWith(".mpd", true)) trimmed else "$trimmed/index.mpd"
    }

    // phisher-style decoy filter: 23s bumper, /preview/ page, known decoy id.
    private fun isDecoyStream(node: JSONObject, url: String): Boolean {
        if (url.contains("/preview/", true)) return true
        if (url.contains("b164fbfb4347792950bdfbfb563d39d9", true)) return true
        if (url.contains("macdn.aoneroom.com/other/", true)) return true
        val duration = node.optLong("duration", 0L)
        return duration in 1..300
    }

    private suspend fun fetchNativeStreams(subjectId: String, season: Int, episode: Int): List<JSONObject> {
        for (path in PLAY_INFO_PATHS) {
            val query = "/wefeed-mobile-bff/subject-api/$path?subjectId=$subjectId&se=$season&ep=$episode"
            for (host in API_HOSTS) {
                val data = apiGetAt(host, query)?.optJSONObject("data")
                val streams = data?.arr("streams") ?: emptyList()
                if (streams.isNotEmpty()) return streams
                val vip = apiGetAt(host, "$query&isVip=true")?.optJSONObject("data")?.arr("streams")
                    ?: emptyList()
                if (vip.isNotEmpty()) return vip
            }
        }
        return emptyList()
    }

    private suspend fun emitNativeStream(
        label: String,
        node: JSONObject,
        callback: (ExtractorLink) -> Unit,
    ): Boolean {
        val rawUrl = node.optString("url")
        if (!playable(rawUrl) || isDecoyStream(node, rawUrl)) return false
        val signCookie = node.optString("signCookie")
        val finalUrl = extractPolicyResource(signCookie) ?: rawUrl
        val format = node.optString("format")
        val type = linkType(format, finalUrl)
        val quality = node.quality()
        val suffix = when (type) {
            ExtractorLinkType.DASH -> "DASH"
            ExtractorLinkType.M3U8 -> "HLS"
            else -> "MP4"
        }
        val signHeaderKey = node.optString("signHeaderKey").ifBlank { "Cookie" }
        val headers = mutableMapOf("User-Agent" to UA_WEB)
        if (signCookie.isNotBlank()) headers[signHeaderKey] = signCookie

        callback(newExtractorLink(
            source = name,
            name = "$name $label ${if (quality > 0) "${quality}p" else "auto"} ($suffix)",
            url = finalUrl,
            type = type,
        ) {
            this.quality = if (quality > 0) quality else Qualities.Unknown.value
            this.headers = headers
        })
        return true
    }

    private fun hasH5Streams(data: JSONObject): Boolean =
        listOf("dash", "hls", "streams").any { (data.optJSONArray(it)?.length() ?: 0) > 0 }

    private suspend fun h5Play(origin: String, audio: Audio, season: Int, episode: Int): JSONObject? {
        val query = "subject/play?subjectId=${audio.subjectId}&se=$season&ep=$episode&detailPath=${audio.detailPath}" +
            "&streamSignType=1&supportCodecs%5Bhevc%5D=1&supportCodecs%5Bh264%5D=1"
        val refererPath = "movies/${audio.detailPath}?id=${audio.subjectId}" +
            "&type=/movie/detail&detailSe=&detailEp=&lang=en"
        for (host in h5Hosts(origin)) {
            val data = h5Get(host, query, "$host/$refererPath")?.optJSONObject("data") ?: continue
            if (!hasH5Streams(data)) continue
            h5Host = host
            return data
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

        val subject = dataOf("/wefeed-mobile-bff/subject-api/get?subjectId=$id") ?: return false
        val detailUrl = subject.optString("detailUrl")
        val detailPath = detailUrl.substringAfterLast("/").ifBlank { id }
        val origin = runCatching { URI(detailUrl) }.getOrNull()
            ?.let { "${it.scheme}://${it.host}" }
            ?.takeIf { it.startsWith("http") }
            ?: H5_API

        var found = false
        val seen = mutableSetOf<String>()
        val captionPairs = LinkedHashSet<Pair<String, String>>()

        suspend fun emitPlay(audio: Audio, play: JSONObject) {
            val groups = listOf(
                "dash" to "DASH",
                "hls" to "HLS",
                "streams" to "",
            )
            for ((key, format) in groups) {
                play.optJSONArray(key)?.objects()?.forEach { node ->
                    val url = node.optString("url")
                    if (url.isBlank() || !seen.add(url)) return@forEach
                    val fmt = format.ifBlank { node.optString("format").ifBlank { "MP4" } }
                    if (emitStream(origin, audio.label, node, fmt, callback)) found = true
                    val streamId = node.optString("id")
                    if (streamId.isNotBlank()) captionPairs += audio.subjectId to streamId
                }
            }
        }

        // Original audio and the dub-path lookup start together, so the first
        // playable links appear after one round-trip instead of two.
        val original = Audio(id, "Original", detailPath)
        val allAudios = mutableListOf(original)
        coroutineScope {
            val dubPathsDeferred = async { fetchDubPaths(origin, detailPath) }
            val originalDeferred = async { h5Play(origin, original, season, episode) }

            originalDeferred.await()?.let { emitPlay(original, it) }

            val dubPaths = dubPathsDeferred.await()
            val audios = subject.arr("dubs").mapNotNull { dub ->
                val sid = dub.optString("subjectId")
                if (sid.isBlank() || sid == id) return@mapNotNull null
                val label = dub.optString("lanName")
                    .replace("dub", "Audio", ignoreCase = true)
                    .ifBlank { "Audio" }
                Audio(sid, label, dubPaths[sid] ?: detailPath)
            }.distinctBy { it.subjectId }
            allAudios += audios

            // Every dub language is requested in parallel (small batches to stay
            // friendly to the API); results are emitted as soon as each arrives.
            for (chunk in audios.chunked(4)) {
                coroutineScope {
                    val jobs = chunk.map { audio -> async { audio to h5Play(origin, audio, season, episode) } }
                    for (job in jobs) {
                        val (audio, play) = job.await()
                        if (play != null) emitPlay(audio, play)
                    }
                }
            }
        }

        // Native mobile pipeline (play-info/v2 -> play-info). Used as a fallback:
        // guest tokens normally return only the 23s bumper, which is filtered.
        if (!found) {
            for (audio in allAudios) {
                fetchNativeStreams(audio.subjectId, season, episode).forEach { node ->
                    val url = node.optString("url")
                    if (url.isNotBlank() && seen.add(url) && emitNativeStream(audio.label, node, callback)) {
                        found = true
                    }
                    val streamId = node.optString("id")
                    if (streamId.isNotBlank()) captionPairs += audio.subjectId to streamId
                }
            }
        }

        if (captionPairs.isNotEmpty()) {
            val files = mutableListOf<SubtitleFile>()
            for (chunk in captionPairs.chunked(6)) {
                coroutineScope {
                    files += chunk.map { (sid, streamId) -> async { fetchCaptions(sid, streamId) } }.awaitAll().flatten()
                }
            }
            files.distinctBy { it.url }.forEach(subtitleCallback)
        }
        return found
    }
}

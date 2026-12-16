package com.allmovieland

import com.lagradost.cloudstream3.MainAPI
import com.lagradost.cloudstream3.Episode
import com.lagradost.cloudstream3.HomePageList
import com.lagradost.cloudstream3.MainPageData
import com.lagradost.cloudstream3.MainPageRequest
import com.lagradost.cloudstream3.HomePageResponse
import com.lagradost.cloudstream3.LoadResponse
import com.lagradost.cloudstream3.Score
import com.lagradost.cloudstream3.SearchResponse
import com.lagradost.cloudstream3.SubtitleFile
import com.lagradost.cloudstream3.TvType
import com.lagradost.cloudstream3.app
import com.lagradost.cloudstream3.newEpisode
import com.lagradost.cloudstream3.newHomePageResponse
import com.lagradost.cloudstream3.newMovieLoadResponse
import com.lagradost.cloudstream3.newMovieSearchResponse
import com.lagradost.cloudstream3.newTvSeriesLoadResponse
import com.lagradost.cloudstream3.utils.ExtractorLink
import com.lagradost.cloudstream3.utils.ExtractorLinkType
import com.lagradost.cloudstream3.utils.loadExtractor
import com.lagradost.cloudstream3.utils.newExtractorLink
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder

/**
 * AllMovieLand — clean rebuild of the JSON app backend (mapi.elochkaigolochla.com).
 *
 * No donation dialog, no ad webview, no affiliate popup: only catalogue,
 * search, details and the media urls the app itself plays.
 *
 *   catalogue  /api/v1/catalog                     -> result.full[].movies[]
 *   rows       /api/v1/catalog/{id}/movies?page=   -> results[]
 *   search     /api/v1/new-search/movies?title=
 *   details    /api/v1/movies/{id}                 -> result (player[] inside)
 *
 * Player entries are either `m3u8` (direct HLS, mostly Hindi tracks) or
 * `iframe` (the site's own player page, handed to CloudStream's extractors).
 */
class AllMovieLandProvider : MainAPI() {

    override var mainUrl = "https://mapi.elochkaigolochla.com"
    override var name = "AllMovieLand"
    override var lang = "hi"
    override val hasMainPage = true
    override val supportedTypes = setOf(TvType.Movie, TvType.TvSeries, TvType.Cartoon)

    override val mainPage = listOf(MainPageData("Home", "home", false))

    /** Row labels in the order the app shows them, Bollywood and Indian first. */
    private val rowOrder = listOf(
        "Bollywood movies",
        "Bollywood series",
        "Last arriving",
        "Popular movies and TV series",
        "Hollywood movies",
        "Hollywood series",
        "Cartoons",
        "Erotic movies",
    )

    private val rowTitles = mapOf(
        "Bollywood movies" to "🎬 Bollywood Movies",
        "Bollywood series" to "📺 Bollywood Series",
        "Last arriving" to "🆕 Last Arriving",
        "Popular movies and TV series" to "🔥 Popular",
        "Hollywood movies" to "🎥 Hollywood Movies",
        "Hollywood series" to "📺 Hollywood Series",
        "Cartoons" to "🧸 Cartoons",
        "Erotic movies" to "🔞 Erotic Movies",
    )

    // ------------------------------------------------------------------ home

    override suspend fun getMainPage(
        page: Int,
        request: MainPageRequest,
    ): HomePageResponse {
        if (page > 1) return newHomePageResponse(request.name, emptyList(), false)
        val rows = runCatching { buildRows() }.getOrDefault(emptyList())
        return newHomePageResponse(rows, false)
    }

    private suspend fun buildRows(): List<HomePageList> {
        val body = app.get("$mainUrl/api/v1/catalog").text
        val full = JSONObject(body).getJSONObject("result").getJSONArray("full")
        val cats = (0 until full.length()).map { full.getJSONObject(it) }

        val ordered = cats.sortedBy { cat ->
            val index = rowOrder.indexOf(cat.optString("name"))
            if (index < 0) rowOrder.size else index
        }

        return ordered.mapNotNull { cat ->
            val name = cat.optString("name")
            val movies = cat.optJSONArray("movies") ?: return@mapNotNull null
            val items = movies.objects().mapNotNull { it.toSearchResponse() }
            if (items.isEmpty()) return@mapNotNull null
            HomePageList(rowTitles[name] ?: name, items)
        }
    }

    // ---------------------------------------------------------------- search

    override suspend fun search(query: String): List<SearchResponse> {
        if (query.isBlank()) return emptyList()
        val url = "$mainUrl/api/v1/new-search/movies?title=" +
            URLEncoder.encode(query.trim(), "UTF-8") + "&limit=40"
        val body = runCatching { app.get(url).text }.getOrNull() ?: return emptyList()
        val arr = runCatching { JSONObject(body).optJSONArray("results") }.getOrNull()
            ?: return emptyList()
        return arr.objects().mapNotNull { it.toSearchResponse() }
    }

    // ------------------------------------------------------------------ load

    @Suppress("DEPRECATION_ERROR")
    override suspend fun load(url: String): LoadResponse? {
        val id = url.trimEnd('/').substringAfterLast('/').toIntOrNull() ?: return null
        val body = runCatching { app.get("$mainUrl/api/v1/movies/$id").text }.getOrNull()
            ?: return null
        val res = runCatching { JSONObject(body).getJSONObject("result") }.getOrNull()
            ?: return null

        val title = res.optString("title_en").ifBlank { res.optString("title_ru") }
            .ifBlank { return null }
        val poster = res.optString("poster").takeIf { it.startsWith("http") }
        val plot = res.optString("description").takeIf { it.isNotBlank() && it != "null" }
        val year = res.optInt("year").takeIf { it in 1900..2100 }
        val tags = res.optJSONArray("genres").strings()
        val rating = res.optJSONObject("ratings")
            ?.optJSONObject("mlab")?.optDouble("rating", 0.0)
            ?.takeIf { it > 0 }?.times(10)?.toInt()
        val duration = res.optInt("duration").takeIf { it > 0 }
        val isSerial = res.optString("type").equals("serial", true)

        return if (isSerial) {
            val episodes = serialEpisodes(res, id)
            newTvSeriesLoadResponse(title, url, TvType.TvSeries, episodes) {
                this.posterUrl = poster
                this.plot = plot
                this.year = year
                this.tags = tags
                this.duration = duration
                this.score = rating?.let { Score.fromOld(it) }
            }
        } else {
            newMovieLoadResponse(title, url, TvType.Movie, id.toString()) {
                this.posterUrl = poster
                this.plot = plot
                this.year = year
                this.tags = tags
                this.duration = duration
                this.score = rating?.let { Score.fromOld(it) }
            }
        }
    }

    /**
     * The API leaves `serial_episodes` empty for most shows, so the detail
     * player list is used: every server becomes one playable episode entry.
     */
    private fun serialEpisodes(res: JSONObject, id: Int): List<Episode> {
        val players = res.optJSONArray("player").objects()
        if (players.isEmpty()) {
            return listOf(newEpisode("$id") { this.name = "Full" })
        }
        return players.mapIndexed { index, p ->
            val translator = p.optString("translator").ifBlank { "Server ${index + 1}" }
            newEpisode("$id") { this.name = translator }
        }
    }

    // ----------------------------------------------------------------- links

    override suspend fun loadLinks(
        data: String,
        isCasting: Boolean,
        subtitleCallback: (SubtitleFile) -> Unit,
        callback: (ExtractorLink) -> Unit,
    ): Boolean {
        val id = data.substringAfterLast('/').toIntOrNull() ?: return false
        val body = runCatching { app.get("$mainUrl/api/v1/movies/$id").text }.getOrNull()
            ?: return false
        val res = runCatching { JSONObject(body).getJSONObject("result") }.getOrNull()
            ?: return false
        val players = res.optJSONArray("player").objects()
        if (players.isEmpty()) return false

        var found = false
        for (p in players) {
            val url = p.optString("url").takeIf { it.startsWith("http") } ?: continue
            val translator = p.optString("translator").ifBlank { "Server" }
            val quality = qualityOf(p.optString("quality"))
            val isHls = p.optString("source").equals("m3u8", true) ||
                url.contains(".m3u8", true)

            if (isHls) {
                callback(
                    newExtractorLink(
                        source = name,
                        name = "$name · $translator",
                        url = url,
                        type = ExtractorLinkType.M3U8,
                    ) {
                        this.quality = quality
                        this.headers = mapOf(
                            "User-Agent" to UA,
                            "Referer" to "https://allmovielandapp.app/",
                        )
                    }
                )
                found = true
            } else {
                runCatching {
                    loadExtractor(url, "https://allmovielandapp.app/", subtitleCallback, callback)
                }
                found = true
            }
        }
        return found
    }

    // ---------------------------------------------------------------- helpers

    private fun JSONObject.toSearchResponse(): SearchResponse? {
        val id = optInt("kinopoisk_id").takeIf { it > 0 }
            ?: optInt("id").takeIf { it > 0 } ?: return null
        val title = optString("title_en").ifBlank { optString("title_ru") }
            .ifBlank { return null }
        val isSerial = optString("type").equals("serial", true)
        val type = if (isSerial) TvType.TvSeries else TvType.Movie
        return newMovieSearchResponse(title, "$mainUrl/movie/$id", type) {
            this.posterUrl = optString("poster").takeIf { it.startsWith("http") }
            this.year = optInt("year").takeIf { it in 1900..2100 }
        }
    }

    private fun qualityOf(raw: String): Int = when {
        raw.contains("2160") || raw.contains("4k", true) -> 2160
        raw.contains("1080") -> 1080
        raw.contains("720") || raw.equals("HD", true) -> 720
        raw.contains("480") -> 480
        raw.contains("360") -> 360
        else -> 0
    }

    private fun JSONArray?.objects(): List<JSONObject> {
        if (this == null) return emptyList()
        return (0 until length()).mapNotNull { optJSONObject(it) }
    }

    private fun JSONArray?.strings(): List<String> {
        if (this == null) return emptyList()
        return (0 until length()).mapNotNull { index ->
            optJSONObject(index)?.optString("name")?.takeIf { it.isNotBlank() }
        }
    }

    private companion object {
        const val UA = "okhttp/4.12.0"
    }
}

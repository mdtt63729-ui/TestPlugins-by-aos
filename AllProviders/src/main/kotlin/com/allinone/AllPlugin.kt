package com.allinone

import android.content.Context
import com.filmyfly.FilmyFlyProvider
import com.filmyzilla.FilmyZillaProvider
import com.flixfox.FlixFoxProvider
import com.lagradost.cloudstream3.plugins.CloudstreamPlugin
import com.lagradost.cloudstream3.plugins.Plugin
import com.maxq.hub.MaxQHubProvider
import com.maxq.hub.MaxQHubSettings
import com.moviebox.MovieBoxProvider
import com.uhdmovies.UhdMoviesProvider

/**
 * ONE plugin install -> every provider inside this .cs3 is registered:
 *
 *   UHDMovies+   movies/series, 4K + 1080p dual audio
 *   MovieBox     India movies/series (up to 2160p)
 *   MaxQ Hub     Eporner/xHamster/MissAV/BestJavPorn/JavGuru/MxPorn (NSFW)
 *   FilmyFly     movies/series direct links
 *   FilmyZilla   movies/series 4K/1080p
 *   FlixFox      India movies/series/anime (free 480/720; VIP 1080/4K)
 */
@CloudstreamPlugin
class AllInOnePlugin : Plugin() {
    override fun load(context: Context) {
        // MaxQ Hub quality settings (minQuality / strictMax), shown in the
        // extension's settings dialog.
        MaxQHubSettings.remember(context)
        openSettings = { ctx -> MaxQHubSettings.show(ctx) }

        registerMainAPI(UhdMoviesProvider())
        registerMainAPI(MovieBoxProvider())
        registerMainAPI(MaxQHubProvider())
        registerMainAPI(FilmyFlyProvider())
        registerMainAPI(FilmyZillaProvider())
        registerMainAPI(FlixFoxProvider())
    }
}

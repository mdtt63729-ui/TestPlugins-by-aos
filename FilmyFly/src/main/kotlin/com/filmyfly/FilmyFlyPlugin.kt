package com.filmyfly

import android.content.Context
import com.lagradost.cloudstream3.plugins.CloudstreamPlugin
import com.lagradost.cloudstream3.plugins.Plugin

@CloudstreamPlugin
class FilmyFlyPlugin : Plugin() {
    override fun load(context: Context) {
        registerMainAPI(FilmyFlyProvider())
    }
}

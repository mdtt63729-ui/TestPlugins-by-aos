package com.filmyzilla

import android.content.Context
import com.lagradost.cloudstream3.plugins.CloudstreamPlugin
import com.lagradost.cloudstream3.plugins.Plugin

@CloudstreamPlugin
class FilmyZillaPlugin : Plugin() {
    override fun load(context: Context) {
        registerMainAPI(FilmyZillaProvider())
    }
}

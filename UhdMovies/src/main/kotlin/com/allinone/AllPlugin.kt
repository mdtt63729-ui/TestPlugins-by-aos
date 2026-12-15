package com.allinone

import android.content.Context
import com.lagradost.cloudstream3.plugins.CloudstreamPlugin
import com.lagradost.cloudstream3.plugins.Plugin
import com.uhdmovies.UhdMoviesProvider

@CloudstreamPlugin
class AllInOnePlugin : Plugin() {
    override fun load(context: Context) {
        registerMainAPI(UhdMoviesProvider())
    }
}

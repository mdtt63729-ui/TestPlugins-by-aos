package com.allmovieland

import android.content.Context
import com.lagradost.cloudstream3.plugins.CloudstreamPlugin
import com.lagradost.cloudstream3.plugins.Plugin

@CloudstreamPlugin
class AllMovieLandPlugin : Plugin() {
    override fun load(context: Context) {
        registerMainAPI(AllMovieLandProvider())
    }
}

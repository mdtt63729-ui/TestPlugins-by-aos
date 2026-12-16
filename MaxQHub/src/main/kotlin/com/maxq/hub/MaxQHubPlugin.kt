package com.maxq.hub

import android.content.Context
import com.lagradost.cloudstream3.plugins.CloudstreamPlugin
import com.lagradost.cloudstream3.plugins.Plugin

@CloudstreamPlugin
class MaxQHubPlugin : Plugin() {
    override fun load(context: Context) {
        com.maxq.hub.MaxQHubSettings.remember(context)
        openSettings = { ctx -> com.maxq.hub.MaxQHubSettings.show(ctx) }

        registerMainAPI(MaxQHubProvider())
    }
}

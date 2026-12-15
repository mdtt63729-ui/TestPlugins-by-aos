package com.allinone

import android.content.Context
import com.lagradost.cloudstream3.plugins.CloudstreamPlugin
import com.lagradost.cloudstream3.plugins.Plugin
import com.maxq.hub.MaxQHubProvider
import com.maxq.hub.MaxQHubSettings

@CloudstreamPlugin
class AllInOnePlugin : Plugin() {
    override fun load(context: Context) {
        MaxQHubSettings.remember(context)
        openSettings = { ctx -> MaxQHubSettings.show(ctx) }

        registerMainAPI(MaxQHubProvider())
    }
}

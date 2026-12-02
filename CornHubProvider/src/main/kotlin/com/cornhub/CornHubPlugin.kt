package com.cornhub

import android.content.Context
import com.maxq.hub.MaxQHubProvider
import com.maxq.hub.MaxQHubSettings
import com.lagradost.cloudstream3.plugins.CloudstreamPlugin
import com.lagradost.cloudstream3.plugins.Plugin

/**
 * One extension, one visible provider: MaxQ Hub.
 *
 * All sites are aggregated inside [MaxQHubProvider], so home rows and search
 * run together. Blacked and NaughtyAmerica are not registered because they
 * only expose paid previews to guests.
 */
@CloudstreamPlugin
class CornHubPlugin : Plugin() {
    override fun load(context: Context) {
        // MaxQ Hub quality settings (minQuality / strictMax). Providers have no
        // Context, so the values are cached here and refreshed by the dialog.
        MaxQHubSettings.remember(context)
        openSettings = { ctx -> MaxQHubSettings.show(ctx) }

        registerMainAPI(MaxQHubProvider())
    }
}

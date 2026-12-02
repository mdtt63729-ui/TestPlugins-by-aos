package com.cornhub

import android.content.Context
import com.cornhub.providers.BestJavPornProvider
import com.cornhub.providers.BlackedProvider
import com.cornhub.providers.JavGuruProvider
import com.cornhub.providers.MissAvProvider
import com.cornhub.providers.MxPornProvider
import com.cornhub.providers.NaughtyAmericaProvider
import com.cornhub.providers.XHamsterProvider
import com.lagradost.cloudstream3.plugins.CloudstreamPlugin
import com.lagradost.cloudstream3.plugins.Plugin

/**
 * One plugin, seven providers. registerMainAPI appends to the global provider
 * list, so every site below shows up as its own source inside CloudStream.
 */
@CloudstreamPlugin
class CornHubPlugin : Plugin() {
    override fun load(context: Context) {
        registerMainAPI(MissAvProvider())
        registerMainAPI(BestJavPornProvider())
        registerMainAPI(BlackedProvider())
        registerMainAPI(NaughtyAmericaProvider())
        registerMainAPI(JavGuruProvider())
        registerMainAPI(MxPornProvider())
        registerMainAPI(XHamsterProvider())
    }
}

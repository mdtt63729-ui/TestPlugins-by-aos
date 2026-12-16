package com.desi

import android.content.Context
import com.lagradost.cloudstream3.plugins.CloudstreamPlugin
import com.lagradost.cloudstream3.plugins.Plugin

@CloudstreamPlugin
class Desi18Plugin : Plugin() {
    override fun load(context: Context) {
        registerMainAPI(Fsi52Provider())
        registerMainAPI(DesiViral18Provider())
    }
}

package com.example

import android.content.Context
import androidx.appcompat.app.AppCompatActivity
import com.lagradost.cloudstream3.plugins.CloudstreamPlugin
import com.lagradost.cloudstream3.plugins.Plugin

@CloudstreamPlugin
class ExamplePlugin: Plugin() {
    private var activity: AppCompatActivity? = null

    override fun load(context: Context) {
        // register first — anything below must never block registration
        registerMainAPI(ExampleProvider())

        activity = context as? AppCompatActivity

        openSettings = {
            runCatching {
                activity?.let { act ->
                    BlankFragment(this).show(act.supportFragmentManager, "Frag")
                }
            }
        }
    }
}
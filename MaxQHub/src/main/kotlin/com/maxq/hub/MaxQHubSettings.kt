package com.maxq.hub

import android.app.AlertDialog
import android.content.Context
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.RadioButton
import android.widget.RadioGroup
import android.widget.ScrollView
import android.widget.TextView

/**
 * Persisted user preferences for the quality engine.
 *
 * There is no SettingsManager in CloudStream 3, so plugins own their storage.
 * The values are read on every resolve, which means a change takes effect on
 * the next video without reloading the extension.
 */
object MaxQHubSettings {
    private const val PREFS = "maxq_hub_prefs"
    private const val KEY_MIN_QUALITY = "min_quality"
    private const val KEY_STRICT_MAX = "strict_max"

    const val DEFAULT_MIN_QUALITY = 480
    const val DEFAULT_STRICT_MAX = false

    data class Config(
        val minQuality: Int,
        val strictMax: Boolean,
    )

    @Volatile
    private var cached: Config = Config(DEFAULT_MIN_QUALITY, DEFAULT_STRICT_MAX)

    fun config(context: Context): Config {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        return Config(
            minQuality = prefs.getInt(KEY_MIN_QUALITY, DEFAULT_MIN_QUALITY),
            strictMax = prefs.getBoolean(KEY_STRICT_MAX, DEFAULT_STRICT_MAX),
        )
    }

    /** Loads the persisted values into memory. Called from Plugin.load(). */
    fun remember(context: Context) {
        cached = config(context)
    }

    /**
     * Provider code has no Context, so it reads the cached copy. The plugin
     * refreshes it on startup and after the settings dialog saves.
     */
    fun runtime(): Config = cached

    fun show(context: Context) {
        remember(context)
        val density = context.resources.displayMetrics.density
        fun dp(value: Int) = (value * density).toInt()

        val current = config(context)
        val options = listOf(
            0 to "Off - keep every rendition",
            240 to "240p",
            360 to "360p",
            480 to "480p (default)",
            720 to "720p",
            1080 to "1080p",
        )

        val layout = LinearLayout(context).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(20), dp(8), dp(20), dp(8))
        }

        layout.addView(TextView(context).apply {
            text = "Minimum quality"
            textSize = 16f
        })

        val group = RadioGroup(context).apply {
            orientation = LinearLayout.VERTICAL
        }
        options.forEachIndexed { index, (value, label) ->
            group.addView(RadioButton(context).apply {
                id = 1000 + index
                text = label
                isChecked = value == current.minQuality
            })
        }
        layout.addView(group)

        val strictBox = CheckBox(context).apply {
            text = "Strict max - emit only the highest variant"
            isChecked = current.strictMax
        }
        layout.addView(strictBox)

        val hint = TextView(context).apply {
            text = "Links are always sorted highest-first. The floor only removes " +
                "renditions below the selected quality."
            textSize = 13f
            setPadding(0, dp(8), 0, 0)
        }
        layout.addView(hint)

        val scroll = ScrollView(context).apply { addView(layout) }

        AlertDialog.Builder(context)
            .setTitle("MaxQ Hub settings")
            .setView(scroll)
            .setPositiveButton("Save") { _, _ ->
                val index = group.checkedRadioButtonId - 1000
                val minQuality = options.getOrNull(index)?.first ?: current.minQuality
                context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                    .edit()
                    .putInt(KEY_MIN_QUALITY, minQuality)
                    .putBoolean(KEY_STRICT_MAX, strictBox.isChecked)
                    .apply()
                remember(context)
            }
            .setNeutralButton("Reset") { _, _ ->
                context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                    .edit()
                    .putInt(KEY_MIN_QUALITY, DEFAULT_MIN_QUALITY)
                    .putBoolean(KEY_STRICT_MAX, DEFAULT_STRICT_MAX)
                    .apply()
                remember(context)
            }
            .setNegativeButton("Cancel", null)
            .show()
    }
}

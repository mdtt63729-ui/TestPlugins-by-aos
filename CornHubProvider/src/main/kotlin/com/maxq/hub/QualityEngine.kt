package com.maxq.hub

import com.lagradost.cloudstream3.utils.ExtractorLinkType

/**
 * One playable rendition discovered on a source page.
 *
 * [quality] is a normalised vertical resolution (2160, 1080, 720, ...) or 0 when
 * the label was not informative. Unknown variants are kept but sorted last.
 */
data class QualityVariant(
    val url: String,
    val quality: Int,
    val type: ExtractorLinkType,
    val headers: Map<String, String> = emptyMap(),
)

/**
 * Pure quality logic shared by every provider in the extension.
 *
 * The engine is deliberately free of networking so a source only has to hand
 * over the raw renditions it found and let this object sort/filter them.
 */
object QualityEngine {

    /** Resolutions we normalise the common marketing labels to. */
    private val namedLabels = mapOf(
        "8k" to 4320,
        "4k" to 2160,
        "uhd" to 2160,
        "2k" to 1440,
        "qhd" to 1440,
        "fhd" to 1080,
        "fullhd" to 1080,
        "full hd" to 1080,
        "hd" to 720,
        "sd" to 480,
    )

    private val heightPattern = Regex("""(\d{3,4})\s*[pP](?:\d{2})?""")
    private val dimensionsPattern = Regex("""(\d{3,4})\s*[xX]\s*(\d{3,4})""")

    /**
     * Turns a label such as `4K`, `1080p`, `1080p60`, `1920x1080`, `HD` or an
     * `auto`/empty label into an integer height. Returns 0 when nothing useful
     * can be parsed.
     */
    fun normalize(label: String?, url: String? = null): Int {
        val raw = label?.trim()?.lowercase().orEmpty()
        if (raw.isNotEmpty()) {
            heightPattern.find(raw)?.groupValues?.get(1)?.toIntOrNull()?.let { return it }
            dimensionsPattern.find(raw)?.groupValues?.get(2)?.toIntOrNull()?.let { return it }

            val compact = raw.replace(" ", "")
            namedLabels[compact]?.let { return it }

            // A bare number is only trusted when the label is basically just the
            // number, otherwise years and ids get misread as resolutions.
            if (Regex("""^\d{3,4}$""").matches(raw)) return raw.toInt()
        }

        // Fall back to the URL, which usually carries 1080p/720p in the path.
        val link = url.orEmpty()
        if (link.isNotEmpty()) {
            dimensionsPattern.find(link)?.groupValues?.get(2)?.toIntOrNull()?.let { return it }
            heightPattern.find(link)?.groupValues?.get(1)?.toIntOrNull()?.let { return it }
        }

        return 0
    }

    /**
     * Sorts descending by quality, drops duplicate URLs and applies the user
     * settings.
     *
     * @param minQuality 0 disables the floor, otherwise anything with a known
     *        quality below the floor is removed. Unknown (0) qualities survive.
     * @param strictMax when true only the single best variant is returned. This
     *        stops the player from silently dropping to a lower rendition.
     */
    fun select(
        variants: List<QualityVariant>,
        minQuality: Int,
        strictMax: Boolean,
    ): List<QualityVariant> {
        val seen = HashSet<String>()
        val cleaned = variants.asSequence()
            .filter { it.url.isNotBlank() }
            .filter { seen.add(it.url.substringBefore('#')) }
            .filter { minQuality <= 0 || it.quality <= 0 || it.quality >= minQuality }
            .sortedWith(
                compareByDescending<QualityVariant> { it.quality }
                    // Prefer a direct file over an HLS manifest at equal quality.
                    .thenBy { if (it.type == ExtractorLinkType.M3U8) 1 else 0 }
                    .thenBy { it.url }
            )
            .toList()

        return if (strictMax) cleaned.take(1) else cleaned
    }
}

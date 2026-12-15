package com.allinone

/**
 * Forces every poster/backdrop/logo URL to the biggest file the host serves.
 *
 * Handles:
 *  - TMDB        /t/p/w185|w342|w500|w780/  -> /t/p/original/
 *  - Metahub     /poster|background|logo/small|medium|large/ -> /original/
 *  - IMDb/Amazon ..._V1_QL75_UX190_CR0,0,190,281_.jpg -> ..._V1_.jpg
 *  - WordPress   name-300x450.jpg -> name.jpg
 *  - Alibaba OSS ?x-oss-process=image/resize,w_300 -> removed (full object)
 */
object PosterQuality {

    private val tmdbPath = Regex(
        """/t/p/(?:w\d+|h\d+|original)/""",
        RegexOption.IGNORE_CASE,
    )

    private val metahubPath = Regex(
        """(https?://images\.metahub\.space/)(poster|background|logo)/(?:small|medium|large|original)/""",
        RegexOption.IGNORE_CASE,
    )

    private val wordpressSize = Regex(
        """-\d{2,4}x\d{2,4}(?=\.(?:jpe?g|png|webp|avif)(?:[?#]|$))""",
        RegexOption.IGNORE_CASE,
    )

    private val ossResize = Regex(
        """([?&])x-oss-process=image/resize,[^&]*""",
        RegexOption.IGNORE_CASE,
    )

    fun upgrade(url: String?): String? {
        if (url.isNullOrBlank()) return url
        var u = url.trim()

        u = u.replace(tmdbPath, "/t/p/original/")
        u = metahubPath.replace(u) { m -> "${m.groupValues[1]}${m.groupValues[2]}/original/" }

        if (u.contains("media-amazon.com", true) || u.contains("media-imdb.com", true)) {
            val i = u.indexOf("._V1_")
            if (i > 0) u = u.substring(0, i) + "._V1_.jpg"
        }

        u = wordpressSize.replace(u, "")
        u = ossResize.replace(u, "")
        if (u.endsWith("?") || u.endsWith("&")) u = u.dropLast(1)

        return u
    }

    /** Same as [upgrade] but keeps the original when the input is not a URL. */
    fun upgradeIfUrl(url: String?): String? =
        if (url != null && url.startsWith("http")) upgrade(url) else url
}

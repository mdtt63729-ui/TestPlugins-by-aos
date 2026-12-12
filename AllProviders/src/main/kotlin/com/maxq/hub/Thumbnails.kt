package com.maxq.hub

/**
 * Upgrades listing thumbnails to the largest file the host exposes.
 *
 * - xHamster CDN appends a width token (`_240`, `_450`, `_1000`); `_1000` is
 *   the largest variant (higher values return 403).
 * - WordPress-style sources store resized copies (`-300x169`); removing the
 *   suffix points at the original full-resolution upload.
 */
object Thumbnails {

    private val xhamsterSize = Regex(
        """_\d{2,4}(?:x\d{2,4})?(?=\.(?:jpe?g|webp|png)(?:\?|$))""",
        RegexOption.IGNORE_CASE,
    )

    private val wordpressSize = Regex(
        """-\d{2,4}x\d{2,4}(?=\.(?:jpe?g|webp|png)(?:\?|$))""",
        RegexOption.IGNORE_CASE,
    )

    /**
     * Eporner listing thumbs look like
     * `.../thumbs/static4/9/98/988/9884308/4_360.jpg`. The same frame is
     * available from imggen at 1920x1080.
     */
    private val epornerThumb = Regex(
        """/thumbs/[^"']*?/(\d{4,})/(\d{1,3})_\d{2,4}\.(?:jpe?g|webp|png)""",
        RegexOption.IGNORE_CASE,
    )

    fun upgrade(url: String?): String? {
        if (url.isNullOrBlank()) return url

        var result = url
        epornerThumb.find(result)?.let { match ->
            return "https://imggen.eporner.com/" +
                "${match.groupValues[1]}/1920/1080/${match.groupValues[2]}.jpg"
        }

        if (result.contains("xhmediacdn", ignoreCase = true) ||
            result.contains("xhcdn", ignoreCase = true)
        ) {
            result = xhamsterSize.replace(result, "_1000")
        }
        result = wordpressSize.replace(result, "")
        return result
    }
}

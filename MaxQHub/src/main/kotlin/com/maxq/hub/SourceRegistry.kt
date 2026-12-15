package com.maxq.hub

/**
 * The v1 source matrix, ordered by priority.
 *
 * Trailer-only studios (Blacked, Tushy, Deeper, Vixen, Slayed) are intentionally
 * absent: they never expose a full scene for free, and the full studio rips are
 * reached through SxyPrn / Porntrex / SpankBang instead.
 *
 * [implemented] is updated as milestones land. The registry is the single place
 * to add a provider so settings, documentation and future filtering agree.
 */
object SourceRegistry {

    enum class Priority { P0, P1, P2, P3 }

    data class SourceInfo(
        val id: String,
        val name: String,
        val baseUrl: String,
        val priority: Priority,
        val method: String,
        val implemented: Boolean = false,
    )

    val sources: List<SourceInfo> = listOf(
        SourceInfo("eporner", "Eporner", "https://www.eporner.com", Priority.P0, "XHR JSON -> mp4", true),
        SourceInfo("hqporner", "HQPorner", "https://hqporner.com", Priority.P0, "HTML -> mp4"),
        SourceInfo("txxx", "TXXX", "https://txxx.com", Priority.P0, "HTML -> mp4"),
        SourceInfo("sexvid", "SexVid", "https://sexvid.xxx", Priority.P0, "HTML -> mp4"),
        SourceInfo("sxyprn", "SxyPrn", "https://sxyprn.com", Priority.P0, "POST search -> mp4"),
        SourceInfo("porntrex", "Porntrex", "https://www.porntrex.com", Priority.P1, "m3u8 + token"),
        SourceInfo("spankbang", "SpankBang", "https://spankbang.com", Priority.P1, "tokenised m3u8"),
        SourceInfo("pornone", "PornOne", "https://pornone.com", Priority.P1, "API"),
        SourceInfo("beeg", "Beeg", "https://beeg.com", Priority.P2, "m3u8"),
        SourceInfo("mydesi", "Mydesi", "https://mydesi.net", Priority.P1, "HTML -> mp4"),
        SourceInfo("ixiporn", "IxiPorn", "https://ixiporn.com", Priority.P2, "HTML -> mp4"),
        SourceInfo("desisexvideos", "DesiSexVideos", "https://desisexvideos.com", Priority.P2, "HTML -> mp4"),
        SourceInfo("maalmasti", "Maalmasti", "https://maalmasti.com", Priority.P2, "HTML -> mp4"),
        SourceInfo("pornhub", "PornHub", "https://www.pornhub.com", Priority.P1, "signed HLS + Cloudflare"),
        SourceInfo("xvideos", "XVideos", "https://www.xvideos.com", Priority.P2, "token m3u8 + cookies"),
        SourceInfo("xnxx", "XNXX", "https://www.xnxx.com", Priority.P2, "token m3u8"),
        SourceInfo("xhamster", "xHamster", "https://xhamster.com", Priority.P2, "Cloudflare + token", true),
        SourceInfo("aylo", "RedTube / YouPorn", "https://www.redtube.com", Priority.P3, "token"),
    )
}

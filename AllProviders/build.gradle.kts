version = 4

dependencies {
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2")
}

cloudstream {
    description = "FlixFox - India movies/series/anime (480/720 free, VIP 1080/4K)"
    authors = listOf("aos", "Kai")
    status = 1
    tvTypes = listOf("Movie", "TvSeries", "Anime")
    requiresResources = false
    language = "en"
    iconUrl = "https://flixfox.com/favicon.ico"
}

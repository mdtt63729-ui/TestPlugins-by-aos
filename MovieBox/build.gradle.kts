version = 4

dependencies {
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2")
}

cloudstream {
    description = "MovieBox - Indian movies & series up to 2160p"
    authors = listOf("aos", "Kai")
    status = 1
    tvTypes = listOf("Movie", "TvSeries")
    requiresResources = false
    language = "en"
    iconUrl = "https://fcn.flwok.com/movieType/movie.webp"
}

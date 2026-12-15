version = 4

dependencies {
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2")
}

cloudstream {
    description = "FilmyFly - Hindi movies & series direct links"
    authors = listOf("aos", "Kai")
    status = 1
    tvTypes = listOf("Movie", "TvSeries", "Anime")
    requiresResources = false
    language = "en"
    iconUrl = "https://fcn.flwok.com/movieType/movie.webp"
}

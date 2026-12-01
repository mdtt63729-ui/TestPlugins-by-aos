dependencies {
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.recyclerview:recyclerview:1.3.2")
}

// Use an integer for version numbers
version = 1

cloudstream {
    description = "UHDMovies + 4KHDHub — 4K/1080p dual audio, HubCloud/GDrive"
    authors = listOf("aos")

    /**
    * Status int as one of the following:
    * 0: Down
    * 1: Ok
    * 2: Slow
    * 3: Beta-only
    **/
    status = 3

    tvTypes = listOf("Movie", "TvSeries")

    requiresResources = true
    language = "hi"

    iconUrl = "https://uhdmovies.ceo/wp-content/uploads/2021/03/mobile-logo-uhdmovies.png"
}

android {
    buildFeatures {
        buildConfig = true
        viewBinding = true
    }
}
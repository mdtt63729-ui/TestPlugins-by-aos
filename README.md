# CloudStream All-in-One

`AllProviders` builds one `.cs3` plugin that registers six CloudStream provider APIs in a single install.

## Included providers

| Provider | Source | Coverage |
|---|---|---|
| UHDMovies+ | `com.uhdmovies` | Movies and series, including available 4K/1080p streams |
| MovieBox | `com.moviebox` | Movies and series |
| MaxQ Hub | `com.maxq.hub` | Eporner, xHamster, MissAV, BestJavPorn, JavGuru and MxPorn (adult/NSFW sources) |
| FilmyFly | `com.filmyfly` | Movies and series |
| FilmyZilla | `com.filmyzilla` | Movies and series |
| FlixFox | `com.flixfox` | Indian movies, series and anime |

`AllProviders/src/main/kotlin/com/allinone/AllPlugin.kt` registers these six provider APIs. MaxQ Hub includes adult content; see the note below.

## Build

Use JDK 17 and Android SDK 35, then run from the repository root:

```bash
./gradlew :AllProviders:make
```

The artifact is generated under `AllProviders/build/`. Pushing source changes to `master` runs the repository's existing GitHub Actions workflow, which builds the plugin and merges its manifest entry into the shared `builds/plugins.json` index.

## Install from the shared repository

Add the repository using its `repo.json` entrypoint:

`https://raw.githubusercontent.com/mdtt63729-ui/TestPlugins-by-aos/master/repo.json`

The shared plugin index is:

`https://raw.githubusercontent.com/mdtt63729-ui/TestPlugins-by-aos/builds/plugins.json`

The existing merge workflow preserves previously published plugins and adds `AllProviders` as another entry; it does not remove the standalone provider artifacts already in the shared index.

## Adult-content notice

MaxQ Hub exposes adult/NSFW sources. The provider code does not implement a separate age-verification gate; use only where lawful and age-appropriate, and rely on the CloudStream app's controls where available.

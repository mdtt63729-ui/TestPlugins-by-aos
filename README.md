# FilmyFly — CloudStream 3 extension

Provider for `https://filmyfly.haus`. Movies and web series, with direct
ad-free links.

## What it does

1. **Latest / categories** — reads the site's own JSON feed
   (`webfind.filmyflydla.space`) for the Latest row, and scrapes the category
   pages for the rest.
2. **Search** — hits the same JSON API (`/search?q=`), so it works even when the
   HTML search page is JS-only.
3. **Detail** — title, poster, plot, year, genre, duration, cast.
4. **Links** — resolves the `linkmake.in` shortener, walks each quality page on
   `filesdl.in`, and returns the signed direct `r2.dev` `.mkv`/`.mp4` URL.
   No ad-laden page is opened in the player. `/drive/` pages sit behind a
   JS V-DDoS challenge and are skipped; the `/cloud/` pages carry the same files.

## Project layout

```
build.gradle.kts                 shared build config
settings.gradle.kts              auto-includes every provider folder
FilmyFlyProvider/
  build.gradle.kts               plugin metadata (name, language, icon)
  src/main/AndroidManifest.xml
  src/main/kotlin/com/filmyfly/
    FilmyFlyPlugin.kt            @CloudstreamPlugin entry point
    FilmyFlyProvider.kt          MainAPI implementation
repo.json                        repository manifest for CloudStream
.github/workflows/build.yml      CI: builds .cs3 + plugins.json
```

## Build

The `.cs3` is not built on the phone. This project is on the `filmyfly-cs3` branch. Push changes to that branch or
run the **Build** workflow (`Actions → Build → Run workflow`). It publishes
the compiled `.cs3` and `plugins.json` to the `builds` branch.

Local build, if you ever want it:

```
./gradlew make makePluginsJson
```

Output: `FilmyFlyProvider/build/*.cs3`.

## Install

Move the built `.cs3` to the phone and load it from CloudStream
`Settings → Extensions → Install from local file`, or add this repo as a
repository URL (edit `repo.json` with your own `builds/plugins.json` link).

## Site domains

`mainUrl` is pinned to `filmyfly.haus`. If the site rotates its domain, change
`MAIN` in `FilmyFlyProvider.kt` and the `matches`/host entries used by the
build, then rebuild.

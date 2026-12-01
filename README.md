# FilmyZilla — CloudStream 3 extension

Provider for `https://filmyzilla.digital`. Movies and web series with direct,
ad-free HD links and high-resolution TMDB posters.

## Why the `.digital` domain

The older `filmyzilla92.com` site was checked first, but every download on it
goes `/server/.. -> /verified/.. -> /dl/..` and is locked behind a Cloudflare
Turnstile challenge. A POST without a valid token returns
`403 Please complete the Cloudflare verification.`, so an app cannot get a
playable URL from it. Its posters are also only 190x350.

`filmyzilla.digital` is the same FilmyZilla brand on a modern CMS, with the
same kind of catalog, working direct links, and TMDB posters (upgraded to
`w780` here).

## What it does

1. **Home rows** — Latest Releases, Most Popular, Web Series, and 11 genres
   (Bollywood, Hollywood, South, Action, Comedy, Thriller, Romance, Horror,
   Drama, Animation, Crime). Each row is paginated.
2. **Search** — the site's own `/search?q=` page.
3. **Detail** — title, poster, plot, year, genre tags, and cast.
4. **Links** — reads each `/download-prepare?url=...&quality=...` anchor,
   decodes the double-encoded host URL, then resolves:
   - `hubcdn.club/file/<id>` -> signed `r2.dev` direct file
   - `hubcloud.mov/drive/<id>` -> `hbplay` -> signed
     `r2.cloudflarestorage.com` direct file
   Only the final direct video URL is handed to the player, never an
   ad-laden landing page.
5. **Web series** — download links are grouped per episode (`Episode N`), so
   each episode shows its own qualities.

## Project layout

```
build.gradle.kts                 shared build config
settings.gradle.kts              auto-includes every provider folder
FilmyZillaProvider/
  build.gradle.kts               plugin metadata (name, language, icon)
  src/main/AndroidManifest.xml
  src/main/kotlin/com/filmyzilla/
    FilmyZillaPlugin.kt          @CloudstreamPlugin entry point
    FilmyZillaProvider.kt        MainAPI implementation
repo.json                        repository manifest for CloudStream
.github/workflows/build.yml      CI: builds .cs3 + plugins.json
```

## Build

The `.cs3` is not built on the phone. Push this folder to a GitHub repo, then
run the **Build** workflow (`Actions → Build → Run workflow`). It publishes the
compiled `.cs3` and `plugins.json` to the `builds` branch.

Local build, if you ever want it:

```bash
./gradlew make makePluginsJson
# output: build/*.cs3
```

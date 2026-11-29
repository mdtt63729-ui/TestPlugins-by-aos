# MovieBox for CloudStream 3

`moviebox cs3` — MovieBox provider (movies + TV series) for CloudStream 3.
Ei folder ta demo repo `mdtt63729-ui/TestPlugins-by-aos` er **Moviebox** branch er
full replacement. `ExampleProvider` bad diye sudhu `MovieBoxProvider` rakha hoyeche.

## Ki ki ache

```
MovieBoxProvider/
  build.gradle.kts
  src/main/AndroidManifest.xml
  src/main/kotlin/com/moviebox/MovieBoxPlugin.kt
  src/main/kotlin/com/moviebox/MovieBoxProvider.kt
build.gradle.kts
settings.gradle.kts
gradle.properties
gradlew / gradlew.bat / gradle/wrapper/
.github/workflows/build.yml
repo.json
```

## Provider features

- India-first: primary host `api.inmoviebox.com`, `region=IN`, timezone
  `Asia/Kolkata`
- Home: `tab-operating` Movie tab (`tabId=2` — Banner, Box Office, Fan
  Favorites, etc.)
- Extra rows: Indian Movies, Indian TV Series, Indian Trending
  (`subject-api/list`, `country=India`), global Trending (`tab/ranking-list`),
  Movies / TV Series
- Search: `subject-api/search`
- Detail + seasons: `subject-api/get`, `subject-api/season-info`
- Movie streams: `resourceDetectors[].downloadUrl` (direct MP4) and
  `play-info/v2`
- Series streams: web H5 player `/wefeed-h5api-bff/subject/play`
  (mobile `play-info` series er jonno shudhu 23s bumper dey, tai bad)
- Subtitles: `extCaptions` / `get-stream-captions`
- Signed gateway: `x-client-token`, `x-tr-signature` (HMAC-MD5), anonymous
  `x-user` token auto bootstrap

## Push / build korar niyom

1. GitHub repo te `Moviebox` branch e ei folder er **shob file** replace koro
   (`ExampleProvider` folder ta delete korte paro, dorkar nai).
2. Commit + push to `Moviebox`.
3. GitHub Actions nijei build korbe:
   - `./gradlew make makePluginsJson`
   - `.cs3` + `plugins.json` `builds` branch e push korbe.
4. CloudStream app e repo add koro:
   `https://raw.githubusercontent.com/mdtt63729-ui/TestPlugins-by-aos/builds/plugins.json`
   (ba `repo.json` link ta)
5. Plugin install koro -> **MovieBox** provider pabe.

Local build (optional):

```bash
./gradlew MovieBoxProvider:make
```

## Note

- MovieBox er mobile API anonymous token diye chole. Token expire hole provider
  nijei `tab-operating` / `visitor-login` theke notun token ney.
- Primary host `api.inmoviebox.com` (India). Fail korle `api6`, `api5`, `api4`,
  `api4sg`, `api3` auto try kore.
- Series er H5 host: `movie-box.co`, `moviebox.ph`, `movieboxhd.net` — je ta
  reachable sei ta try kore.

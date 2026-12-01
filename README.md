# MovieBox for CloudStream 3

`moviebox cs3` — MovieBox India provider (movies + TV series) for CloudStream 3.
Ei folder ta demo repo `mdtt63729-ui/TestPlugins-by-aos` er **master** branch er
full replacement.

API/signing/playback `CNCVerse/MovieBoxProviderIN.cs3` (v55) er sathe **exact
same** — REA (artifact graph) + dex (jadx/baksmali) + live probe diye verified.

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

## Provider features (IN v55 API)

- Host: `api3.aoneroom.com`, `region=IN`, timezone `Asia/Calcutta`
- Token: `GET apig.inmoviebox.com/wefeed-mobile-bff/tab/ranking-list`
  → `x-user` header er `token` (1 hour cache, 401/403/407/441 e re-login)
- Home: `GET tab-operating?page=1&tabId=0&version=`
  (rows: `SUBJECTS_MOVIE`, `BANNER`, `CUSTOM`)
- Search: `POST subject-api/search/v2`
  body `{"page":1,"perPage":20,"keyword":"..."}` → `data.results[].subjects[]`
- Detail: `GET subject-api/get?subjectId=`
- Seasons: `GET subject-api/season-info?subjectId=`
- Play (H5): `GET {H5 host}/wefeed-h5api-bff/subject/play`
  `?subjectId=&se=&ep=&detailPath=&streamSignType=1&supportCodecs[hevc]=1&supportCodecs[h264]=1`
  Host order: remembered host → `h5-api.aoneroom.com` → `detailUrl` origin →
  `movie-box.co` / `moviebox.ph` / `movieboxonline.net` / `movieboxhd.net`.
  `movie-box.co` onek ISP e blocked/DNS-poisoned, tai direct BFF host age try hoy.
- Dubs: `GET {H5 host}/wefeed-h5api-bff/detail?detailPath=` →
  `data.subject.dubs[]` (`subjectId` + `detailPath`)
- Captions: `get-stream-captions?subjectId=&streamId=` and
  `get-ext-captions?subjectId=&resourceId=&episode=0`
- Native mobile fallback: `play-info/v2` → `play-info` (api3 → api6/api5/api4/api4sg),
  phisher-style decoy filter (23s bumper / `/preview/` / known decoy id),
  `Edge-Cache-Cookie` / `CloudFront-Policy` policy URL, `Cookie` header.
  H5 fail korle ei pipeline try hoy.
- Kono donation/popup nei — CNCVerse er `DonationManager.checkAndShow` ba similar
  kichu include kora hoy nai.

## Multiple quality / source

Ek item e **Original + protita dub** er jonno play call hoy. Protita response er:

- `data.dash[]` → `ExtractorLinkType.DASH` (ek manifest, vitore sob quality)
- `data.hls[]` → `ExtractorLinkType.M3U8` (master playlist)
- `data.streams[]` → `ExtractorLinkType.VIDEO` (alada MP4 file, alada quality)

Protita link er quality `resolutions` string theke (2160/1440/1080/720/480/360/240)
`getHighestQuality` er moto nea hoy, ar `signCookie` thakle `signHeaderKey`
(default `X-MB-Token`) header hisebe pathano hoy.

## Speed

- Original audio ar dub-path lookup ek sathe (parallel) start hoy — prothom link
  1 network round-trip porai ashe.
- Sob dub audio er play request parallel (4 ta batch) — ekta ekta kore wait kore na.
- Captions sob session er jonno parallel (6 ta batch) fetch hoy, ar link emit
  ke block kore na.
- Ei karyo CNCVerse er moto same API/behavior rakhe, sudhu concurrency bariye
  loading fast kora hoyeche.

## Push / build korar niyom

1. GitHub repo te `master` branch e ei folder er **shob file** replace koro.
2. Commit + push to `master`.
3. GitHub Actions nijei build korbe:
   - `./gradlew make makePluginsJson`
   - `.cs3` + `plugins.json` `builds` branch e push korbe.
4. CloudStream app e repo add koro:
   `https://raw.githubusercontent.com/mdtt63729-ui/TestPlugins-by-aos/builds/plugins.json`
5. Plugin install koro -> **MovieBox** provider pabe.

Local build (optional, ekhane kora hoy nai):

```bash
./gradlew MovieBoxProvider:make
```

## Note

- Token expire hole provider nijei ranking-list theke notun token ney.
- `perPage` max 20.
- Series/movie stream H5 `subject/play` (prothome) theke ashe; H5 fail korle
  mobile `play-info` fallback. `resource/v2`, `sniff`, GSLB, torrent ba sports
  pipeline nei (IN v55 er moto).

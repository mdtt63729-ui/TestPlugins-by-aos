# PRD — MovieBox India provider for Nuvio Mobile

**Document status:** Implementation package v1.0.0  
**Target:** Nuvio Mobile Android, sideloaded Full build with Plugins enabled  
**Source input:** User-supplied `CloudStream-MovieBox.zip`  
**Output:** A Nuvio plugin repository hosted as static files on GitHub Pages

## 1. Objective

Convert the MovieBox provider logic in the supplied CloudStream Kotlin extension into a JavaScript scraper compatible with the current Nuvio Mobile plugin runtime. The result must be installable by adding a repository `manifest.json` URL in Nuvio Mobile.

This project is not a Cloudstream extension, Stremio addon, backend service, Android APK, or MovieBox catalogue UI. It is a client-side stream resolver that returns stream candidates to Nuvio.

## 2. Source-project findings

The uploaded archive contains a CloudStream Gradle project with:

- `MovieBox/src/main/kotlin/com/moviebox/MovieBoxProvider.kt`
- `MovieBox/src/main/kotlin/com/moviebox/MovieBoxPlugin.kt`
- `MovieBox/src/main/kotlin/com/allinone/PosterQuality.kt`
- CloudStream build files, `repo.json`, and a GitHub Actions workflow.

The MovieBox provider contains these source behaviours:

1. Guest-token acquisition from the `apig.inmoviebox.com` ranking-list endpoint; the token is read from the `x-user` response header and cached for one hour.
2. Signed mobile API requests to `api3.aoneroom.com`, with fallback hosts `api6`, `api5`, `api4`, and `api4sg`.
3. Request signature construction using a reversed-millisecond MD5 client token and an HMAC-MD5 signature over a canonical request string.
4. Search through `/wefeed-mobile-bff/subject-api/search/v2`.
5. Detail lookup through `/wefeed-mobile-bff/subject-api/get` and H5 detail endpoints.
6. H5 playback through `/wefeed-h5api-bff/subject/play`.
7. Original and dubbed audio variants using the subject's `dubs` list and H5 detail-path lookup.
8. HLS, DASH and generic stream URL extraction.
9. Native `play-info/v2` then `play-info` fallback, across the configured API hosts, only when H5 yields no playable links.
10. Signed stream headers, CloudFront/Edge-Cache policy URL handling, decoy/preview filtering and external caption lookup.
11. Indian-content filtering based on `countryIso=IN` or `countryName=India`; subject types 1, 2, 5 and 7 are retained.

The original CloudStream home-page rows, catalogue pagination, detail screen and episode UI cannot be transferred into a Nuvio stream plugin because the plugin contract is stream resolution only.

## 3. Target Nuvio Mobile contract

Implementation must follow the Nuvio Mobile KMP plugin implementation rather than an older React Native-era tutorial.

### 3.1 Manifest

The manifest root must contain:

- `name`: non-empty repository name.
- `version`: non-empty version string.
- `description` and `author`: optional metadata.
- `scrapers`: non-empty array.

Each scraper entry must include:

- `id`
- `name`
- `version`
- `filename`
- `supportedTypes`

Optional supported fields include `description`, `enabled`, `hasSettings`, `logo`, `contentLanguage`, `supportedPlatforms`, `disabledPlatforms`, `formats`, `supportedFormats`, `supportsExternalPlayer`, and `limited`.

The implementation uses `supportedTypes: ["movie", "tv"]`, and a relative `filename` of `providers/moviebox.js`.

### 3.2 Runtime entry point

The plugin source is wrapped by Nuvio and invoked as:

```javascript
module.exports.getStreams(tmdbId, mediaType, season, episode)
```

The function must return a Promise resolving to an array of stream objects. The runtime passes season/episode as undefined for movie requests when absent.

### 3.3 Supported stream result fields

The implementation returns only fields supported by the Nuvio runtime result model:

```javascript
{
  name: "MovieBox",
  title: "MovieBox Original 1080p (HLS)",
  url: "https://...",
  quality: "1080p",
  type: "m3u8",
  language: "Original",
  headers: { "User-Agent": "...", "Referer": "..." },
  subtitles: [
    { url: "https://...", language: "Bengali", name: "Bengali" }
  ]
}
```

The runtime parser accepts `url`, `title`/`name`, `quality`, `language`, `provider`, `type`, `headers`, and `subtitles`. Subtitle entries use `url`, `language`, optional `name`, and optional `headers`.

### 3.4 Runtime APIs

The current Nuvio Mobile QuickJS runtime injects `fetch` through a native network bridge and provides compatibility helpers including `CryptoJS`, `TextEncoder`, base64, URL/URLSearchParams, timers, and a `cheerio`/DOM bridge. The provider must not rely on Node built-ins, filesystem access, Node `crypto`, or an external Node server.

Nuvio injects `TMDB_API_KEY` from its TMDB configuration. The provider uses this key to fetch the movie/TV title because the plugin call provides TMDB ID and media type rather than a MovieBox keyword.

## 4. Functional requirements

### FR-01 — TMDB title resolution

- Accept the TMDB ID and `movie` or `tv` media type.
- Request `/3/movie/{id}` or `/3/tv/{id}` from TMDB using the injected API key.
- Extract title/name and release year/first-air year.
- If the API key is absent or the metadata request fails, log a clear error and return an empty stream array; do not guess a title.

### FR-02 — MovieBox search and matching

- POST JSON to `/wefeed-mobile-bff/subject-api/search/v2`.
- Body fields must preserve the source provider's contract: `page: 1`, `perPage: 20`, `keyword: title`.
- Support both response layouts used by the source (`results[].subjects` or `items`).
- Filter out entries without `subjectId`, entries with `hasResource=false`, unsupported subject types, and non-Indian entries.
- Rank remaining candidates by normalized title similarity, release year and movie/TV type.
- Require a minimum confidence threshold. If no candidate reaches it, return no streams rather than choosing an arbitrary result.
- Log the matched MovieBox title and score for debugging.

### FR-03 — Guest token and request signing

- Fetch the guest token from the supplied ranking-list URL.
- Parse token from JSON in the `x-user` response header.
- Cache the token for one hour; refresh and retry once on status 401, 403, 407 or 441.
- Preserve the source's `x-client-token` calculation.
- Preserve canonical path/query sorting and HMAC-MD5 signature construction.
- Preserve the source's application headers and client-info payload.
- Keep GET body length/hash fields empty; hash the first 100 KB of POST body bytes as in the source.

### FR-04 — H5 subject and detail path

- Fetch the subject from the mobile detail API first.
- Fall back to H5 detail lookup if mobile detail data is unavailable.
- Resolve `detailUrl` origin and detail path where available.
- If no detail path is present, try H5 detail by subject ID; finally use the subject ID as the last path fallback.
- Use H5 host order: previously successful host, `h5-api.aoneroom.com`, resolved origin, then the supplied web hosts.

### FR-05 — Audio variants

- Always attempt the original audio subject first.
- Read the subject's `dubs` list.
- Resolve each dub subject ID and language label.
- Use H5 detail response to map dub subject IDs to their detail paths.
- De-duplicate audio entries by subject ID.
- Attempt each audio variant and merge unique stream URLs.

### FR-06 — H5 playback extraction

- Call `/wefeed-h5api-bff/subject/play` with `subjectId`, `se`, `ep`, `detailPath`, `streamSignType=1`, and the H264/HEVC support parameters from the source.
- Send the expected User-Agent, Referer, Origin, client-info and H5 request headers.
- For a movie use season/episode 0/0 unless Nuvio provides values.
- For a TV item use the Nuvio season/episode values; default missing values to 1/1 only as a defensive fallback.
- For 0/0 requests with no result, retry 1/1 to preserve the source's kids/UGC/short-drama behaviour.
- Extract stream arrays in this order: `dash`, `hls`, `streams`.
- Use the node format when the group does not define a format.

### FR-07 — Stream validation and headers

- Accept only HTTP(S) URLs.
- Reject placeholder, anti-piracy, known decoy and preview URLs as in the source.
- Preserve `signCookie` and `signHeaderKey` when present.
- H5 results include User-Agent, Referer and Origin.
- Native results include User-Agent and the signed cookie header.
- Detect DASH from format or `.mpd`, HLS from format or `.m3u8`, and otherwise return MP4/generic video type.
- Extract quality from `resolutions` in descending order: 2160, 1440, 1080, 720, 480, 360, 240; otherwise use Auto.
- De-duplicate stream URLs.

### FR-08 — Native API fallback

- Only invoke the native mobile pipeline when no playable H5 result was found.
- Try `play-info/v2` before `play-info`.
- Try API hosts in source order.
- Try the normal request and the `isVip=true` request as represented in the supplied source.
- Extract streams from `data.streams`.
- Preserve signed-cookie headers and CloudFront/Edge-Cache policy resource conversion.
- Apply the source's decoy filter, including the 1–300 second bumper filter.

### FR-09 — Subtitles

- For every stream node with an ID, query both `get-stream-captions` and `get-ext-captions` endpoints.
- Read language from `lanName`, then `lan`, then `language`, then `Unknown`.
- Attach valid HTTP(S) subtitle URLs to the stream result's `subtitles` array.
- De-duplicate caption URLs when practical.
- A caption API failure must not discard an otherwise valid stream.

### FR-10 — Failure handling

- Catch errors at the provider entry point and return any streams already resolved; otherwise return `[]`.
- Log short diagnostic messages without dumping tokens, cookies, signatures or full credential headers.
- Never report success when the returned stream list is empty.
- Respect Nuvio's runtime execution timeout; keep network retries bounded.

## 5. Non-functional requirements

- Runtime: current Nuvio Mobile QuickJS plugin runtime.
- Hosting: static GitHub Pages; no server process required.
- Source code: readable, modular comments; no Node-only APIs in the deployed provider file.
- Network: HTTPS only for remote endpoints.
- Reliability: retry transient fetch errors once; use host fallbacks where present in source.
- Compatibility: movie and TV requests, optional season/episode values, HLS/DASH/MP4 output, headers and subtitles.
- Security: do not log token, signing key, cookie, or signed URL query strings. Treat plugin repositories as executable code and install only from trusted sources.
- Legal: users must only access content they are authorized to view. The plugin must not host, cache or redistribute media files.

## 6. Explicitly out of scope

- MovieBox home/catalogue browsing UI.
- MovieBox search screen or metadata detail page inside Nuvio.
- Poster-quality rewriting, actor/cast display, synopsis, rating display or catalogue pagination.
- CloudStream `.cs3` packaging or Kotlin plugin classes.
- Stremio `catalog`, `meta`, `stream` or `subtitles` HTTP addon endpoints.
- Cloudflare Worker, VPS, backend API or media proxy.
- Downloading or storing video files on a server.

## 7. Repository and deployment requirements

### 7.1 Files

- `manifest.json`: repository manifest consumed by Nuvio.
- `providers/moviebox.js`: single-file provider loaded by Nuvio.
- `tests/manifest-check.js`: static manifest and source-contract checks.
- `.github/workflows/publish.yml`: validate on push and deploy static files to GitHub Pages.
- `README.md`: install, publish and troubleshooting guide.
- `PRD.md`: this specification.

### 7.2 GitHub Pages workflow

- Trigger on pushes to `main` and manual workflow dispatch.
- Run Node.js validation before deployment.
- Prepare `_site/manifest.json` and `_site/providers/moviebox.js`.
- Deploy `_site` using GitHub Pages artifact and deploy actions.
- Require repository Pages source to be configured as GitHub Actions.
- Publish URL format: `https://<owner>.github.io/<repo>/manifest.json`.

### 7.3 Nuvio installation

- User opens Settings → Content & Discovery → Plugins.
- User adds the GitHub Pages manifest URL as a repository.
- Nuvio reads manifest, resolves `filename` relative to the manifest directory, downloads JS code, and stores it locally.
- User enables the MovieBox India scraper.

## 8. Acceptance criteria

### Static acceptance

- `manifest.json` parses as JSON.
- Manifest includes non-empty `name`, `version`, and `scrapers`.
- Scraper includes `id`, `name`, `version`, `filename`, and `supportedTypes`.
- Provider file exists at the manifest-relative filename.
- Provider JavaScript passes `node --check`.
- Provider exports `module.exports.getStreams`.
- Static checks confirm request signing, H5 endpoint, native fallback and caption logic remain present.
- GitHub Actions validation passes before Pages deployment.

### Nuvio integration acceptance (must be completed on the user's installed app)

1. Confirm the installed Nuvio APK is a Full/sideloaded build with Plugins enabled.
2. Confirm a TMDB API key is configured in Nuvio.
3. Add the deployed manifest URL in the Plugins screen.
4. Confirm repository and MovieBox India scraper appear without manifest or download errors.
5. Enable the scraper and use a known Indian movie to confirm the TMDB title matches the intended MovieBox result.
6. Confirm at least one stream candidate appears when the MovieBox service is reachable.
7. Confirm HLS/DASH/MP4 type and request headers are preserved in returned items.
8. For a TV series, test a non-default season and episode.
9. Confirm subtitles appear when the captions API returns them.
10. Test no-match, no-network and API-denied cases; each must fail cleanly without crashing Nuvio.

## 9. Test plan and current verification status

The packaged project has been checked for:

- JavaScript syntax using `node --check`.
- Manifest JSON parsing and required manifest fields.
- Existence of the manifest-referenced provider file.
- Presence of the expected Nuvio `getStreams` export.
- Presence of key source-derived logic markers for request signing, H5 playback, native fallback and captions.

**Current result:** all static checks pass. Live MovieBox API requests and execution inside the user's Nuvio Mobile installation have not been run from this packaging environment. Therefore the package is structurally prepared for Nuvio Mobile, but real-world playback must still be validated in the app.

## 10. Known risks and mitigation

| Risk | Impact | Mitigation |
|---|---|---|
| MovieBox changes signing algorithm or client version | API requests fail | Keep signing logic isolated and update it from a newly verified source capture |
| API host outage or DNS filtering | No results/streams | Use source-defined API and H5 host fallbacks |
| TMDB title differs from MovieBox listing | Wrong or no match | Similarity + year + media type scoring; inspect logs; do not accept low-confidence candidates |
| MovieBox result is not Indian | Source policy mismatch | Preserve source's Indian-only filter |
| H5 playback response has no streams | No playback | Native `play-info` fallback |
| Captions are absent | No subtitle options | Keep playback independent of subtitle lookup |
| Nuvio plugin schema changes | Repository/provider fails to load | Recheck current Nuvio Mobile PluginModels, parser and runtime before major version changes |
| Runtime limits or slow endpoints | Timeout | Bounded retries, sequential fallback, avoid unnecessary requests |

## 11. Release versioning

- Patch: parser resilience, logging or non-breaking endpoint fallback changes.
- Minor: new stream format or optional supported behaviour.
- Major: manifest contract or breaking provider behaviour changes.
- Update repository and scraper version strings together for every published release.

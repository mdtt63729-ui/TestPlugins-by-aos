# MaxQ Hub (CornHub edition) — CloudStream 3

One `.cs3`, **one visible provider** (`MaxQ Hub`). All supported sites are
internal delegates of that provider, so the home screen and search run together
instead of showing six separate sources.

Preview-only sites are removed: **Blacked** and **NaughtyAmerica** are not
registered (both are paid and only expose previews to guests). Their old source
files remain in the tree but are inert.

## How the aggregator works

```
MaxQHubProvider
 ├─ Home     -> one row per source
 ├─ Search   -> parallel fan-out to all sources, merged + de-duplicated
 ├─ load     -> maxqhub:{sourceId}:{base64 url} routes to the owning delegate
 ├─ loadLinks-> delegate -> shared quality filter/sort
 └─ Settings -> minQuality, strictMax
```

- A failing source produces an empty row/result; the rest keep working.
- Search has a 6 s per-source timeout and runs concurrently.
- Home row requests have a 6 s timeout and a 2-minute in-memory cache, so
  going back to home is instant instead of re-fetching every source.
- Every emitted link is de-duplicated, filtered by `minQuality` and sorted
  **highest first** before the player sees it.
- `strictMax` (off by default) emits only the single best link.

## Home rows (35)

Order is intentional: the first rows are the freshest and the most watched /
best-liked videos.

1. **Mixed newest:** `Latest • xHamster + MxPorn` — cards from both sites
   interleaved on the very first row
2. **Trending:** xHamster Latest, xHamster Most Viewed, xHamster Best Rated,
   MxPorn Latest, Eporner Most Recent, Eporner Most Viewed, Eporner Top Rated
3. **Indian / Desi:** `Indian • All Sources`, `Desi • All Sources`
   (cross-source over Eporner + xHamster + MxPorn)
4. **xHamster (14):** Latest, Most Viewed, Best Rated plus Japanese, Indian,
   Desi, Bangladeshi, Pakistani, Bhabhi, Hindi, Tamil, Punjabi, MILF, Anal,
   Big Tits. Category rows use `/best`, xHamster's most-watched ordering.
5. **MissAV (2):** New, Release
6. **BestJavPorn (2):** Latest, Uncensored
7. **JavGuru (1):** Latest
8. **Eporner tags (5):** Indian, MILF, Anal, 4K, Big Tits
9. **MxPorn (3):** Bhabhi, Desi Flix, Desi Prime

**More cards per row:** xHamster rows merge 2-3 site pages into one home page,
so a single row can show 90-140 videos instead of ~45. The mixed row merges
xHamster + MxPorn newest.

Search merges every source but puts **xHamster results first, then MxPorn**,
then the remaining sources.

## Playback safety

- `minQuality` is a preference, not a hard block. If a clip only exists below
  the floor (common for older free xHamster videos), the best available link is
  emitted instead of an empty source list.
- xHamster master playlists are expanded into one link per resolution
  (480p/240p/144p) with `Referer` + `Origin` headers, and direct MP4 is used as
  a fallback if HLS is missing.
- MxPorn direct MP4 links carry the page as `Referer`.

## Thumbnails

Listing posters are upgraded to the largest frame the host serves:

- **xHamster:** `_240`/`_450` -> `_1000` (the maximum; higher sizes return 403)
- **Eporner:** `thumbs/.../id/frame_360.jpg` -> `imggen.eporner.com/id/1920/1080/frame.jpg`
- **WordPress sources** (MxPorn, BestJavPorn, JavGuru): `-300x169` resized
  suffix removed, pointing at the original full-resolution upload.
- Detail pages use the same upgrader for poster/background.

## Active sources (6)

| Source | Listing / search | Links |
|---|---|---|
| **Eporner** (`eporner.com`) | HTML rows + `/search/{q}` | XHR JSON `sources` -> all MP4/HLS renditions |
| **xHamster** (`xhamster46.desi`) | embedded `videoThumbProps` JSON + `/search/{q}` | signed multi-quality HLS master |
| **MissAV** (`missav.live`) | SSR genre rows + `/en/search/{q}` | WPacked player blob -> `c.surrit.com` HLS |
| **BestJavPorn** (`bestjavporn.com`) | WP cards, `/en/search/{code}` | JAV code lookup -> `data-mediabook` MP4 |
| **JavGuru** (`jav.guru`) | WP grid + `?s=` search | base64 iframe -> token-reversed gateway -> `hls2` master |
| **MxPorn** (`mxporn.gg`) | WP tube rows + `/search/{q}` | direct `<video><source>` MP4 |

Everything is plain HTTP scraping; no WebView or JS engine.

## Quality engine

- Labels are normalised to integers (`4K/2160` -> 2160, `1080p` -> 1080, ...).
- `minQuality` defaults to **480p**; known renditions below it are dropped.
- `strictMax` off by default; when on, only the top link is emitted.
- Duplicate URLs are removed. Direct MP4 wins over HLS at equal quality.
- Settings button on the extension card: minimum quality
  (Off/240/360/480/720/1080) and strict max.

## Planned sources (not implemented yet)

HQPorner, TXXX, SexVid, SxyPrn, Porntrex, SpankBang, PornOne, Beeg, Mydesi,
IxiPorn, DesiSexVideos, Maalmasti, PornHub, XVideos, XNXX, RedTube/YouPorn.
They are listed in `SourceRegistry.kt` but have no extractor yet.

## Build

The `.cs3` is built on GitHub, not on the phone:

1. Push this folder to a repo.
2. Actions -> **Build** -> Run workflow.
3. The workflow publishes the `.cs3` and `plugins.json` to the `builds` branch.

Local build, if a full JDK + Android SDK is available:

```
./gradlew make makePluginsJson
```

Output: `CornHubProvider/build/*.cs3`.

### If the extension shows no rows

1. Open the GitHub Actions run and confirm it is green. A red run means the
   `.cs3` on the `builds` branch is still the old one.
2. In CloudStream, remove the old extension, then install the freshly built
   `.cs3` (version must be 7).
3. Make sure Settings -> Providers -> **Show NSFW** is enabled.
4. If rows appear but playback fails, open one video and check that its source
   list is not empty. The quality floor now falls back to the best available
   link instead of returning nothing.

## Install

- **Local file**: copy the `.cs3` to the phone, then CloudStream
  `Settings -> Extensions -> Install from local file`.
- **Repository**: edit `repo.json` with your own `builds/plugins.json` URL and
  add it under `Settings -> Extensions -> Add repository`.

## Domains

- `EpornerProvider` -> `https://www.eporner.com`
- `XHamsterProvider` -> `https://xhamster46.desi`
- `MissAvProvider` -> `https://missav.live`
- `BestJavPornProvider` -> `https://www.bestjavporn.com`
- `JavGuruProvider` -> `https://jav.guru`
- `MxPornProvider` -> `https://mxporn.gg`

When a site rotates its domain, change that one line and rebuild.

## Notes

- JavGuru's player is proxied through `/searcho/`; the provider follows the
  token-reversal flow the browser uses.
- MissAV's listing is client-rendered from a recommendation API, so the
  extension uses the server-rendered `/en/new`, `/en/release` and subtitle rows
  plus normal search.
- Blacked/NaughtyAmerica provider files are retained for reference but are not
  registered, so they never appear in the app.

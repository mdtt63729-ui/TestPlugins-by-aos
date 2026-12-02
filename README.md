# CornHub — CloudStream 3 multi-site extension

One `.cs3`, seven providers. Each site registers as its own source inside
CloudStream, so search, home rows and playback are independent.

## Providers

| Provider | Listing / search | Links |
|---|---|---|
| **MissAV** (`missav.live`) | SSR genre rows + `/en/search/{q}` | WPacked player blob -> `c.surrit.com` HLS (master + 720/480 variants) |
| **BestJavPorn** (`bestjavporn.com`) | WP cards, `/en/search/{code}` | JAV code lookup -> card `data-mediabook` MP4 |
| **Blacked** (`blacked.com`) | `/videos` catalogue + `?q=` search | Public GraphQL `findOneVideo` -> signed preview MP4 (full scene is members-only) |
| **NaughtyAmerica** (`naughtyamerica.com`) | Scenes / movies / series | HLS/MP4 found in player config; Cloudflare may require a residential IP |
| **JavGuru** (`jav.guru`) | WP grid + `?s=` search | base64 iframe -> token-reversed gateway -> packed JWPlayer config -> `hls2` master |
| **MxPorn** (`mxporn.gg`) | WP tube rows + `/search/{q}` | direct `<video><source>` MP4 |
| **xHamster** (`xhamster46.desi`) | embedded `videoThumbProps` JSON + `/search/{q}` | signed multi-quality HLS master from the video page |

Everything is plain HTTP scraping; no WebView, no JS engine, no external
resolver beyond what the sites themselves serve.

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

## Install

- **Local file**: copy the `.cs3` to the phone, then CloudStream
  `Settings -> Extensions -> Install from local file`.
- **Repository**: edit `repo.json` with your own `builds/plugins.json` URL and
  add it under `Settings -> Extensions -> Add repository`.

## Domains

Each provider pins its domain in the `mainUrl` field:

- `MissAvProvider` -> `https://missav.live`
- `BestJavPornProvider` -> `https://www.bestjavporn.com`
- `BlackedProvider` -> `https://www.blacked.com`
- `NaughtyAmericaProvider` -> `https://www.naughtyamerica.com`
- `JavGuruProvider` -> `https://jav.guru`
- `MxPornProvider` -> `https://mxporn.gg`
- `XHamsterProvider` -> `https://xhamster46.desi`

When a site rotates its domain, change that one line and rebuild.

## Notes

- Blacked and NaughtyAmerica are paid sites. Blacked exposes only public
  previews to guests; the provider asks the site's own GraphQL API for the
  signed preview of the selected scene. NaughtyAmerica sits behind
  Cloudflare's managed challenge and may return an empty link list from
  datacenter/VPN IPs.
- JavGuru's player is proxied through `/searcho/`; the provider follows the
  same token-reversal flow the browser uses. If the site changes the gateway
  markup, only `resolvePlayer()` needs updating.
- MissAV's listing is client-rendered from a recommendation API, so the
  extension uses the server-rendered `/en/new`, `/en/release` and subtitle
  rows plus normal search.

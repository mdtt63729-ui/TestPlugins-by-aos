# Nuvio Plugins — Ported from CloudStream Extensions

Ei zip-e `manifest.json` (root) ar `providers/*.js` ache. Prottekta file Nuvio provider contract follow kore:
unpack `globalThis.__CALL_ARGS__`, `getStreams(tmdbId, mediaType, season, episode, extraArgs)`,
MatchScorer title format (Movie: `Title (Year)`, TV: `Title S01E01`), direct playable URL + headers,
ebong kono error hole gracefully `[]` return kore.

## Providers (8)

| ID | Source CloudStream zip | Status |
|---|---|---|
| `allmovieland` | CloudStream-AllMovieLand.zip | Live verified (HLS) |
| `filmyfly` | CloudStream-FilmyFly.zip | Ported; site currently redirects to parking page, so live search returns 0 |
| `filmyzilla` | CloudStream-FilmyZilla.zip | Live verified when hubcloud/hubcdn links present (direct R2) |
| `flixfox` | CloudStream-FlixFox.zip | Live verified (AES-CBC API, movie + TV episode, HLS) |
| `maxqhub` | CloudStream-MaxQHub.zip | Live verified (Eporner, xHamster, MissAV, MxPorn, BestJavPorn, JavGuru) |
| `netmirror` | CloudStream-Netmirror.zip | Live verified (Netflix/Prime/Hotstar HLS) |
| `uhdmoviesplus` | CloudStream-UhdMovies.zip | Live verified (4KHDHub.shop packs -> FSL R2, movie + TV episode) |
| `vegamovies` | CloudStream-VegaMovies.zip | Ported (VegaMovies + RogMovies); current domains behind Cloudflare, live search returns 0 |

## Notes

- NSFW hub (`maxqhub`) er source site gulo adult; plugin manifest-e `supportedTypes: ["movie","tv"]` rakha hoyeche.
- Domain change korle prottekta plugin-er upore `CONFIG BLOCK` e URL update korlei hobe.
- Playback headers (Referer/User-Agent) stream object-er sathe deya ache.

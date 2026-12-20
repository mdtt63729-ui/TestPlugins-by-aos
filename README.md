# Nuvio Plugins — Ported from CloudStream Extensions

Ei zip-e `manifest.json` (root) ar `providers/*.js` ache. Prottekta file Nuvio provider contract follow kore:
unpack `globalThis.__CALL_ARGS__`, `getStreams(tmdbId, mediaType, season, episode, extraArgs)`,
MatchScorer title format (Movie: `Title (Year)`, TV: `Title S01E01`), direct playable URL + headers,
ebong kono error hole gracefully `[]` return kore.

## Providers (21)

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
| `9kmovies` | CloudStream-9kMovies.zip | Ported (uptobhai gate -> Dood/StreamTape/direct) |
| `animedekho` | CloudStream-AnimeDekho.zip | Ported (seasons/episodes -> NeoCDN/Abyass/GDMirrorbot/AWSStream/StreamRuby) |
| `bollyflix` | CloudStream-Bollyflix.zip | Ported (dynamic domain -> GDFlix/fastdlserver/direct) |
| `cinemaluxe` | CloudStream-Cinemaluxe.zip | Ported (detail iframe/video -> public embed extractors) |
| `cncversemobile` | CloudStream-CNCVerseMobile.zip | Live verified (NetMirror mobile API, Netflix/Prime/Hotstar HLS + captions) |
| `desiserials` | CloudStream-DesiSerials.zip | Ported (episode pages -> Desi family/SpeedWatch/VkPrime/flow.tvlogy) |
| `einthusan` | CloudStream-Einthusan.zip | Ported (multi-language search -> direct MP4/HLS via cdn1.einthusan.io) |
| `emwbd` | CloudStream-EmwBD.zip | Ported (episode Stream button -> Dood/VidHide/embeds) |
| `fivemovierulz` | CloudStream-Fivemovierulz.zip | Ported (watch-online links -> VidHide/StreamWish/Mivalyo) |
| `hdo` | CloudStream-HDOProvider.zip | Ported (HDO API -> HLS tracks + OpenSubtitles/WyZIE subtitles) |
| `hdhub4u` | CloudStream-HDhub4u.zip | Live verified (Typesense search -> HubCloud/HubCDN/HBLinks -> FSL R2/PixelDrain) |
| `hdmovie2` | CloudStream-Hdmovie2.zip | Ported (DooPlay player options -> HDm2/Abyass/embeds) |
| `istreamflare` | CloudStream-IStreamFlare.zip | Ported (Android JSON API, AES-GCM payload -> Istreamcdn resolver) |

## Notes

- Existing `maxqhub` manifest entry-er `providers/maxqhub.js` file original zip-e chilo na; entry-ti ager motoi rakha hoyeche.
- Notun provider gulo te network/site unreachable hole plugin gracefully `[]` return kore; kichhu source domain ei environment theke timeout koreche, tai live verification shob provider-er jonno possible hoyni.
- NSFW hub (`maxqhub`) er source site gulo adult; plugin manifest-e `supportedTypes: ["movie","tv"]` rakha hoyeche.
- Domain change korle prottekta plugin-er upore `CONFIG BLOCK` e URL update korlei hobe.
- Playback headers (Referer/User-Agent) stream object-er sathe deya ache.

## Hardened entry points (this branch)

Three providers were rebuilt on top of this bundle and are newer than the copies above:

| ID | Change |
|---|---|
| `netmirror` | Full 1293-line provider rebuilt, dual entry (`getStreams(mediaInfo)` + legacy positional), 8s hard deadline, tighter per-request timeouts |
| `vegamovies` | 8s hard deadline (was 16s), tighter timeouts, dual entry |
| `maxqhub` | Per-source cap 6s, 8s hard deadline, tighter timeouts, dual entry |

A hard deadline means the provider always returns a list (possibly empty) within the limit instead of hanging until Nuvio marks it "Not responding".

## Deadline policy (all providers on this branch)

Every provider on this branch now answers within a fixed limit instead of hanging until Nuvio marks it "Not responding":

- hard 8s deadline on the whole `getStreams` call, empty list returned on timeout
- per-request timeouts capped at 3s (defaults lowered to 2.5s)
- dual entry contract: `getStreams(mediaInfo)` object and legacy positional args both work
- errors never propagate — the provider returns `[]` instead of throwing

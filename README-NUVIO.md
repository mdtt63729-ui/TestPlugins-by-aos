# MovieBox India — Nuvio Mobile / Euthopiar plugin

A single-file JavaScript stream resolver for **MovieBox (India)**, installable by adding one
repository URL. No APK, no build step, no backend server.

## Install

### Nuvio Mobile (Full / sideloaded build with Plugins enabled)
1. Make sure a TMDB API key is configured in Nuvio.
2. `Settings → Content & Discovery → Plugins → Add repository`.
3. Paste the manifest URL:
   `https://raw.githubusercontent.com/mdtt63729-ui/TestPlugins-by-aos/Nuvio-MovieBox/manifest.json`
4. Enable the **MovieBox India** scraper.

### Euthopiar
1. `Settings → Plugins → Install repository`.
2. Paste the same manifest URL. The app also reads `__get_tmdb_api_key()` from its own host
   bridge, so no extra key entry is required there.
3. Enable **MovieBox India**, then play any Indian movie or TV episode.

## Files

| Path | Purpose |
| --- | --- |
| `manifest.json` | Repository manifest consumed by Nuvio and Euthopiar. |
| `providers/moviebox.js` | The provider itself (QuickJS-compatible, single file). |
| `tests/manifest-check.js` | Static manifest and source-contract checks. |
| `tests/provider-smoke.js` | Mocked end-to-end run of `getStreams`. |
| `PRD.md` | The specification this implementation follows. |

## Local checks

```bash
node --check providers/moviebox.js
node tests/manifest-check.js
node tests/provider-smoke.js
```

## Runtime compatibility

| Need | Nuvio Mobile | Euthopiar |
| --- | --- | --- |
| Entry point | `module.exports.getStreams` | same |
| Call signature | `(tmdbId, mediaType, season, episode)` | `(tmdbId, mediaType, season, episode, extraArgs)` |
| TMDB key | global `TMDB_API_KEY` | `__get_tmdb_api_key()` host bridge |
| Crypto | `CryptoJS` polyfill | `CryptoJS` polyfill |
| Network | `fetch` bridge | `fetch` bridge |

If neither key source is available, the provider uses the title/year the host passes in
`extraArgs` instead of guessing a title, and returns `[]` when nothing matches.

## Troubleshooting

- **Repository will not load** — the URL must be the raw `manifest.json` link, not a
  `github.com/.../blob/...` page, and the repo must stay public.
- **No streams for a title** — the scraper keeps only Indian subjects (`countryIso=IN`) with
  `hasResource=true`. A non-Indian catalogue entry will never match by design.
- **Signature errors (401/403/407/441)** — the guest token is cached for one hour and refreshed
  once automatically. If MovieBox changes its client version or signing, update `UA_APP`,
  `CLIENT_INFO` and `SECRET_B64` in the config block at the top of the provider.
- **Timeouts** — Nuvio gives a third-party scraper about 20 seconds. Network retries are bounded;
  H5 is tried before the native fallback by design.

## Legal

The plugin does not host, cache or redistribute media. It only resolves stream URLs the user's
device requests, and users must only access content they are authorised to view.

# AOS Plugins

CloudStream plugin: UHDMovies + 4KHDHub in one provider (movies & series).

- Sources: `uhdmovies.ceo`, `4khdhub.one`
- Links resolve through `en.thenaukriadda.in` (GDrive) and `greenmotors.club` (HubCloud)
- Build: push to `4k-Prime` → Actions builds → `builds` branch gets the `.cs3` + `plugins.json`

If a source dies, update the `contains(...)` checks and base URLs in `ExampleProvider.kt`.
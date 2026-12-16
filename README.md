# CloudStream All-in-One

`AllProviders` একটি `.cs3` plugin-এ ছয়টি CloudStream provider register করে। একটি plugin install করলেই সবগুলো একসঙ্গে পাওয়া যাবে।

## অন্তর্ভুক্ত Provider

| Provider | বিষয়বস্তু |
|---|---|
| UHDMovies+ | Movies/series; 4KHDHub source |
| MovieBox | Movies/series; Hindi ও Bengali feed, cartoons, অন্যান্য Indian content |
| MaxQ Hub | Eporner, xHamster, MissAV, BestJavPorn, JavGuru ও MxPorn |
| FilmyFly | Movies/series; Hindi ও cartoon home rows |
| FilmyZilla | Movies/series; Hindi, cartoons ও genre rows |
| FlixFox | Movies/series/anime; Hindi, Bengali, cartoons ও অন্যান্য rows |

`AllProviders/src/main/kotlin/com/allinone/AllPlugin.kt`-এ ছয়টি provider register করা আছে। সর্বশেষ ZIP-এ MovieBox ও FlixFox-এর ভাষা/content filtering এবং home-page ordering, FilmyFly/FilmyZilla-এর home rows, এবং UHDMovies+-এর 4KHDHub host handling আপডেট হয়েছে। Source-এর website/API বদলালে provider কাজের অবস্থা প্রভাবিত হতে পারে।

## Build

JDK 17 ও Android SDK 35 ব্যবহার করে repository root থেকে চালান:

```bash
./gradlew make makePluginsJson
```

Plugin artifact `AllProviders/build/`-এ তৈরি হবে। `master`-এ source push করলে repository-র বিদ্যমান GitHub Actions workflow build চালায় এবং `AllProviders`-কে shared `builds/plugins.json` index-এ যোগ করে; আগে প্রকাশিত plugin entries রেখে দেয়।

## Repository install link

CloudStream-এ এই `repo.json` URL যোগ করুন:

`https://raw.githubusercontent.com/mdtt63729-ui/TestPlugins-by-aos/master/repo.json`

Shared plugin index:

`https://raw.githubusercontent.com/mdtt63729-ui/TestPlugins-by-aos/builds/plugins.json`

## Adult-content notice

MaxQ Hub-এ adult/NSFW sources রয়েছে। Provider code-এ আলাদা age-verification gate নেই। কেবল আইনসঙ্গত ও বয়স-উপযোগী ব্যবহারের জন্য; প্রয়োজন হলে CloudStream-এর content controls ব্যবহার করুন।

## Nuvio / Euthopiar plugin (this branch)

This branch also ships a Nuvio Mobile / Euthopiar JavaScript provider for MovieBox India.

Repository manifest URL:

```
https://raw.githubusercontent.com/mdtt63729-ui/TestPlugins-by-aos/Nuvio-MovieBox/manifest.json
```

See [README-NUVIO.md](README-NUVIO.md) for install steps and [PRD.md](PRD.md) for the spec.

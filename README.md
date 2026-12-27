# Xbox Library

**English** · [简体中文](README.zh-CN.md)

Sync your Xbox games, achievements, and playtime, and browse your Microsoft Store orders. Use Metacritic scores and HowLongToBeat estimates to pick your next game. You can also organize your library, rate games, and take notes offline.

[Download the latest release](https://github.com/LGinC/Xbox-Library/releases/latest) · [Quick start](#quick-start) · [Features](#features) · [Local development](#local-development)

![Xbox Library on Windows showing a sample game collection](docs/library.png)

## Quick start

| Platform | Installation |
| --- | --- |
| Windows x64 | Extract the entire ZIP archive and run `Xbox Library.exe`. |
| Linux x64 | Extract the entire `.tar.gz` archive and run `XboxLibrary`. |
| macOS 14+ | Open the DMG and drag `Xbox Library.app` to Applications. macOS may block the app because Apple hasn't notarized it. |
| Android 8+ | Install the ARM64 APK. Builds marked `debug` may fail to install over an existing version. |
| iOS 15+ | The downloaded `.app` is unsigned. Sign it before installing it on a physical device. |

If you already have a valid Xbox sign-in on this device, Xbox Library syncs automatically on first launch. Otherwise, choose how to build your library.

- **Connect with Xbox** — Visit [microsoft.com/link](https://www.microsoft.com/link), enter the code shown in the app, and sign in. Only enter a code if you started the sign-in yourself. Never share it.
- **Add manually** — Enter one game title per line. Turn off score and completion time lookups to work offline.

In the library, press `/` to search, `R` to pick a random game, `S` to toggle the Stats view, or `Esc` to close a dialog.

### Language

Go to **Settings → Language** to choose Simplified Chinese, Traditional Chinese, English, Turkish, French, German, Spanish, Brazilian Portuguese, Italian, Japanese, Korean, Russian, Arabic, Vietnamese, or Thai. The Arabic interface reads from right to left. The languages available for game titles and descriptions depend on the Xbox Store.

### Cache

Go to **Settings → Library data** to see how much space cached images and store details use. **Clear cache** keeps you signed in and preserves your library, notes, marks, and settings. You'll need an internet connection to reload images and store details. The database reuses the freed space, so the file may not shrink immediately.

When the image cache exceeds 256 MiB, the app removes the least recently used images until the cache is about 192 MiB. At startup, the app removes store details you haven't viewed in over 30 days. Background updates follow a separate 7-day refresh cycle and don't extend the 30-day retention period.

## App updates

If you use v1.2.0 or earlier, first install a version with the updater from [GitHub Releases](https://github.com/LGinC/Xbox-Library/releases/latest). Then open **Settings → App updates** to check manually or turn off startup checks.

Desktop builds notify you when an update is available. Download it manually or enable automatic downloads. After verification, choose **Install and restart** or **Install on exit**. Keep personal files outside the dedicated app folder because the updater replaces its contents. Read-only installations require a manual update. On Android and iOS, download the official attachment and follow the signing requirements above.

The app tries GitHub first and falls back to mirrors on connection or verification failures. If GitHub is slow, enable **Prefer a mirror in mainland China**. Third-party proxies can see your IP address and the public update paths. The app checks the manifest signature and verifies each desktop archive's size and SHA-256.

## Features

| Feature | What you can do |
| --- | --- |
| Library | Sync games, add-ons, and play history from Xbox, or add multiple games at once offline. |
| Search and filters | Search in list or grid view. Filter by device, genre, or ownership, and sort by score, completion time, or when you last played. |
| Game details | Read the description and see who developed and published the game. Check supported languages and game modes, browse screenshots, and watch trailers. |
| Ratings | Compare critic and user scores on Metacritic. Correct a match if the app finds the wrong game. |
| Playtime | Compare your playtime with HowLongToBeat estimates for the main story, main story plus extras, and full completion. You can also enter completion times manually. |
| Achievements | Track progress, unlock dates, and Gamerscore. Open TrueAchievements to find achievement guides. |
| Organization | Mark games as played or unplayed, add them to **Play later**, rate them, write notes, or hide them. |
| Recommendations | See the daily pick and similar games in your library. Get a random pick that matches your preferences from your unplayed games or **Play later** list. |
| Purchase history | Search Microsoft Store orders by product name, product ID, or SKU. Check purchase dates, amounts, and order status. |
| Library stats | See your most played games, favorite genres, and achievement progress. Compare your ratings with player and critic scores. |
| Backlog calculator | Set your daily playtime to estimate how many days it will take to finish a list of games. The estimate includes only games with known completion times. |
| Backups and exports | Create or restore a JSON backup, or export the current filtered results to CSV. |
| Smart lists | Save a search, tab, filters and sort order together. Filter by Simplified, Traditional, any Chinese or unknown language support. |
| Progress | Tag games and mark them in progress, finished, on hold or dropped. Xbox achievement completion is tracked separately. |
| Spending | See net spending, discounts, unplayed purchases and cost per hour by year and currency. |
| Sync history and recaps | Review newly added games, playtime, achievements and Gamerscore changes. Export monthly and annual recaps as PNGs. |

On small screens, tap the dice next to the search field to switch between recommendations, monthly goals and facts. In the library filters, choose a smart list for short Chinese-language games, highly rated unplayed purchases, nearly complete achievements, untouched purchases over a year old, replay suggestions or recent activity. Combine it with other filters and remove individual filters on the toolbar. Match review groups missing, questionable and failed lookups. Open achievements to show locked items only.

When online, the statistics overview checks the official US Xbox and PC Game Pass leaving-soon catalogs for eligible subscription titles. Product IDs are matched locally. Regional availability and editions can differ. The catalogs do not give exact departure dates. Language tags do not distinguish menus, subtitles and audio.

Recaps group changes by sync date. The first sync establishes a baseline. Lifetime totals of newly discovered titles are excluded. Changes that span months count toward the later sync. Finishes use the date of each current finish mark and favorites use personal ratings for titles played in the period. Recap images hide spending and your gamertag by default. Spending uses UTC order dates and original currencies. Uncertain amounts are skipped. Per-game prices exclude ambiguous purchases, bundles with multiple base games, refunds and subscriptions.

## Sync and backups

- Your library includes games from your play history even if you don't own them. Game Pass access and trials don't count as ownership.
- The app saves order summaries locally in plain text. They exclude order numbers, payment methods, and billing addresses. Your system's credential store protects refresh tokens. Backups exclude order summaries and tokens.
- In **Settings**, you can export a JSON backup or save the current filtered results as a CSV file. Both formats use plain text and may contain account identifiers and personal notes. Keep these files private.
- In **Settings → Local profiles**, add, switch or remove libraries. Switching saves your library and orders on this device and signs you out. Sign in again to refresh. Backups include only the active profile. Resetting all data deletes all profiles. You can also unhide individual games in Settings.
- In **Settings → Sync personal data**, select **Send changes**, transfer the private JSON file to another device, then choose **Merge changes** there. Use the same Xbox account or two offline libraries. Ratings, notes, tags, Play Later and play status merge independently. Newer changes win and note conflicts prompt for a choice. Send the merged changes back for a two-way sync. Files can include the account ID and plain-text notes, and exclude orders and credentials. Share them only between trusted devices.

## Local development

Install PowerShell 7, [Native Shell 0.10.1](https://nsh.dev/docs/installation), stable Rust with rustfmt and Clippy, and libclang. Add `nsh` to your `PATH`.

You'll also need MSVC and the Windows SDK on Windows, Xcode Command Line Tools on macOS, or clang and the development packages for GTK 4 and WebKitGTK 6.0 on Linux.

Run the commands you need from the repository root.

```powershell
./scripts/nsh.ps1 run
./scripts/nsh.ps1 test
./scripts/nsh.ps1 package
```

By default, the [build script](scripts/nsh.ps1) packages the app for your current desktop platform and writes the output to `dist/`. For mobile builds, add `-Target android` or `-Target ios`. See the [NSH packaging guide](https://nsh.dev/docs/packaging) for signing requirements.

Local builds default to the version in `nsh.json`. To release, push a Git tag such as `v1.2.3`. CI sets the app version to `1.2.3` on all platforms and uses the workflow run number as the build number. It leaves `nsh.json` unchanged.

CI signs `latest.json` with the repository's `NSH_UPDATE_KEY` Actions secret. Preserve this key. Forks publishing their own builds should use their own repository, update URLs and signing keys.

## License

The original work in this project is licensed under [MIT + NO CLAUDE (MITNC-1.0)](LICENSE). The Xbox, Microsoft, Metacritic, and HowLongToBeat names and services belong to their respective owners.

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

## Sync and backups

- Your library includes games from your play history even if you don't own them. Game Pass access and trials don't count as ownership.
- The app saves order summaries locally in plain text. They exclude order numbers, payment methods, and billing addresses. Your system's credential store protects refresh tokens. Backups exclude order summaries and tokens.
- In **Settings**, you can export a JSON backup or save the current filtered results as a CSV file. Both formats use plain text and may contain account identifiers and personal notes. Keep these files private.
- Signing out removes local tokens and keeps your library. Before switching accounts, back up your library, then select **Reset all data…** to clear local data.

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

## License

The original work in this project is licensed under [MIT + NO CLAUDE (MITNC-1.0)](LICENSE). The Xbox, Microsoft, Metacritic, and HowLongToBeat names and services belong to their respective owners.

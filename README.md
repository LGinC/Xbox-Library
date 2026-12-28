# Xbox Library

[Download the latest release](https://github.com/LGinC/Xbox-Library/releases/latest) · [简体中文](README.zh-CN.md) · [Local development](#local-development)

Sync your Xbox library, track progress and achievements, and review Microsoft Store purchases. Xbox Library supports 15 languages and works offline.

![Sample Xbox library on Windows](docs/library.png)

## Quick start

| Platform | Installation |
| --- | --- |
| Windows x64 | Extract the entire ZIP and run `Xbox Library.exe`. |
| Linux x64 | Extract the entire `.tar.gz` and run `XboxLibrary`. |
| macOS 14+ | Open the DMG and drag the app to Applications. macOS may block it because Apple hasn't notarized it. |
| Android 8+ | Install the ARM64 APK. Debug builds may fail to install over an existing version. |
| iOS 15+ | Extract and sign the `.app` before installing it on a device. |

- Choose **Connect with Xbox** and enter the app's code at [microsoft.com/link](https://www.microsoft.com/link). Only use codes for sign-ins you started. Never share them.
- To work offline, choose **Add manually**, turn off online lookups and enter one game per line.

## Features

- Organize games with tags, filters and smart lists. Add ratings and notes.
- Pick your next game using Metacritic scores and HowLongToBeat estimates, or draw a random game from **Play later**.
- Track playtime and achievements, find guides on TrueAchievements and export monthly or annual recaps.
- See each game's purchase price, discount and local currency estimate. Compare net spending, average discount and cost per hour by year and currency.

<details>
<summary>How recaps and spending are calculated</summary>

- Recaps group changes by sync date. If a year lacks comparable syncs, the annual recap shows lifetime achievements and Gamerscore for games last played that year. Exports hide your gamertag and spending by default.
- Average discount gives each eligible item equal weight. Full-price purchases count as 0%. Free redemptions, refunds and items with unknown original prices are excluded.
- **Settings → Local currency** follows the app language unless you choose a currency. Each order keeps only the current conversion.
- The app sends only date ranges and currency codes to [Frankfurter](https://frankfurter.dev/). Estimates use the UTC order date or the latest rate from the preceding 14 days. Orders without a rate count only in their original currency.

</details>

## Sync and backups

In **Settings**, back up the active profile as JSON, export filtered results as CSV or use **Sync personal data** to merge changes across devices. Keep exports private. They may contain account IDs and plain-text notes.

Order summaries are stored locally in plain text. Backups and sync files exclude orders and credentials. Resetting all data deletes every local profile.

## App updates

Check for updates in **Settings → App updates**. Desktop updates replace the app folder, so keep personal files elsewhere. Third-party mirrors can see your IP address and public update paths.

On Android, the app downloads and verifies the release APK, then opens the system installer. Allow installs from Xbox Library if prompted and confirm the update. Older builds and builds signed with a temporary debug key use the browser download link.

## Local development

Install PowerShell 7, Node.js LTS, [Native Shell 0.11.1](https://nsh.dev/docs/installation), stable Rust with rustfmt and Clippy, and libclang. Add `nsh` to your `PATH`.

Windows also needs MSVC and the Windows SDK, macOS needs Xcode Command Line Tools, and Linux needs clang and the GTK 4 and WebKitGTK 6.0 development packages.

From the repository root, install dependencies, then run, test or package the app.

```powershell
npm ci
./scripts/nsh.ps1 run
./scripts/nsh.ps1 test
./scripts/nsh.ps1 package
```

The [build script](scripts/nsh.ps1) writes desktop packages to `dist/`. For mobile, add `-Target android` or `-Target ios`. See the [NSH signing requirements](https://nsh.dev/docs/packaging).

On `v*` tags, CI signs the update manifest with `NSH_UPDATE_KEY`. Forks publishing releases should use their own update URLs and signing keys.

For Android updates, set `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEY_ALIAS` and `ANDROID_KEYSTORE_PASSWORD` in GitHub Actions and keep the same signing key across releases.

## License

[MIT + NO CLAUDE (MITNC-1.0)](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.txt)

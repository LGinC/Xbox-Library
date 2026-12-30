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
- Use **Discover** to search the Store, explore Game Pass collections and arrivals/departures, and browse deals and charts. Pick the right edition when adding a game. Adding it doesn't grant a license. Open a game's details for Store reviews and support links.
- **Game details → Compare editions** checks listed games, add-ons and platforms against synced permanent licenses. It flags duplicate content and compares missing items with bundles or upgrades when the Store provides enough evidence.
- In **Settings → Default store**, choose a store and up to 5 other regions. **Compare regions** in game details shows public prices in your local currency and listed Chinese language support. Estimates don't imply you can buy abroad. Game Pass collections and arrivals/departures still use US catalogs.
- **Discover → Wishlist** lets you put a game on multiple lists and set regional budgets, price and discount targets. Totals count only priced, active items. Charts show the last 100 changes per region; the lowest observed price and its latest date are retained separately. While open and online, the app checks every 6 hours. It flags either target, any drop if neither is set, and new Game Pass additions after the first check. Syncing a permanent license archives the item without losing history. You can resume tracking. Removing a region keeps history; removing an item clears it and its alerts.
- **Discover → Achievement hunter** sorts by remaining achievements or Gamerscore. Find games near completion or one unlock away. Load details on demand to browse locked achievements and the unlock timeline, pin favorites, add notes and HTTPS guides, or reveal secrets. Daily and monthly goals count only loaded achievements with a known unlock time and score.
- **Discover → Devices and installations** shows usage per drive. Sort by size or find games idle for over 90 days, finished, installed on multiple devices or leaving Game Pass. Enter a new game's size and select copies to see whether it would fit. Only copies with a known size and drive count. Nothing is uninstalled. Select **This PC** to read Windows fixed drive capacity and match Game Pass packages.
- **Discover → Game series** lets you review suggested groups, add and correct entries, sort by release date or set story order. See missing games, total playtime, achievements and what to play next. Only permanent Xbox licenses count toward collection progress. Set `IGDB_CLIENT_ID` and `IGDB_ACCESS_TOKEN` to look up a series by name on IGDB.
- **Stats → Game Pass** shows net fees, playtime and completion costs for this year or the last 30, 90 or 365 days. Record renewals, confirm how you played and compare current plans by platform. Permanently owned games are excluded. Playtime counts only complete sync intervals in the period. Current purchase prices are not actual savings.
- Sign in to check your Xbox profile, current game, friends, captures, console installations, storage and achievement history. Access depends on permissions, privacy and console availability. Windows can also match local game packages; an unmatched game may still be installed. If sync fails, check Xbox service status from the status bar.

<details>
<summary>How recaps and spending are calculated</summary>

- Recaps group changes by sync date. If a year lacks comparable syncs, the annual recap shows lifetime achievements and Gamerscore for games last played that year. Exports hide your gamertag and spending by default.
- Average discount gives each eligible item equal weight. Full-price purchases count as 0%. Free redemptions, refunds and items with unknown original prices are excluded.
- **Settings → Local currency** follows the app language unless you choose a currency. Each order keeps only the current conversion.
- The app sends only date ranges and currency codes to [Frankfurter](https://frankfurter.dev/). Orders use the closest rate within 14 days of the UTC purchase date; Store comparisons use the latest rate from today or the preceding 14 days. Missing rates leave amounts in the original currency.

</details>

## Sync and backups

In **Settings**, back up the active profile as JSON, export filtered results as CSV or use **Sync personal data** to merge changes across devices. Keep exports private. They may contain account IDs and plain-text notes.

Full backups include series, achievement marks and goals. Personal sync files also let you merge wishlist items, lists, regional price history, alerts, archives and budgets. Order summaries are stored locally in plain text. Backups and sync files exclude orders and credentials. Resetting all data deletes every local profile.

Backup and personal data files are limited to 32 MiB. If changes are unsaved, retry before exporting or switching profiles.

If the library won’t open at startup, close other instances and retry. If that fails, restore a backup or create an empty library. This signs you out and preserves the original database in `recovery-*/original.redb` in the app data folder. This copy may contain private data and is not deleted by resetting the new library.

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

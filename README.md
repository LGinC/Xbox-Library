# Xbox Library

[Download the latest release](https://github.com/LGinC/Xbox-Library/releases/latest) · [简体中文](README.zh-CN.md) · [Local development](#local-development)

Sync your Xbox library, track achievements and playtime, and review Microsoft Store purchases. Xbox Library supports 15 languages and works offline.

![Sample Xbox library on Windows](docs/library.png)

## Quick start

| Platform | Installation |
| --- | --- |
| Windows x64 | Extract the entire ZIP and run `Xbox Library.exe`. |
| Linux x64 | Extract the entire `.tar.gz` and run `XboxLibrary`. |
| macOS 14+ | Open the DMG and drag the app to Applications. macOS may block the app because it is not notarized. |
| Android 8+ | Install the ARM64 APK. A debug build may not install over an existing version. |
| iOS 15+ | Extract and sign the `.app` before installing it on a device. |

- **Connect with Xbox:** Enter the app's code at [microsoft.com/link](https://www.microsoft.com/link). Only use codes for sign-ins you started; never share them.
- **Work offline:** Choose **Add manually**, disable online lookups and enter one game per line.

## Features

| Entry | Features |
| --- | --- |
| Library | Tags, filters, ratings and notes; Metacritic and HowLongToBeat recommendations; achievement, series and installation tools |
| Discover | Store search, Game Pass catalogs and arrivals/departures, deals, wishlist and price alerts |
| Stats | Play and collection analysis, monthly and annual recaps, spending and Game Pass value |
| Orders | Search transactions and review products, purchase prices, discounts and refunds |
| Settings | Accounts, friends, sync, backups, regions and currency, diagnostics and updates |

Adding a game does not grant a license.

## Data and updates

Data is stored locally. In **Settings**, back up JSON, export CSV or merge personal records across devices. Backup and sync files exclude orders and credentials; exports can contain account IDs and plain-text notes, so keep them private. Resetting deletes every local profile; back up first.

Check **Settings → App updates** for updates. Desktop updates replace the app folder, so keep personal files elsewhere.

## Local development

Install PowerShell 7, Node.js LTS, [Native Shell 0.12.0](https://nsh.dev/docs/installation), stable Rust with rustfmt and Clippy, and libclang. Add `nsh` to your `PATH`.

Windows also needs MSVC and the Windows SDK; macOS needs Xcode Command Line Tools; Linux needs clang and the GTK 4 and WebKitGTK 6.0 development packages.

```powershell
npm ci
./scripts/nsh.ps1 run
./scripts/nsh.ps1 test
./scripts/nsh.ps1 package
```

The [build script](scripts/nsh.ps1) writes desktop packages to `dist/`. Add `-Target android` or `-Target ios` for mobile; see the [NSH signing requirements](https://nsh.dev/docs/packaging).

When adding or changing a list, follow the [scroll rendering checks](docs/scroll-rendering.md) to verify continuous scrolling, pagination, and scroll position.

## License

[MIT + NO CLAUDE (MITNC-1.0)](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.txt)

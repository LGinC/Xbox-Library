# Xbox Library

用 [Native Shell 0.10.1](https://nsh.dev/) 和 Rust 构建的游戏库，面向 Windows、macOS、Linux、iOS 和 Android。功能参考 [Xbox Library for Metacritic](https://github.com/darkmehmet/xbox-library-metacritic)，可读取原扩展的 JSON 备份。

![Windows 版游戏库，使用示例数据](docs/library.png)

## 快速使用

桌面版在对应系统上打包。Windows 和 Linux 需要完整解压安装包，保留可执行文件旁的 `nsh` 资源目录和动态库。

| 平台 | 启动方式 | 登录窗口 | 刷新令牌保护 |
| --- | --- | --- | --- |
| Windows | 解压 `Xbox Library.zip`，运行 `Xbox Library.exe` | [WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) | 当前用户的 DPAPI |
| [macOS 14+](https://nsh.dev/docs/macos) | 打开 `Xbox Library.app` | 系统 WKWebView | 当前用户的登录钥匙串 |
| [Linux](https://nsh.dev/docs/linux) | 解压 `Xbox Library.tar.gz`，运行目录内的 `XboxLibrary` | GTK 4.14+ 和 WebKitGTK 6.0 | 桌面会话的 Secret Service，如 GNOME Keyring |
| [iOS 15+](https://nsh.dev/docs/ios) | 通过签名包安装，或在模拟器中运行 | 系统 WKWebView | iOS 钥匙串，限本机解锁后访问 |
| [Android 8+](https://nsh.dev/docs/android) | 安装匹配设备架构的 APK | Android System WebView | Android Keystore 保护密钥，密文保存在应用的免备份目录 |

首次打开可以选择以下方式。

- **手动添加**支持每行一个游戏名称，自动清理列表序号并去重。关闭自动查询后可以离线录入和管理。
- **恢复备份**可导入原扩展或本应用导出的 JSON。应用先检查格式，再显示游戏数量并请求确认。恢复会替换本机数据，建议先备份。
- **连接 Xbox**会弹出微软登录页。在窗口中使用绑定 Xbox 的个人 Microsoft 账户登录。授权完成后自动同步游玩记录、成就、游玩时长和可访问的已购游戏。手动添加的游戏始终保留。

支持简体中文、英语和土耳其语。搜索可匹配原名和已缓存的译名。用 `/` 聚焦搜索框，`R` 随机选游戏，`S` 切换统计页，`Esc` 关闭弹窗。点击游戏可修正匹配、标记状态、填写时长、评分和记录笔记。稍后玩、已玩和未玩标记优先于自动判断规则。

在设置中导出完整备份或当前筛选结果的 CSV，文件写到应用数据目录。桌面版在文件管理器中定位，手机版打开系统分享面板，供你选择保存位置或接收应用。备份和 CSV 都是明文，可能包含账户标识和个人笔记，请妥善保管。

## Xbox 登录与数据来源

普通用户无需注册应用或填写客户端 ID。[登录窗口](docs/microsoft-login.png)使用 [NSH WebView](https://nsh.dev/docs/web-view-and-video) 的 `incognito` 模式。关闭窗口可取消授权。应用只处理授权回调，不读取密码、Cookie 或其他浏览器的登录会话。

Windows、macOS、Linux 和 iOS 的登录窗口使用临时网站数据。Android 的 WebView 仍会共享本应用的 Cookie 和网站存储，因此 Android 交互登录会向微软请求 `prompt=login`，即使上次登录的 Cookie 还在也需要重新验证。退出应用内授权不会清除 Android WebView 的网站数据。

短期访问令牌和 Xbox 票据只保留在 Rust 内存中。刷新令牌独立于游戏库和备份保存。Windows 沿用 DPAPI 密文，其他四个平台通过 [nsh-secure-storage](https://docs.rs/nsh-secure-storage) 访问系统凭据，普通存储中仅保留随机索引。系统密钥环不可用时请先确认服务已启动且已解锁，应用不会回退到明文保存。

重启后或票据临近过期时，应用在下一次访问 Xbox 时自动续期。收到新刷新令牌后立即替换旧令牌。网络中断会保留授权，微软撤销授权后再次同步会弹出登录页。

在设置中选择“退出登录”可删除本机授权并保留游戏库。重置数据或恢复备份也会删除授权。为避免合并不同玩家的记录，切换账户前请先导出备份，再重置本地数据。

| 来源 | 用途与限制 |
| --- | --- |
| Xbox Live、Microsoft Store | 读取历史、成就、时长及已购目录。商店市场为 US。应用和账号权限可能限制已购查询，失败时保留上次的购买记录。 |
| Metacritic | 按游戏名称获取玩家与媒体评分、类型、年份和封面，缓存 14 天。可在详情中粘贴正确的游戏网址。 |
| HowLongToBeat | 查询主线、主线加支线和全收集时长，缓存 30 天。请求间隔至少 1.3 秒。遇到 429 暂停重试，遇到 403 停止本批次查询并保留已有时长。手动时长不会被自动刷新覆盖。 |

第三方服务的接口和可用性可能变化。可在不登录的情况下管理手动导入的游戏。

## 开发和验证

发布者在 Microsoft Entra 配置一次支持个人 Microsoft 账户的桌面应用，在“移动和桌面应用程序”中注册 `https://login.microsoftonline.com/common/oauth2/nativeclient`。个人账户需要在 [Microsoft Graph 应用清单](https://learn.microsoft.com/entra/identity-platform/reference-microsoft-graph-app-manifest) 中设置 `api.requestedAccessTokenVersion` 为数字 `2`。项目的公开应用 ID 位于 `oauth.rs`，使用授权码和 PKCE（S256），请求 `XboxLive.signin offline_access`。桌面应用无需客户端密钥。

微软的 [MSAL 支持列表](https://learn.microsoft.com/entra/identity-platform/reference-v2-libraries) 未列出 Rust 桌面客户端。[azure_identity](https://docs.rs/azure_identity/) 的[交互式浏览器登录](https://github.com/Azure/azure-sdk-for-rust/issues/2417)仍是功能请求。本项目在 Rust 中按[微软授权码流程](https://learn.microsoft.com/entra/identity-platform/v2-oauth2-auth-code-flow)处理 WebView 回调和令牌轮换，再单独交换 Xbox Live 和 XSTS 票据。

构建脚本使用 PowerShell 7、[NSH 0.10.1](https://nsh.dev/docs/installation)、Rust stable、rustfmt 和 Clippy。把对应系统的 `nsh` 加入 PATH，或将完整 SDK 解压至 `~/.nsh/sdk/0.10.1/`。编译 QuickJS 绑定需要 libclang，必要时设置 `LIBCLANG_PATH`。

- Windows x64 需要 Visual Studio C++ 生成工具、Windows SDK 和 MSVC 工具链，可用 `rustup toolchain install stable-x86_64-pc-windows-msvc --component rustfmt,clippy` 安装 Rust 工具链。
- macOS 需要 Xcode 命令行工具。开发版重新构建后，钥匙串可能再次请求访问许可。
- Linux 需要 clang、GTK 4 和 WebKitGTK 6.0 开发包。以 Ubuntu 24.04 为例，安装 `clang libclang-dev libgtk-4-dev libwebkitgtk-6.0-dev`。原生无界面测试还需要 Xvfb。登录测试需要可用的 Secret Service 会话。
- iOS 需要 macOS、Xcode 和对应的 Rust 编译目标。真机使用 `aarch64-apple-ios`，Apple 芯片模拟器使用 `aarch64-apple-ios-sim`。
- Android 需要 JDK、Android SDK、Build Tools、API 35 和 NDK。设置 `ANDROID_HOME`，必要时指定 `ANDROID_NDK_HOME`。给脚本使用的 Rust 工具链安装 `aarch64-linux-android` 目标。Windows 上运行 `rustup target add aarch64-linux-android --toolchain stable-x86_64-pc-windows-msvc`。

```powershell
./scripts/nsh.ps1 build
./scripts/nsh.ps1 check
./scripts/nsh.ps1 lint
./scripts/nsh.ps1 test
./scripts/nsh.ps1 desktop-test
./scripts/nsh.ps1 run
./scripts/nsh.ps1 package
```

首次构建需要下载缺失依赖。如果已配置 Cargo 离线模式且缓存不全，可在构建终端临时设置 `$env:CARGO_NET_OFFLINE = 'false'`。脚本自动选择当前桌面系统，产物位于 `dist/`。如果旧版正在该目录中运行，新版会放在 `dist/latest/`，ZIP 或 tar.gz 路径不变。Windows 额外安装 Inno Setup 6 才会生成安装向导。

用 `-Target` 选择移动端。Android 默认生成 ARM64 测试 APK，模拟器可以指定 `--abi x86_64`。iOS 真机包需要发布者提供签名身份和描述文件。移动端产物和许可文件放在 `dist/<目标>/`，发布时请一同分发，正式签名按 [NSH 打包文档](https://nsh.dev/docs/packaging) 配置。

```powershell
./scripts/nsh.ps1 run -Target android
./scripts/nsh.ps1 package -Target android
./scripts/nsh.ps1 run -Target ios
./scripts/nsh.ps1 package -Target ios-simulator
./scripts/nsh.ps1 package -Target ios --sign $env:IOS_SIGN --profile $env:IOS_PROFILE
```

脚本复用 Cargo 的 registry 和 git 缓存。未设置 `CARGO_TARGET_DIR` 时，共享编译目录默认使用 `$CARGO_HOME/targets/nsh-0.10`，没有 `CARGO_HOME` 时使用 `~/.cargo/targets/nsh-0.10`。脚本默认关闭增量编译，保留已有环境变量，执行完恢复环境。直接调用 Cargo 或 NSH 时需要自行设置外部目标目录。安装了 [cargo-cache](https://crates.io/crates/cargo-cache) 后，可运行 `./scripts/nsh.ps1 cache` 查看目标路径和依赖缓存用量。该命令不会清理缓存。

## 持续集成与发布

向任意分支推送时，[GitHub Actions](.github/workflows/ci.yml) 在 Windows 上执行 `cargo fmt --check`、`nsh build` 和 `nsh test`，涵盖 Rust 扩展、TSX 应用和两端的单元测试。构建目录放在项目外，Actions 复用 Cargo 缓存。

推送 `v*` 标签（如 `v1.0.0`）并通过同一组检查后，工作流并行打包 Windows x64、Linux x64、macOS Universal、Android ARM64 和 iOS ARM64。五个平台全部成功后才会创建 GitHub Release，附上安装包和许可文件。其他标签不触发工作流。打标签前请更新 `nsh.json` 的应用版本，构建编号使用 Actions 运行编号。

macOS 使用临时签名，未经 Apple 公证，下载后可能被 Gatekeeper 阻止。iOS 的 ZIP 包含未签名的 `.app`，需要签名和描述文件才能安装。Android 如需固定的发布签名，在仓库的 Actions Secrets 中配置以下三项。

- `ANDROID_KEYSTORE_BASE64`，发布密钥库文件的 Base64 内容。
- `ANDROID_KEYSTORE_PASSWORD`，密钥库密码，NSH 同时用它访问签名密钥。
- `ANDROID_KEY_ALIAS`，密钥别名。

三项都未配置时生成文件名带 `debug` 的测试 APK，临时签名可能导致新版本无法覆盖安装。只配置其中一部分会使打包失败。

## 数据流和目录

Rust 持有唯一可写的游戏库。应用启动时通过 `Library.observe()` 订阅 NSH 原生信号，得到只读的 `Accessor<GameIndex | null>`。界面发送标记游戏、修改笔记、调整偏好等具体操作。Rust 校验参数并写入 NSH Storage，成功后才发布新视图。写入失败时，列表、统计和导出继续读取上次保存成功的版本。

搜索、排序、推荐、统计和 CSV 都使用同一版本的索引。输入搜索词只向 Rust 传递查询文本，列表按返回的位置显示游戏。TSX 保留当前输入、弹窗、选中项和未提交的表单，负责文案、图表绘制与系统文件交互。评分队列、限流、取消、账户校验和备份解析均在 Rust 内执行。每日推荐和统计按 UTC 日期计算。

| 路径 | 职责 |
| --- | --- |
| `App.tsx`、`nsh.json`、`theme.json` | 应用入口、窗口与能力声明、深色主题 |
| `src/pages/`、`src/components/`、`src/ui/` | 页面、复用的游戏组件、基于 nsh/base 的控件 |
| `locales/` | 通过 NSH 内置 i18n 加载的简体中文、英文和土耳其语文案 |
| `src/core/state.ts`、`src/store.ts` | 订阅原生视图、转发界面事件、处理对话框与文件选择 |
| `src/core/i18n.js`、`src/services/` | 展示格式、报表类型、进度和导出列名的翻译 |
| `ext/xbox-native/src/library.rs`、`model.rs`、`edits.rs` | 游戏库的读取、迁移、命令校验、持久化和状态发布 |
| `ext/xbox-native/src/index.rs`、`browse.rs`、`summary.rs` | 搜索索引、筛选、排序、推荐、统计与报表入口 |
| `ext/xbox-native/src/oauth.rs`、`auth.rs`、`vault.rs` | 微软授权与续期、Xbox 票据交换、各平台凭据存储 |
| `ext/xbox-native/src/sync.rs`、`scores.rs`、`localize.rs` | 通过 NSH 网络栈同步 Xbox、评分、时长和译名 |
| `ext/xbox-native/src/backup.rs`、`export.rs` | 原扩展格式的 JSON 备份校验、恢复与 CSV 导出 |
| `tests/` | NSH 界面交互、手机安全区域、分享、只读订阅、桥接和模拟网络测试 |
| `ext/xbox-native/tests/unit/` | Rust 单元测试，使用测试模块路径访问私有函数 |
| `.nsh/` | NSH 自动生成的声明、工作区和临时文件，已忽略 |

`nsh check` 从 Rust 模块声明生成 TypeScript 接口。`./scripts/nsh.ps1 test` 运行本地 crate 的 Rust 测试和根目录 `tests/` 的 NSH 测试。`desktop-test` 在当前桌面宿主上运行 `tests/App.test.tsx`，微软与 Xbox 响应使用模拟数据。NSH 的模拟文件选择器只支持无界面测试，因此备份选取和恢复确认单独放在 `tests/backup.test.tsx`。

## 许可

本项目的原创部分采用 [MIT + NO CLAUDE（MITNC-1.0）](LICENSE)

Xbox、Microsoft、Metacritic 和 HowLongToBeat 的名称及服务归各自所有者所有。
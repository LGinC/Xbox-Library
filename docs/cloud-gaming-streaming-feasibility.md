# Xbox Library 集成云游戏与串流的可行性

初次研究日期：2026-12-31；历史代码基线：`050d114`，Native Shell 0.11.1。研究对象主要是 Xbox Cloud Gaming 与 Xbox 主机 Remote Play，另说明 PC 串流的边界。该阶段仅新增研究文档，没有实现功能。

后续已基于 NSH 0.12 实现 WebView 入口、动态服务器列表及延迟升序排序。本文保留初始研究结论；当前实现与验证范围见[WebView 游玩实现与验证](webview-play.md)。

**结论：官方网页入口可作为低成本首版；应用内游玩值得做一个 Windows WebView 验证原型；完整自研串流客户端目前不适合直接立项。** 现有代码能够提供目录、商品标识、主机列表及界面入口，但还没有串流会话和实时音视频能力。以下将已核实事实、工程判断与待验证事项分开描述。

| 路线 | 可行性判断 | 成本与主要限制 | 建议 |
| --- | --- | --- | --- |
| 系统浏览器打开 Xbox 云游戏 / Remote Play | 高；已有官方入口和应用外链能力 | 用户可能另行登录；游戏资格由官网判断；离开应用界面 | 首版采用 |
| NSH WebView 内加载官方完整网页 | 有条件可行，尚未实测 | 登录、手柄、解码、全屏、账号隔离与平台差异 | 先做 Windows 原型，保留浏览器回退 |
| 启动用户已安装的第三方客户端 | 有条件可行 | 依赖客户端安装、启动接口与维护状态；当前应用仅开放 HTTPS 外链 | 有明确使用需求时再做 |
| 自研 Xbox 云游戏 / 主机串流客户端 | 社区项目证明存在实现路径，但本项目缺少关键基础 | 客户端服务契约、授权、会话、媒体与输入栈、跨平台维护 | 暂缓，不以现有登录或播放器推断已具备能力 |
| Moonlight + Sunshine 的 PC 串流 | 作为独立功能可行 | 用户需有运行 Sunshine 的 PC；不是 Xbox 串流协议 | 单独需求，优先使用外部客户端 |

## 本应用已经有什么

| 现有能力与代码 | 可以复用 | 不能据此推断 |
| --- | --- | --- |
| [构建配置](../nsh.json)、[Rust 依赖](../ext/xbox-native/Cargo.toml)、[README](../README.zh-CN.md) | Native Shell + TSX + Rust，已有 Windows / macOS / Linux / Android / iOS 产品目标 | 五个平台的 WebView 都能运行 Xbox 串流 |
| [商品解析](../ext/xbox-native/src/products.rs) `details`、[CurrentStore](../src/components/CurrentStore.tsx) | 已读取 `availableOn` 的 `XCloud` 和 `xCloudPropertiesV2.supportsTouch`，并显示云游戏 / 触屏标记 | 当前账号有订阅、当前地区能玩、已购买的任意游戏均可云玩 |
| [游戏模型](../src/core/state.ts) `Game`、[详情页](../src/pages/Details.tsx) | `productId`、`titleId`、商品详情和发现页详情 | 两类 ID 可以互换；任意 ID 都有稳定的直接启动深链 |
| [Installs 原生模块](../ext/xbox-native/src/installs.rs)、[安装页面](../src/components/Installs.tsx) | 已关联主机、安装游戏、容量等信息 | 主机已开启 Remote Play、可唤醒、在线或具备可用的串流会话 |
| [OAuth](../ext/xbox-native/src/oauth.rs)、[认证模型](../ext/xbox-native/src/auth.rs) | 已有账号登录、票据更新等管理基础 | 现有 Xbox Live / 商店票据可直接用于串流，或与网页自动共享登录 |
| [外链使用范例](../src/components/Updates.tsx)、[通用控件](../src/ui/controls.tsx) | `openUrl`、`Action`、打开失败反馈 | 当前已支持启动任意本机程序或自定义 URI scheme |
| [媒体组件](../src/components/StoreMedia.tsx) | 预告片播放、全屏界面、横竖屏等交互经验 | 普通 `Video` / HLS / DASH 点播等于低延迟双向串流 |

`nsh.json` 当前只允许 `openUrl` 的 `https` scheme，未声明 `capabilities.webview`。生产代码中未发现 `WebView`、`RTCPeerConnection` 或手柄输入接入；Cargo 依赖也没有现成的串流客户端栈。

NSH TSX 使用 QuickJS 与原生视图，官方说明没有 DOM / Node 环境，因此不能直接把浏览器串流 SDK 或 Electron 应用放进现有 TSX 页面。[NSH 运行时说明](https://github.com/longbridge/nsh/blob/main/skills/nsh/references/tsx.md)。另一方面，NSH 本身提供 `WebView`；本机生成的 `.nsh/types/nsh/index.d.ts` 与 `types.d.ts` 也包含相应声明，不必仅为嵌入网页更换整个应用框架。

## 产品与入口

- **Xbox Cloud Gaming（云游戏）**：游戏在微软的数据中心运行，用户从设备访问。官方 Web 入口为 <https://www.xbox.com/play>。云游戏并不要求用户拥有 Xbox 主机，但需要满足游戏、地区和账号资格。[微软云游戏产品页](https://www.xbox.com/en-US/cloud-gaming)；[微软 GDK 串流概览](https://learn.microsoft.com/en-us/gaming/gdk/docs/features/common/game-streaming/game-streaming-overview)。
- **Xbox Remote Play（主机远程游玩）**：游戏在用户自己的 Xbox 主机上运行，客户端连接该主机。官方 Web 入口为 <https://www.xbox.com/remoteplay>。主机须开启远程功能并设置适合远程唤醒的电源选项，另需满足网络和设备要求。[远程游玩设置](https://support.xbox.com/en-US/help/games-apps/game-setup-and-play/how-to-set-up-remote-play)；[Xbox Wire 2025-04-16 公告](https://news.xbox.com/en-us/2025/04/16/xbox-april-update-buy-games-xbx-app-stream-your-own-game-console/)。
- 官网列出的 Remote Play 条件包括 Xbox Series X|S 或 Xbox One、Microsoft 账号及 Xbox 档案、兼容控制器和网络。某些游戏或多人联机可能另需 Game Pass；不能据此推断所有远程游玩都必须有订阅。[Xbox Remote Play 产品页](https://www.xbox.com/en-US/consoles/remote-play)。

## 资格与地区

- 微软云游戏产品页当前列出 Game Pass **Ultimate、Premium、Essential**，部分免费游戏只需合格地区的免费 Microsoft 账号。页面还包含云游戏时数等产品限制，因此不能沿用“只有 Ultimate 能用”或“订阅后无限时”的固定判断；具体档位、游戏、时数和价格由官网确认。[Xbox Cloud Gaming 产品页](https://www.xbox.com/en-US/cloud-gaming)。
- “Stream your own game”也不能理解成整个已购库都能云玩。首版让官网判断选定游戏的资格；本应用的 `owned`、`gamePass`、购买订单、商店地区选择和 `cloud` 标记都不能替代实时授权判定。已有[Game Pass 接口笔记](game-pass-api.md)也明确区分商品元数据与用户实际权益。
- 云游戏并非对全部游戏、国家/地区开放，微软要求以 [Xbox 支持的国家/地区](https://www.xbox.com/en-US/regions)中 **Cloud Gaming** 项为准；Xbox 账号、商店或主机在某地区可用，不等于云游戏也受支持。本次获取的地区页正文未能完整呈现按地区展开的结果，**中国大陆的具体状态未能从该官方页面独立确认**，不应在应用中硬编码结论。

## 浏览器与平台边界

微软的 [云游戏和 Remote Play 支持的浏览器列表](https://support.xbox.com/en-US/help/games-apps/cloud-gaming/supported-browsers)同时列出两个 Web 入口，并列举 Windows、iOS、iPadOS、macOS、ChromeOS 和 Android 的具体系统版本及浏览器。支持是**系统与浏览器组合**的声明，并非对所有内嵌 WebView 的支持承诺；Linux 不在所获取的列表中，不能声称官方支持或断言一定不可用。

产品页与浏览器支持页列出的部分系统版本门槛并不完全一致，应在发布前以对应设备的最新支持页和实测为准。该列表证明常见平台可使用符合要求的浏览器，但不能证明本应用内嵌 WebView 的登录、手柄、全屏、音视频解码或流播放正常。

## 开发者 API 边界

微软 GDK 的 [XGameStreaming API 列表](https://learn.microsoft.com/en-us/gaming/gdk/docs/reference/system/xgamestreaming/xgamestreaming_members)和[云感知调用示例](https://learn.microsoft.com/en-us/gaming/gdk/docs/features/common/game-streaming/game-streaming-am-i-streaming)描述的是**运行中的游戏**如何检测是否有串流客户端、接收连接事件并针对客户端优化。它们不能作为已公开通用第三方播放器 SDK 的证据。本次检索未找到微软面向普通第三方应用的公开消费者云游戏或 Remote Play 播放客户端 SDK；这只是检索结果，不能证明不存在需要商业合作或特殊授权才能获得的接口。上述 Learn 文档标注为归档，最新接口应再核对其链接的 Xbox 开发者文档。

## 内嵌网页需要验证的实际问题

工程建议是由独立的 NSH WebView 页面承载 Xbox 官网，官网负责自己的登录、会话和游戏界面，本应用负责进入、退出、错误反馈和浏览器回退。不要把外部网页桥接到本地账号票据、订单或任意原生调用，也不要把票据拼到外链中。

| 平台 | NSH 使用的网页引擎 | 原型重点 |
| --- | --- | --- |
| Windows | WebView2 | 运行时安装、网页能否开始串流、硬件解码、USB / 蓝牙手柄、窗口全屏与输入焦点；优先验证 |
| Android | `android.webkit.WebView` | WebView / 系统版本、手柄、触屏、音频、横竖屏、切后台与 Cookie 清理 |
| iOS / macOS | WKWebView | 官网登录、实时媒体、手柄、全屏和系统生命周期；Safari 能玩不等于 WKWebView 已获支持 |
| Linux | WebKitGTK 6.0 | 引擎与编解码环境、输入支持；官方浏览器列表未覆盖 Linux，必须保留外部浏览器方案 |

来源：[NSH WebView 与 Video 平台表](https://github.com/longbridge/nsh/blob/main/website/docs/web-view-and-video.md)。这是框架当前文档，不是 Xbox 对这些内嵌引擎的认证，也不是本项目 0.11.1 的实测结果。

需要解决的具体事项：

1. **权限与导航**：新增精确的 `capabilities.webview.hosts`，实际观察登录重定向所需的微软域名；现有 `network.hosts` 不等于 WebView 授权。只在需要语音时申请麦克风，不为观看游戏画面申请摄像头。对意外站外导航提供明确处理。[NSH 能力声明](https://github.com/longbridge/nsh/blob/main/website/docs/sandbox-and-capabilities.md)。
2. **账号一致性**：本地账号 A 与网页账号 B 可能不同。网页登出、本地切换账号、移除账号和重置数据都要定义清晰行为；不能声称“切换本地账号即可切换网页账号”。NSH 文档明确 Android WebView 的 `incognito` 仍共享应用的 Cookie / 存储，Windows 同时打开的隐身 WebView 也共享同一临时存储。单设一个 `incognito` 属性不能完成跨平台账号隔离。[网站数据说明](https://github.com/longbridge/nsh/blob/main/website/docs/web-view-and-video.md)。
3. **输入与显示**：验证实体手柄、断开重连、输入焦点、必要的键鼠锁定和触屏支持。首版不要自行编造触屏映射。NSH 开发文档说明 Windows 网页全屏请求不自动把宿主窗口铺满屏幕，需验证宿主窗口全屏与恢复。[全屏行为](https://github.com/longbridge/nsh/blob/main/docs/dev/elements.md)。
4. **会话生命周期**：关闭页面后停止音视频、释放手柄和麦克风；断网、网页进程退出、设备休眠和切后台时要能退出或恢复，不能只显示一个无限加载画面。
5. **数据语义**：点击“游玩”或停留在网页的时长不等于实际游戏时长。沿用现有 Xbox 历史同步，不能自动污染成就、游玩分钟数或通关状态。

## 第三方方案能复用多少

以下仅列本次读取到的一手项目资料；没有安装运行，也没有据此承诺当前所有账号均可连接。

| 项目 | 已核实事实 | 对本应用的价值与限制 |
| --- | --- | --- |
| [Greenlight](https://github.com/unknownskl/greenlight) | README 描述为 JS / TS 的 Xbox 云游戏与主机串流客户端，支持 Linux / macOS / Windows / Steam Deck；包装 `xbox-xcloud-player`；主仓库为 [MIT](https://github.com/unknownskl/greenlight/blob/main-v2/LICENSE) | 可研究会话与客户端模块划分，或由用户单独运行；不能直接当作 NSH 原生组件。主仓库 MIT 不代表完整依赖链已完成许可审查，也不代表微软提供支持承诺 |
| [Better xCloud](https://github.com/redphx/better-xcloud) | 作者将其描述为增强 Xbox 网页云游戏与 Remote Play 的用户脚本，仓库标为 MIT；列出桌面与移动平台 | 证明浏览器路径有社区实践；依赖官方网页结构与行为，适合参考，首版不内置脚本注入；具体版本与当前官网的兼容性需要实测 |
| [XBPlay](https://steamcommunity.com/app/2693120/allnews/) | 作者的 2025-09-15 公告明确停止支持，并表示计划 9 月 30 日下架 | 不适合作为新集成的长期依赖；公告计划不等于本次验证了所有商店的实际下架状态 |
| [Moonlight](https://github.com/moonlight-stream/moonlight-qt) + [Sunshine](https://github.com/SunshineStream/Sunshine) | Moonlight 是 PC GameStream / Sunshine 客户端，Sunshine 是自托管串流主机；[Moonlight 许可](https://github.com/moonlight-stream/moonlight-qt/blob/master/LICENSE)和[Sunshine 许可](https://github.com/SunshineStream/Sunshine/blob/master/LICENSE)均为 GPL v3 | 用于用户自己的 PC，不能直接连接微软云游戏或取代 Xbox 主机协议；优先考虑独立使用 |

本仓库 [LICENSE](../LICENSE) 为带额外用途限制和传递条款的 MITNC-1.0。把 GPL 代码直接并入并继续附加这些限制存在兼容性障碍，不能只补一条版权声明；须改变集成方式、取得相应授权或进行专门许可审查。此问题不应误套到已核实为 MIT 的 Greenlight / Better xCloud 主仓库。外部启动与复制、打包或链接其代码是不同集成范围。

对于完全自研的 Xbox 客户端，除 UI 外至少还需要服务允许的认证与会话建立、云排队或主机连接、实时音视频接收与硬件解码、低延迟输入、音频路由、网络恢复和诊断。主机串流还涉及主机电源状态、家庭网络上行、NAT 与远程连接条件。仓库现有 HTTP 查询、主机安装清单和点播播放器只能解决其中少数周边需求。

## 建议的最小落地范围

### 第一步：官方网页入口

在现有游戏库工具中提供“Xbox 云游戏”和“主机远程游玩”，分别用 `openUrl` 打开官方入口。可以在已有云游戏标记旁复用同一入口，文案明确为“前往 Xbox 云游戏”，不宣称直接启动当前游戏。官网自行完成登录、设备选择和资格判断。

优先使用微软公开的 `https://www.xbox.com/play` 与 `https://www.xbox.com/remoteplay` 入口并接受其正常重定向。本仓库的 `PLAY = https://play.xbox.com` 还用于 API 请求 Origin / Referer，不能为增加 UI 入口而顺手改变这些请求的既有行为。

按单个游戏或主机直接启动留待确认稳定链接契约及真实跳转行为后再加。缺少 `productId` 的手动游戏仍可使用全局入口，不以标题猜测 ID，也不根据主机安装清单拼接未验证的会话链接。

预计 **1–3 个开发日，加目标设备人工验证**。这是基于当前代码的工程估计，前提是不做按游戏直达、会员判定、内嵌播放或自定义协议启动。

### 第二步：Windows 内嵌验证

用一个独立 WebView 页面验证两种官网流程，先以实体手柄为基本输入；加返回、退出与“在浏览器打开”操作。达到下面的验收条件后再决定产品化，不因登录页能显示就宣布可用。

预计 **3–5 个开发日验证可行性**，需要可用地区的测试账号、合格游戏、实体 Xbox 主机及控制器。如果平台或服务限制阻断串流，应保留第一步成果；如果可行，再评估 Android / Apple / Linux 的各自工作量。多平台产品化需额外数周级工作，本次证据不足以给固定总工期。

### 后续改动会触及哪些地方

以下是未来实施范围，本次未修改这些文件：

| 范围 | 需要关注的调用方、配置和验证 |
| --- | --- |
| 网页入口 | `src/pages/Tools.tsx`、`src/core/urls.ts`；复用 `Action` / `openUrl` 并检查 `{ opened: false }` 与异常；同步 `locales/*.json` 的 15 种语言；相关 `tests/library-actions.test.tsx`、`tests/urls.test.ts`、`tests/i18n.test.ts` 按实际修改补最小验证 |
| 若增加游戏详情入口 | `src/pages/Details.tsx` 同时包含 `Details`、`CatalogDetails`、`GameMenu`；复用 `CurrentStore` 已有数据，核对 `tests/details.test.tsx`、`tests/current-store.test.tsx` 与现有 fixtures；不要为了一个入口全量扩展持久化 `Game` 模型 |
| 内嵌原型 | 新页面及 `App.tsx` / `src/store.ts` 路由；`nsh.json` WebView 能力；若涉及配置需核对 `.github/workflows/ci.yml` 与实际安装包权限；测试关闭、导航拒绝、加载失败和浏览器回退 |
| 账号与原生扩展 | 只有实际需要时才修改 `ext/xbox-native` 和模块导出 / 生成声明；审查登录、切换、移除、重置等调用链以及 `tests/auth-race.test.tsx`。第一步不需要修改认证、数据库、备份或 Rust 导出 |

### 原型通过条件

- **浏览器基线**：在同一账号、游戏、网络、控制器下，先确认官方支持的系统浏览器能云玩，且能连接实体主机；否则不能把服务或网络问题归因于 WebView。
- **真实运行**：WebView 内实际运行一个云游戏和一个主机游戏，各持续至少 30 分钟；记录启动时间、帧率、卡顿、音画同步、CPU / GPU / 内存，并与浏览器基线比较。30 分钟是建议测试门槛，不是已取得的结果。
- **输入与退出**：控制器连接、断开和重连正常；全屏进退可恢复；退出后音频、输入与麦克风停止，不修改库中游玩时长。
- **异常路径**：登录取消、无权益、游戏不可用、主机离线、断网重连、休眠、网页进程结束均能给出可理解反馈及退出 / 回退操作。
- **账户边界**：本地 A / 网页 B、账号切换、网页登出、本地移除和重置行为均有明确验证；日志、备份和错误信息不包含票据、Cookie 或带敏感参数的 URL。
- **逐平台发布**：Windows 通过不能代表其他平台通过。当前 README 的 Android 8+ 安装门槛尤其不能等同于微软浏览器支持页的 Android 12+ 门槛；不满足串流要求时保留库管理功能与清楚的说明。

## 本次验证边界

已检查代码、依赖、权限声明、现有测试位置，以及微软、NSH、项目作者的公开资料；已复核主要第三方项目的正文与许可证来源。官方及 NSH 在线文档会变化，框架文档中部分能力还需按锁定版本验证。

没有运行应用测试或构建，因为本次只改研究文档；没有登录用户账号、启动游戏、连接主机、测试控制器或测量延迟。中国大陆可用性、具体账号资格、单游戏 / 单主机稳定深链、第三方内嵌与消费者客户端 API 的商业授权条件仍未确认。实现前还需核查微软对应用内嵌、认证和数据使用的当前条款。

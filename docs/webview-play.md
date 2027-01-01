# WebView 游玩实现与验证

应用使用 NSH 0.12 的原生 WebView 承载 Xbox 云游戏和 Remote Play 网页。顶部“游玩”、游戏库工具以及支持云游戏的商品详情可进入。增强路线使用微软的 `/migration/clear?returnUrl=…` 退出预览入口，请求进入旧版 `www.xbox.com/<语言>/play`，并对完整返回地址编码以保留游戏链接；上游当前不支持新版 `play.xbox.com` 页面，适配器会报告不可用。主机串流模式收到增强“不支持”状态时，会在内嵌 WebView 中转到官方直达入口 `https://play.xbox.com/remoteplay`；外部浏览器入口也保留该地址。官方网页能否登录及连接主机仍取决于实际服务和设备。网页管理自己的账号和游戏会话，本应用不向网页传递游戏库账号凭据，也不根据网页停留时间写入游玩统计。

## Better xCloud 脚本和适配

集成资源为上游 `typescript` 分支提交 `ea4d19f2800cee9cfa387a0c9c37b3711cf208c7` 的完整 `6.7.14-beta` 用户脚本；早期比较中的 `main` 提交 `f883d590f15e17cf26d5612128e84d5e1cd8f04b` 属于旧分支。资源在 [better-xcloud.user.js](../src/assets/better-xcloud.user.js)，SHA-256 为 `0e6a4794c7c11a760b367c40761fa1ed8c61c59565f9150b61c0b64ec130937c`；来源信息和许可分别保存在 [better-xcloud-source.json](../src/assets/better-xcloud-source.json) 与 [better-xcloud-LICENSE.txt](../src/assets/better-xcloud-LICENSE.txt)。分发时保留该 MIT 许可和版权声明。脚本代码已固定，但上游触控及本地合作等辅助列表仍会联网获取和缓存，不能将这些数据也视为固定版本。

[Play 页面](../src/pages/Play.tsx)先读取打包资源，再将应用地区脚本和 [better-xcloud.ts](../src/services/better-xcloud.ts) 生成的增强脚本交给 WebView 的文档开始注入；脚本只在允许的 HTTPS 主文档及旧站路径运行。上游声明 `@grant none`，不需要 `GM_*` 或 `unsafeWindow`；其 WebRTC、网络和页面模块钩子需要先于网页代码安装。脚本捕获的 Android 专用 `window.AppInterface` 在本应用中未实现，普通 WebView 输入及下载能力不能由此推断成 Android 专用功能已具备。

NSH 的 [Android 打包配置](https://nsh.dev/docs/packaging/)允许通过 `android.libraries` 纳入 JAR、AAR 和 DEX；但 NSH 0.12 的 `nativeComponent` 是不接受 children 的叶节点，`native_view` 用于系统 UI 锚点，而 `WebBox` / `Page` 的 WebView 未公开鼠标捕获钩子，因此不能直接用它包装现有 WebView 实现原生指针捕获。还需找到适当的 WebView 扩展接入方案，并用 Android 设备验证。[Better xCloud Android 仓库](https://github.com/redphx/better-xcloud-android)目前尚未公开应用源代码，README 计划在 1.0 后开源；当前可复用的是已公开的网页处理器。

适配器对固定版本的完整脚本应用文本补丁，并检查每个原文锚点的匹配次数；次数不符时拒绝启动增强。补丁涵盖样式挂载、去除重复地区设置、未登录时编辑本地偏好、截图下载、主机列表失败重试和虚拟手柄重置；精确锚点及次数以 [better-xcloud.ts](../src/services/better-xcloud.ts) 为准。升级时应更新来源及 SHA-256，审查补丁和下述原型适配，重跑相关测试和原生验证，并保留上游许可。

除文本补丁外，[streaming-input.ts](../src/services/streaming-input.ts) 在上游脚本加载后接入预设访问和虚拟手柄输入方法；所需方法不存在时拒绝启动该适配。设置、截图及主机列表命令连接上游模块；截图下载完成后可由应用显示文件或发起分享，截图编码失败通过独立状态消息提示。增强就绪后可选择主机或重试初始化；未获取网页票据时仍须先登录。

虚拟手柄停用、重启和切换预设共用重置路径。中立帧使用重置前的手柄槽，避免切换槽位后旧槽仍保持按下；输入通道不可用时仍完成本地断开。这些回归使用模拟输入通道，不证明实际游戏收到了释放事件。

主机列表逐地区请求时，网络拒绝、非成功 HTTP 状态、JSON 解析失败或 `results` 不是数组均视为该地区失败，并继续尝试其他地区；后续地区返回主机时可正常使用。如果未找到主机且任何地区请求失败，则报告失败并恢复可重试状态，不能把失败伪装成空列表。所有地区均成功返回空数组才视为有效空列表。列表请求失败后的手动重试复用已获取的 XHome 令牌；尚未获取令牌时则重新进行登录初始化，不自动循环请求。能力声明和逐项待办见[功能比较](better-xcloud-feature-comparison.md)。脚本运行或设置入口的就绪状态不证明真实游戏、截图、设备输入或主机连接成功。

## Rust 与 WebView 的分工

本批迁移将部分计算和存储移到 Rust，并继续使用 Better xCloud 脚本和 Xbox 网页完成网页内的增强和串流：

- [stream_input.rs](../ext/xbox-native/src/stream_input.rs) 校验并转换键鼠预设，维护虚拟手柄的按键、相反方向及鼠标摇杆状态，生成输入帧；网页仍负责采集输入、Pointer Lock 和将输入帧交给 Xbox 网页输入通道。两者通过 [streaming-input.ts](../src/services/streaming-input.ts) 和 [streaming-native.ts](../src/services/streaming-native.ts) 桥接，切换或关闭时清理当前状态。实际游戏、物理键鼠及延迟仍待验证。
- [stream_presets.rs](../ext/xbox-native/src/stream_presets.rs) 将键鼠映射预设存入本地游戏库的 `settings.streamPresets`，负责校验、增改删和读取，最多保存 128 条。首次使用且原生预设尚不存在时，从网页原有 IndexedDB 导入一次；导入失败保留原数据并允许重试，旧 IndexedDB 数据不会被删除。若数据不满足校验要求，不能声称已经迁移成功。
- [streaming.rs](../ext/xbox-native/src/streaming.rs) 负责地区测速的地址校验、并发调度、三次采样、中位数和取消；单次匿名 HEAD 请求由 WebView 发起。

这是第一批迁移，画面、WebRTC、触控界面、网页钩子、登录、会话和多个上游增强模块仍依赖网页与 JavaScript，不能据此认定 Better xCloud 的大部分功能已经由 Rust 实现。

## 服务器列表和位置选择

参考 [Better xCloud 的 XcloudInterceptor](https://github.com/redphx/better-xcloud/blob/ea4d19f2800cee9cfa387a0c9c37b3711cf208c7/src/utils/xcloud-interceptor.ts) 的已核实契约：成功的 `/v2/login/user` 响应包含 `offeringSettings.regions`，每个条目带有 `name`、`baseUri`、`isDefault`。应用仅从这份响应生成可选服务器，不预置虚假的韩国、日本节点；相应名称只用于本地化显示。

若偏好匹配本次返回的条目，只向网页提供该条目并标为默认；未返回所选位置时保留原始响应并提示。登录失败、无权益或结构变化时不会制造成功响应。正式显示当前连接位置还须观察 `/sessions/cloud/play` 请求确实发往相应服务器。地区选择不改变账号资格和服务端限制。应用地区脚本始终是唯一地区选择来源；完整上游脚本仍保留其余设置和功能，上述补丁只禁用重复地区行及其响应选择。

此前检查的官方网页资源 [8128.1aca8038.chunk.js](https://assets.play.xbox.com/playxbox/static/js/8128.1aca8038.chunk.js) 使用上述契约，并检查 `offeringSettings.allowRegionSelection`；网页资源可能更新。该字段为 `false` 时只采用服务端默认地区，本应用同样遵守该限制。重新登录会清空旧账号的服务器和测速任务，迟到的旧请求不能覆盖新列表。

[Greenlight 的 application.ts](https://github.com/unknownskl/greenlight/blob/8e3774f71ae982832252180220e1264f9f78668e/packages/desktop/main/application.ts)同样从服务返回的地区中取默认 `baseUri`，分别为云游戏与主机串流创建客户端。其[xcloudapi.ts](https://github.com/unknownskl/greenlight/blob/8e3774f71ae982832252180220e1264f9f78668e/packages/desktop/main/helpers/xcloudapi.ts)使用 `/v5/sessions/{cloud|home}/play`。本实现复用上述地区数据模型，播放和音视频处理由 Xbox 网页和 WebView 完成，键鼠模拟手柄的部分状态计算由 Rust 完成；没有移植 Greenlight 的原生协议客户端。

服务列表及测速结果只留在当前游玩页面，选择的服务器标识通过已有 `Library.preference` 保存为 `settings.streamRegion`；默认是 `auto`。切换位置会明确提示重新加载并结束当前连接。主机串流不显示云服务器选择。

## 延迟排序

按用户要求，实际服务器按测量值**从低到高**排序；测速中、超时和失败项放在末尾。“自动”作为独立选择项保留在顶部。

Rust 校验服务返回的 HTTPS origin 并调度测速：最多并发四个地区，每个地区依次采样三次并取中位数，任一采样失败即将该地区标为失败。网页采样超时为四秒，桥接等待上限为 4.5 秒，Rust 以五秒兜底，让前一请求先释放并发槽位。单次 HEAD 请求在 WebView 中以无凭据、无缓存方式发起；NSH 原生 HTTP 接口不能可靠地在所有目标平台禁用 Cookie，因此这里保留网页请求。请求设置为不携带凭据或 Referer，不传入 Xbox 票据，也不探测任意用户输入的 URL。失败显示“无法测速”，不显示 0 ms；离开页面、重新登录或重新测速会取消旧探测。

这是包含浏览器调度、DNS / TLS 等因素的 HTTP 连接延迟估计，不能当成游戏内 Ping，也不代表某个地区已授权或一定能开始游戏。Better xCloud 的[串流统计](https://github.com/redphx/better-xcloud/blob/ea4d19f2800cee9cfa387a0c9c37b3711cf208c7/src/utils/stream-stats-collector.ts)使用已建立 WebRTC 连接的 `currentRoundTripTime`，无法直接替代连接前对整个服务器列表的测量。

## 边界与验证

- 只有 `https://www.xbox.com` 的游玩路径及 `https://play.xbox.com` 页面安装地区钩子；身份验证页不安装。只有微软串流服务域名和已知路径的响应会被处理。
- 地区和状态消息限制服务器名称、测量数值及状态格式。键鼠预设与手柄通过单独的受限原生桥访问：仅接受预设读写、转换和控制器重置、输入、停止等操作，校验消息及输入并绑定页面生命周期；它不提供任意原生接口。截图使用单独的 WebView 下载回调，原生侧不接收票据或完整登录响应。
- 全屏退出恢复原窗口状态；重试创建新的 WebView；结束连接销毁页面。页面内浏览与本地游戏库快捷键隔离。
- 网页 Cookie 与本地游戏库账号分开。Android WebView 的隐身模式不能隔离 Cookie，因此本实现没有把 `incognito` 当作账号清理，也不承诺本地退出登录会清除 Xbox 网站登录。
- 微软网页与其接口会变化。旧版钩子的来源不证明新版网页已经兼容；应以真实 WebView 的登录、服务器列表、实际会话位置和游玩结果验证，结构变化时保留原网页行为并提示未能应用偏好。

自动化用例覆盖服务器选择、未知地区和拒绝响应保留、实际会话位置识别、凭据不外传、消息输入验证、三次测量结果与升序排序，以及游玩页面导航和浏览器回退。完整上游脚本的哈希、适配补丁、加载边界和状态消息已有独立回归；这些测试与真实账号登录、云游戏、实体主机、手柄、全屏和平台生命周期分别验证，尚未通过的项目不得标记为已完成。

注入脚本与桥接的 Node 回归使用下列命令（Node 22.18+）。它们在 Node 内模拟网页环境；实际应用将注入脚本交给 WebView。Rust 回归位于 `ext/xbox-native/tests/unit/stream_input.rs`、`stream_presets.rs` 和 `streaming.rs`；NSH 逻辑与页面测试包括 `tests/streaming-native.test.ts`、`tests/streaming-page.test.tsx`、`tests/streaming-state.test.ts` 和 `tests/streaming-loader.test.tsx`。

```powershell
node --test tests/streaming-browser.test.mts tests/better-xcloud-browser.test.mts tests/streaming-input.test.mts tests/streaming-probe.test.mts
```

### 列表和滚动验证待办

遵循[列表滚动回归指南](scroll-rendering.md)，受影响范围包括游玩设置页的 NSH `Scroll`、动态服务器 `Choice` / `Select` 选项弹层、WebView 内的键鼠预设列表及编辑界面，以及上游设置和弹窗。已观察的上游容器包括 `.bx-settings-tab-contents`、`.bx-settings-tabs` 和 `.bx-dialog-content`；预设列表和其他受影响网页内容仍需逐项确认实际滚动容器。设置页和已观察的上游设置行是非虚拟化内容，分页和行回收检查不适用；服务器选项和预设列表需使用足够数据滚出首屏。

- [ ] 扩展相关回归，以足量服务器、键鼠预设及设置项通过真实滚动输入连续向下、向上，检查选项身份、文字、空白及裁剪；覆盖异步内容、窄屏和放大字体。不能只检查数据或布局。
- [ ] Windows 使用 `scripts/nsh.ps1 run` 启动开发应用，在原生窗口分别检查 NSH 选择弹层及 WebView 设置列表的连续鼠标滚轮和画面；包括页首、页尾和回滚。该原生验收仍待完成。
- [ ] 在 Android 等可用目标检查原生触摸滚动和窄屏；记录无法使用的设备或场景。

### 本批验证结果

- `./scripts/nsh.ps1 build` 与最后一次 `./scripts/nsh.ps1 check` 通过；上述四个 Node 测试文件共 40 项通过。
- NSH headless 的应用和串流回归共 27 项通过，包含 Rust 桥、预设读写、测速排序，以及四个 4.1 秒慢采样释放槽位后第五个地区仍可采样的回归；还覆盖设置页的窄窗口和放大字体滚动。测试文件为 `tests/App.test.tsx`、`tests/streaming-loader.test.tsx`、`tests/streaming-native.test.ts`、`tests/streaming-page.test.tsx`、`tests/streaming-state.test.ts` 和 `tests/streaming.test.ts`。
- `cargo test --manifest-path ext/xbox-native/Cargo.toml --locked --offline --lib stream` 筛选后 13 项通过（含 `stream_region`），347 项未选中；这不是全量单元测试。
- Windows 原生 WebView 离线夹具 1 项通过：实际滚轮下移和回滚、至少两次 Rust 控制器重置及十次输入批处理、完整帧顺序、PNG 文件头和可信点击的 Pointer Lock 获取及释放。一次先前运行出现滚轮位置未变化；补充事件诊断后的复测通过，不能据此断言滚动已稳定。
- 同一 Windows 夹具已通过网页预设表到 Rust 桥接的新增、读取、修改、重载后读回和删除检查，使用 `test.redb: memory` 隔离游戏库；重载的是 WebView。带有真实旧记录的 IndexedDB 一次导入仍待专项验证，现有导入和备份验证由 Node、Rust 与 NSH 用例覆盖。
- 为解决测试链接时的磁盘空间问题，本轮仅将 headless 和 Windows host 的构建输出缓存迁至 C 盘，原路径通过 junction 保持可用；未修改产品配置。此前的链接错误已不再阻塞上述 Windows 夹具，不能据此推断其他目标的构建结果。
- 当前真实网页验证限于未登录流程，真实账号返回的地区、实际会话、云游戏音视频和物理输入仍待验证。迁移清理入口有时会跳回新版页面，不能把旧站偶次加载成功当作稳定兼容证明。Android、iOS、macOS、Linux、真实主机及原生像素绘制仍待验证。

### 可重复的原生增强检查

[离线夹具](../tests/fixtures/streaming-enhancements.tsx)在 WebView 内加载真实打包脚本，以本地 HTML 和模拟 HTTP 响应替代 Xbox 服务，不登录账号。[手动测试](../tests/manual/streaming-enhancements.tsx)检查完整设置标签、重复地区选项移除、原生滚轮、IPv6 偏好重载、两个地区钩子的组合结果，以及合成画布截图保存后的 PNG 文件头。当前夹具使用上游处理器、原生输入桥、合成键盘事件和模拟输入通道，覆盖按下、释放、相反摇杆方向、重复键、停止时按住方向及重启复位，并检查中立帧；它不证明真实 Xbox SDK 已接受输入。夹具通过真实点击请求并释放 Pointer Lock；独立自动键盘注入探针产生的 `code` 为空，限制了自动化按键验证，不能据此推断物理键盘不可用。

沿用[滚动指南](scroll-rendering.md)的 MSVC / Cargo 环境。NSH 通过 `.test.tsx` 后缀识别测试，以下临时入口避免默认无 WebView 的 CI 运行这项原生检查：

```powershell
New-Item -ItemType Directory -Path .work -Force | Out-Null
$nativeTest = Get-Content tests/manual/streaming-enhancements.tsx -Raw
$nativeTest.Replace('../fixtures/streaming-enhancements.tsx', '../tests/fixtures/streaming-enhancements.tsx') |
  Set-Content .work/streaming-enhancements.test.tsx -Encoding utf8
& "$HOME/.nsh/sdk/0.12.0/bin/nsh.exe" test .work/streaming-enhancements.test.tsx --target windows --headless
```

未登录生产路径 smoke 使用 [streaming-production.tsx](../tests/manual/streaming-production.tsx)：接受 `ready` 或 `unsupported`，但 `failed` 会断言失败；结束时移除 WebView。沿用上面的环境变量和临时目录，可通过以下命令运行：

```powershell
$productionTest = Get-Content -Raw tests/manual/streaming-production.tsx
$productionTest.Replace('../../App.tsx', '../App.tsx') | Set-Content -LiteralPath .work/streaming-production.test.tsx -Encoding utf8
& "$HOME/.nsh/sdk/0.12.0/bin/nsh.exe" test .work/streaming-production.test.tsx --target windows --headless
```

本批已按上述命令重跑留存的未登录生产测试，1 项通过；云游戏及主机模式均报告增强就绪，结束后 WebView 已移除。日志为 `.work/streaming-rust-production.log`；这不证明登录后的地区列表或实际串流成功。

本批 Windows 离线夹具使用 800×800 窗口，使 WebView 中点位于设置面板内；连续滚轮下移并回滚后核对可见行和位置，结果通过，但此前一次位置未变化。实际滚动容器为 `.bx-settings-tab-contents`，不是内部 `.bx-settings-tab-content`；外层 `.bx-navigation-dialog` 的固定定位子元素才有可见尺寸。设置为非虚拟化内容，分页和回收检查不适用。

另以 `scripts/nsh.ps1 run` 启动独立数据目录的开发探针，附加后发送连续原生滚轮：下移至 3400，回滚至 0，可见行保持非空并回到首行。**像素绘制验收仍待补齐**：该环境的窗口捕获插件及 computer-use runtime 不可用，系统屏幕捕获失败，NSH 的 `PrintWindow` 截图只返回初始 WebView 画面。位置及 DOM 断言不能代替实际绘制检查。

### Android 手动检查与环境阻塞

`nsh.json` 已通过 NSH 0.12 支持的 `android.permissions` 声明 `VIBRATE`，供上游网页使用 `navigator.vibrate`；SDK 默认权限不包含它。此前旧测试 APK 也未声明该权限。新 APK 的合并清单以及实际震动仍待构建与真机验证，声明权限不代表所有 WebView 都支持该能力。

[Android 手动测试](../tests/manual/streaming-enhancements-android.tsx)复用离线夹具，通过原生触摸拖动检查设置列表下滚、回滚、行身份、偏好重载和 PNG 下载，不执行 Windows Pointer Lock 检查。该文件已通过静态检查，尚未在 Android 上运行。

连接 Android 设备或启动模拟器后，沿用上述 Rust 环境，使用 `adb devices -l` 返回的实际设备序列号；以下 `emulator-5580` 是本轮独立测试模拟器的预定端口：

```powershell
$androidTest = Get-Content tests/manual/streaming-enhancements-android.tsx -Raw
$androidTest.Replace('../fixtures/streaming-enhancements.tsx', '../tests/fixtures/streaming-enhancements.tsx') |
  Set-Content .work/streaming-enhancements-android.test.tsx -Encoding utf8
& "$HOME/.nsh/sdk/0.12.0/bin/nsh.exe" test .work/streaming-enhancements-android.test.tsx --target android --device emulator-5580
```

本机已安装 API 35 x86_64 镜像、MSVC 工具链对应 Android target，WHPX 检查通过。已在 `.work/android-home` 创建独立 AVD，未修改用户现有 AVD。模拟器两次启动均因空间检查退出：要求 7,372.8 MB，D 盘当时约 2,610 MB；显式 `-partition-size 1024` 仍被调整为 6 GiB 数据分区。没有 Android 设备处于连接状态，尚无 Android 运行或绘制通过的证据。已请求将可用空间增加到至少 10 GB，再继续验证。

此前执行 `$env:CARGO_TARGET_DIR='D:/tools/rust/cargo/targets/nsh-0.11'; ./scripts/nsh.ps1 package -Target android`：`hostRust` 和 `Appbundle` 阶段成功，自动安装 NSH 0.12 Android runtime 后开始构建 arm64-v8a `libnsh.so`。D 盘可用空间由约 2.7 GB 降至不足 750 MiB，确认进程 PID、启动时间及命令行后停止构建进程树；命令以退出码 1 结束，未生成新 APK。记录时 D 盘约有 777 MB、C 盘约有 3.7 GB 可用空间。构建缓存已保留，释放空间后可沿用相同 `CARGO_TARGET_DIR` 重试。`dist/android/Xbox Library.apk` 仍是 2026-12-23 18:28:29 +08:00 的旧包（14,383,526 字节），不能用于证明新增的 `VIBRATE` 权限已进入 APK。

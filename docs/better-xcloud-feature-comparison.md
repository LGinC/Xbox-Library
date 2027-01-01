# Better xCloud 与当前应用的功能差异

本次比较依据 Better xCloud 官方文档及当前工作区代码。最初比较使用的 `main` 分支提交 `f883d590f15e17cf26d5612128e84d5e1cd8f04b` 是旧分支；目前集成的是 `typescript` 分支提交 `ea4d19f2800cee9cfa387a0c9c37b3711cf208c7` 的完整脚本 `6.7.14-beta`。上游功能列表示文档及打包代码中提供的能力；打包和接线不等于对应网页、游戏及设备上已验证可用。

## 模拟手柄的几种含义

- **屏幕触控手柄**：在触屏设备上提供手柄操作。Better xCloud 可为原本没有触控支持的游戏启用通用触控手柄，也支持自定义触控布局。文档要求设备支持触控，移动浏览器的“桌面模式”会关闭这项能力。[全局设置](https://better-xcloud.github.io/features/#touch-controller)
- **键鼠模拟手柄**：键盘和鼠标映射为手柄输入，支持按键重映射、鼠标灵敏度、多个预设及鼠标对应的左右摇杆选择。文档限定为桌面浏览器或 Better xCloud Android 应用；Safari iOS 和普通 Chromium Android 浏览器受 Pointer Lock 支持限制。[Virtual controller](https://better-xcloud.github.io/mouse-and-keyboard)
- **原生键鼠**：游戏直接接收鼠标与键盘，和模拟手柄是两种输入路径。需要游戏支持；Better xCloud 文档还列有桌面 Chrome / Edge / Chromium 与其 Android 应用的平台条件。[全局设置](https://better-xcloud.github.io/features/#mouse-keyboard)

应用打包 Better xCloud 输入模块，并将部分键鼠映射状态及预设持久化迁至 Rust；输入采集、Pointer Lock、网页输入通道和触控界面仍依赖网页及 WebView。实际能力取决于游戏、网页和设备，真实游戏输入仍待验证。应用没有接入 Better xCloud Android 专用的 `AppInterface`，不能将其专用指针捕获和设备能力视作已经具备。NSH 支持打包 Android 库，但现有 WebView 没有公开原生鼠标捕获钩子；上游 Android 应用源码尚未公开，接入方案及设备验证仍待完成，详见[实现记录](webview-play.md#rust-与-webview-的分工)。

## 功能对比

| 功能 | Better xCloud | 当前 Xbox Library |
| --- | --- | --- |
| 云游戏与主机串流 | 提供网页增强及 Remote Play 支持 | WebView 和上游主机列表入口已接线；主机模式在增强报告不支持时转到内嵌官方 Remote Play；真实账号、云游戏和实体主机验证待办 |
| 屏幕虚拟手柄及自定义布局 | 通用触控手柄、自定义布局和按钮样式 | 完整上游模块已打包，设置入口已接线；触屏操作、布局及持久化待设备验证 |
| 键鼠模拟手柄 | 改键、鼠标映射摇杆、灵敏度、多预设 | Rust 校验及转换映射、维护按键和摇杆状态；WebView 采集输入、管理 Pointer Lock 并发送手柄帧。预设存入应用本地库，可从原 IndexedDB 一次导入；真实键鼠和游戏输入待验证 |
| 原生键鼠增强 | 按游戏及平台条件支持 | 上游模块已打包；普通 WebView 能力及 Android 专用接口缺失需分别验证 |
| 服务器选择 | 可选择服务器地区 | 以 Xbox 返回的动态地区和应用自己的选择为准，遵守 `allowRegionSelection`；隐藏上游重复选项并禁用其地区重写 |
| 地区列表延迟 | 已核实的 Ping 功能是串流中的 WebRTC 统计；本次未确认其具有同类列表测速排序 | Rust 调度 WebView 的匿名 HEAD 采样，按三次测量中位数升序排序，超时或失败项置后；真实账号列表待验证 |
| IPv6 偏好 | 文档提供优先 IPv6 服务器设置 | 上游设置及模块已打包；实际网络行为待验证 |
| 游戏内网络和性能统计 | Ping、解码帧率、解码耗时、码率、丢包和丢帧 | 上游统计模块已打包；连接前 HTTP 估算与 WebRTC 统计不同，实际数值待验证 |
| 画面与码率 | 目标分辨率、画质、码率上限、清晰度增强、画面比例和滤镜 | 上游设置及播放器模块已打包；选项、实际效果及平台支持待验证 |
| 音量与震动 | 音量增强、手柄和设备震动设置、震动强度 | 上游模块已打包，Android 已声明网页震动所需的 `VIBRATE` 权限；最终 APK 清单、音频、手柄震动及设备震动待验证 |
| 游戏画面截图 | 捕获串流当前帧，可排除触控控件等界面 | 截图命令及下载处理已接线；真实游戏截图、保存和分享待验证 |
| 本地合作游玩 | 文档声明支持部分合作游戏 | 上游模块及支持游戏列表加载已打包；多手柄与实际合作游戏待验证 |
| 基础应用控制 | 具备网页设置与游戏内菜单 | 返回、结束连接、重试、全屏、浏览器回退及服务器偏好保留；本批 Windows 未登录云游戏和主机入口均报告增强就绪，退出清理通过；登录后流程仍待验证 |

当前实现依据：[Play 页面](../src/pages/Play.tsx)、[地区脚本](../src/services/streaming.ts)、[网页输入桥](../src/services/streaming-input.ts)、[Rust 虚拟手柄](../ext/xbox-native/src/stream_input.rs)、[Rust 预设](../ext/xbox-native/src/stream_presets.rs)、[Rust 测速调度](../ext/xbox-native/src/streaming.rs)和[实现与验证记录](webview-play.md)。这只是第一批 Rust 迁移；串流、网页钩子、触控界面及其他上游功能仍依赖网页和 JavaScript。

上游主机列表适配检查 HTTP 状态和 `results` 数组结构，发生网络、解析或响应错误时继续尝试其他地区；未找到主机且任一地区失败时保留重试，所有地区成功返回空数组才显示有效空列表。用户可在增强就绪后重新选择主机。固定版本脚本按适配器中的精确锚点校验，并另行安装输入桥，详见[适配记录](webview-play.md#better-xcloud-脚本和适配)。

## 持续验证清单

- [x] 本批 `build`、`check`、40 项 Node、27 项 NSH headless 以及筛选后的 13 项 Rust 单元测试通过；NSH 覆盖四个 4.1 秒慢采样释放槽位后第五个地区的采样。全量 Rust 测试另计。
- [x] Windows 离线 WebView 夹具 1 项通过：设置列表滚轮下移和回滚、Rust 控制器桥的重置与输入批处理、帧顺序、PNG 文件头和 Pointer Lock 获取及释放。此前一次滚动位置未变化，补充事件诊断后复测通过，稳定性仍需观察。
- [x] 实际 WebView 预设表通过 Rust 桥接完成新增、读取、修改、重载后读回和删除；使用测试专用内存游戏库。真实旧 IndexedDB 数据导入仍待专项验证。
- [x] 本批 Windows 生产入口未登录 smoke：云游戏和主机模式均报告增强就绪，结束后移除 WebView。
- [ ] 真实账号的地区列表及实际会话验证。
- [ ] 真实云游戏中验证触控、布局、键鼠映射与预设，以及按下、释放、摇杆和失焦复位。
- [ ] 验证原生键鼠、画面与码率、音量、WebRTC 统计、截图，以及手柄和设备震动。
- [ ] 使用支持的游戏验证多手柄本地合作；使用真实主机验证 Remote Play。
- [ ] 在 Windows 开发窗口检查设置、地区选项和预设列表的连续滚轮、回滚、窄屏布局及实际像素绘制；检查 Android 和其他受支持目标的原生输入与画面。

离线夹具使用合成输入和模拟通道，不能证明真实 Xbox 游戏接受了输入。实际像素绘制、登录后流程及实体设备仍未验证；上游说明还提示部分联机游戏可能限制输入映射。

## 主要来源

- [Better xCloud README（固定版本）](https://github.com/redphx/better-xcloud/blob/ea4d19f2800cee9cfa387a0c9c37b3711cf208c7/README.md)
- [脚本来源与 SHA-256](../src/assets/better-xcloud-source.json)、[MIT 许可](../src/assets/better-xcloud-LICENSE.txt)
- [全局功能与设置](https://better-xcloud.github.io/features/)
- [键鼠模拟手柄](https://better-xcloud.github.io/mouse-and-keyboard)
- [游戏内设置](https://better-xcloud.github.io/ingame-features/)
- [WebRTC 串流统计](https://better-xcloud.github.io/stream-stats)
- [游戏画面截图](https://better-xcloud.github.io/screenshot-capture)
- [Remote Play](https://better-xcloud.github.io/remote-play)
- [NSH Android 打包](https://nsh.dev/docs/packaging/)、[Better xCloud Android 仓库](https://github.com/redphx/better-xcloud-android)

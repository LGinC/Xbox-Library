# Xbox Library

同步 Xbox 游戏、成就和游玩时长，查看 Microsoft Store 订单。按 Metacritic 评分和 HowLongToBeat 通关时长挑选下一款游戏，也可以离线整理游戏、评分和笔记。

[下载最新版本](https://github.com/LGinC/Xbox-Library/releases/latest) · [快速上手](#快速上手) · [本地开发](#本地开发)

![Windows 版游戏库，使用示例数据](docs/library.png)

## 快速上手

| 平台 | 安装与启动 |
| --- | --- |
| Windows x64 | 完整解压 ZIP，运行 `Xbox Library.exe` |
| Linux x64 | 完整解压 tar.gz，运行 `XboxLibrary` |
| macOS 14+ | 解压后打开 `Xbox Library.app`。应用未经 Apple 公证，系统可能阻止启动 |
| Android 8+ | 安装 ARM64 APK，标有 `debug` 的版本可能无法覆盖安装 |
| iOS 15+ | 下载的 `.app` 未签名，真机安装前需自行签名 |

如果本机已有有效的 Xbox 授权，应用会在首次启动时自动同步。首次使用可任选一种方式建立游戏库。

- 点击 **连接 Xbox**，在 [microsoft.com/link](https://www.microsoft.com/link) 输入应用显示的代码并登录。请只使用自己发起登录时获得的代码，切勿分享。
- 选择 **手动添加**，每行输入一个游戏名。关闭评分和时长查询即可离线使用。

在游戏库中按 `/` 搜索，按 `R` 随机选游戏，按 `S` 切换统计页，按 `Esc` 关闭弹窗。

在**设置 → 数据管理**中可以查看图片和商店详情的缓存大小。选择**清理缓存**会保留游戏库、登录状态、笔记、标记和设置。下次查看时需要联网重新加载。数据库会复用清理出的空间，文件大小可能不会立即缩小。

图片缓存超过 256 MiB 时会优先删除最久未用的图片，直至降到约 192 MiB。应用启动时会删除超过 30 天未查看的商店详情。详情的 7 天刷新周期独立计算，后台刷新不会延长保留时间。

## 同步与备份

- 仅有游玩记录的游戏也会入库。Game Pass 订阅和试玩不计为已拥有。
- 订单摘要以明文保存在本机，不含订单号、支付工具或账单地址。系统凭据服务保护刷新令牌。备份不含订单摘要或令牌。
- 在设置中可导出 JSON 备份，或将当前筛选结果导出为 CSV。两种文件都是明文，可能包含账户标识和个人笔记，请妥善保管。
- 退出登录会删除本机令牌并保留游戏库。切换账户前，请先备份，再重置本地数据。

## 本地开发

安装 PowerShell 7、[Native Shell 0.10.1](https://nsh.dev/docs/installation)、Rust stable（含 rustfmt 和 Clippy）及 libclang。将 `nsh` 加入 PATH。

Windows 还需 MSVC 和 Windows SDK，macOS 需 Xcode 命令行工具，Linux 需 clang、GTK 4 和 WebKitGTK 6.0 开发包。在仓库根目录按需运行以下命令。

```powershell
./scripts/nsh.ps1 run
./scripts/nsh.ps1 test
./scripts/nsh.ps1 package
```

[构建脚本](scripts/nsh.ps1) 默认打包当前桌面平台，产物位于 `dist/`。移动端使用 `-Target android` 或 `-Target ios`，签名要求见 [NSH 打包文档](https://nsh.dev/docs/packaging)。

## 许可

本项目的原创部分采用 [MIT + NO CLAUDE（MITNC-1.0）](LICENSE)。Xbox、Microsoft、Metacritic 和 HowLongToBeat 的名称及服务归各自所有者所有。
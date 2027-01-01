# Xbox Library

[下载最新版](https://github.com/LGinC/Xbox-Library/releases/latest) · [English](README.md) · [本地开发](#本地开发)

同步 Xbox 游戏库，追踪游玩进度和成就，查看 Microsoft Store 订单与消费。支持 15 种语言，也可离线整理游戏。

![Windows 版游戏库示例](docs/library.png)

## 快速上手

| 平台 | 安装方式 |
| --- | --- |
| Windows x64 | 完整解压 ZIP，运行 `Xbox Library.exe` |
| Linux x64 | 完整解压 `.tar.gz`，运行 `XboxLibrary` |
| macOS 14+ | 打开 DMG，拖入“应用程序”。应用未经 Apple 公证，系统可能阻止启动 |
| Android 8+ | 安装 ARM64 APK。调试版可能无法覆盖安装 |
| iOS 15+ | 解压后自行签名 `.app`，再安装到真机 |

- **连接 Xbox**：在 [microsoft.com/link](https://www.microsoft.com/link) 输入应用显示的代码。只使用自己发起的登录代码，切勿分享。
- **离线使用**：选择“手动添加”，关闭联网查询，每行输入一个游戏名。

## 主要功能

| 入口 | 功能 |
| --- | --- |
| 游戏库 | 标签、筛选、评分和笔记；参考 Metacritic 与 HowLongToBeat 挑选游戏；成就、系列与安装工具 |
| 发现 | 商店搜索、Game Pass 目录与入离库、优惠榜单、愿望单和价格提醒 |
| 统计 | 游玩与收藏分析、月度和年度回顾、消费与 Game Pass 回本分析 |
| 订单 | 搜索交易，查看商品、实付价、折扣与退款 |
| 设置 | 账户、好友、同步、备份、地区与货币、诊断和更新 |

加入游戏库不代表获得游戏授权。

## 数据与更新

数据保存在本机。在设置中可备份 JSON、导出 CSV 或合并跨设备的个人记录。备份和同步文件不含订单或登录凭据；导出可能含账户标识和明文笔记，请妥善保管。重置会删除全部本机账户，请先备份。

在 **设置 → 应用更新** 中检查新版。桌面更新会替换应用目录，请单独存放个人文件。

## 本地开发

安装 PowerShell 7、Node.js LTS、[Native Shell 0.12.0](https://nsh.dev/docs/installation)、Rust stable（含 rustfmt 和 Clippy）及 libclang，并将 `nsh` 加入 PATH。

Windows 还需 MSVC 和 Windows SDK；macOS 需 Xcode 命令行工具；Linux 需 clang、GTK 4 和 WebKitGTK 6.0 开发包。

```powershell
npm ci
./scripts/nsh.ps1 run
./scripts/nsh.ps1 test
./scripts/nsh.ps1 package
```

[构建脚本](scripts/nsh.ps1) 默认输出到 `dist/`。移动端加 `-Target android` 或 `-Target ios`，签名要求见 [NSH 打包文档](https://nsh.dev/docs/packaging)。

新增或修改列表时，须按[滚动渲染检查](docs/scroll-rendering.md)验证连续滚动、分页追加和滚动位置保持。

## 许可

[MIT + NO CLAUDE（MITNC-1.0）](LICENSE) · [第三方许可声明](THIRD_PARTY_NOTICES.txt)

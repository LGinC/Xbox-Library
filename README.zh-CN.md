# Xbox Library

[下载最新版](https://github.com/LGinC/Xbox-Library/releases/latest) · [English](README.md) · [本地开发](#本地开发)

同步 Xbox 游戏库，追踪游玩进度和成就，查看 Microsoft Store 订单与消费。支持 15 种界面语言，也可离线整理游戏。

![Windows 版游戏库示例](docs/library.png)

## 快速上手

| 平台 | 安装方式 |
| --- | --- |
| Windows x64 | 完整解压 ZIP，运行 `Xbox Library.exe` |
| Linux x64 | 完整解压 `.tar.gz`，运行 `XboxLibrary` |
| macOS 14+ | 打开 DMG，将应用拖入“应用程序”。应用未经 Apple 公证，系统可能阻止启动 |
| Android 8+ | 安装 ARM64 APK。调试版可能无法覆盖安装 |
| iOS 15+ | 解压后自行签名 `.app`，再安装到真机 |

- 选择 **连接 Xbox**，在 [microsoft.com/link](https://www.microsoft.com/link) 输入应用显示的代码并登录。只使用自己发起登录时获得的代码，切勿分享。
- 离线使用时，选择 **手动添加**，关闭联网查询，每行输入一个游戏名。

## 功能列表

- 用标签、筛选和智能清单整理游戏，记录评分和笔记。
- 参考 Metacritic 评分和 HowLongToBeat 通关时长挑选游戏，或从“稍后玩”中随机抽选。
- 查看游玩时长、成就进度和 TrueAchievements 攻略，导出月度或年度回顾。
- 在游戏详情查看实付价、折扣和本地货币折算价，按年份和币种分析净消费、平均优惠率和每小时成本。

<details>
<summary>回顾和消费数据如何计算？</summary>

- 回顾按同步日期统计变化。如果当年没有可对比的同步记录，年度回顾会按最后游玩年份筛选游戏，汇总这些游戏的累计成就和玩家分数。导出图片默认隐藏昵称和消费。
- 平均优惠率按商品逐项计算后取平均。原价购买计为 0%，零元兑换、退款和原价不明的商品不计入。
- **设置 → 本地货币** 默认跟随界面语言，也可手动切换。每笔订单只保存当前币种的折算结果。
- 应用仅向 [Frankfurter](https://frankfurter.dev/) 发送日期范围和币种，按下单日（UTC）或此前 14 天内最近的汇率估算。缺少汇率的订单只计入原币合计。

</details>

## 同步与备份

在 **设置** 中备份当前账户（JSON）、导出筛选结果（CSV），或通过 **跨设备同步** 合并个人记录。导出文件可能包含账户标识和明文笔记，请妥善保管。

订单摘要以明文保存在本机。备份和同步文件不含订单或登录凭据。重置所有数据会删除全部本机账户。

## 应用更新

在 **设置 → 应用更新** 中检查新版。桌面更新会替换应用目录，请单独存放个人文件。使用第三方镜像时，代理可见 IP 和公开的更新路径。

## 本地开发

安装 PowerShell 7、Node.js LTS、[Native Shell 0.10.1](https://nsh.dev/docs/installation)、Rust stable（含 rustfmt 和 Clippy）及 libclang。将 `nsh` 加入 PATH。

Windows 还需 MSVC 和 Windows SDK，macOS 需 Xcode 命令行工具，Linux 需 clang、GTK 4 和 WebKitGTK 6.0 开发包。

在仓库根目录安装依赖，按需运行、测试或打包。

```powershell
npm ci
./scripts/nsh.ps1 run
./scripts/nsh.ps1 test
./scripts/nsh.ps1 package
```

[构建脚本](scripts/nsh.ps1) 默认将桌面版打包到 `dist/`。移动端加 `-Target android` 或 `-Target ios`，签名要求见 [NSH 打包文档](https://nsh.dev/docs/packaging)。

推送 `v*` 标签时，CI 使用 `NSH_UPDATE_KEY` 签署更新清单。自行发布的分支需配置自己的更新地址和密钥。

## 许可

[MIT + NO CLAUDE（MITNC-1.0）](LICENSE) · [第三方许可声明](THIRD_PARTY_NOTICES.txt)

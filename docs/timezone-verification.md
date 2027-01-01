# 本地时间转换验证

时间戳显示使用设备本地时区；订单年月筛选、开销统计及年度回顾使用本地日历边界对应的 UTC 毫秒值。每个月单独计算边界，避免固定偏移在夏令时期间出错。CSV 中由时间戳生成的日期也使用本地日期。没有时刻含义的纯日历日期保持原值。

## 受影响列表及覆盖

运行时：NSH 0.12.0，Windows，设备时区 UTC+8。原生自动化通过 `nsh test --target windows --headless` 使用 Windows 开发宿主及原生输入。

| 列表 / 滚动容器 | 数据及场景 | 结果 |
| --- | --- | --- |
| 订单 / `order-list`，手机外层 `orders-horizontal` | 75 条本地年界订单及上一年边界记录；32 条分页；长短标题；1100px/字体 1 和 640px/字体 1.5；筛选、跨页下滚、回滚、排序、搜索 | Windows 原生 2 项通过；首屏、末尾、回滚截图已检查，日期与行身份正常，无空白间隙。手机横向容器的布局回归通过，手机原生绘制待验。 |
| Game Pass 加入日期 / 详情 Sheet 的 Scroll | 3 个订阅日期；640px/字体 1.2；向下滚到日期再回到顶部操作区 | Windows 原生通过；固定短列表，分页及回收不适用。 |
| 系列 / `library-tool-page` | 20 行；首批 12 行，手动追加；本地日期、追加锚点、往返滚轮 | Windows 原生通过；普通行列表，虚拟回收不适用。 |
| 年度开销 / `stats-page` | 1995–2026 共 32 年；本地年界订单；下滚至最早年份再回滚；年份筛选 | Windows 1220px/字体 1 原生通过；Android 360px/字体 1.6 无界面回归通过；分页及回收不适用。 |

订单分页来自本地快照；回调错误传播和分页结束由原生单元测试覆盖。没有新增网络分页的加载、重试行为。统计摘要及年度回顾更改时间分组，未更改其布局。

## 检查命令与结果

在 `docs/scroll-rendering.md` 所述缓存环境下，`$nshCli` 为 NSH 0.12.0 的可执行文件。

```powershell
./scripts/nsh.ps1 check
node tests/calendar.test.mts
& $nshCli test ext/xbox-native --offline --filter 'calendar::tests' --filter 'summary::tests' --filter 'spending::tests' --filter 'orders::tests' --filter 'recap::tests' --filter 'export::tests' --filter 'index::tests' --filter 'browse::tests'
& $nshCli test tests/current-store.test.tsx tests/series.test.tsx --offline
& $nshCli test tests/order-page.test.tsx tests/current-store.test.tsx tests/series.test.tsx tests/spending-analysis.test.ts --offline --filter 'Windows orders keep' --filter 'sheet scrolls' --filter 'series list scrolls' --filter 'yearly spending stays visible while scrolling at 1220px' --target windows --headless
git diff --check
```

- Rust 桥接及 TypeScript 检查通过。
- 上海、纽约、奥克兰 3 个时区通过，包括本地月初、跨年、夏令时及不同语言格式。
- 66 项相关 Rust 单元测试通过。
- 详情和系列两个文件的 16 项无界面测试通过；订单、统计、回顾、导出及其他受影响界面的定向回归通过。
- 上述 5 项 Windows 原生滚动测试已分批运行并通过。订单另外使用 75 条合成记录检查了实际原生截图。
- `git diff --check` 通过。

## 待验范围

Windows Computer Use Sky runtime 不可用，尚未完成由 `scripts/nsh.ps1 run` 启动的开发窗口手动连续鼠标滚轮验收；上述原生测试和截图不能替代这一项。详情、系列及年度开销已通过原生输入和布局断言，但尚未逐一人工检查原生截图。其他平台原生绘制、手机原生横向滚动，以及运行中切换操作系统时区仍待验证，不能据此宣称所有列表和平台完全验证。

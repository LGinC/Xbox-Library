# Game Pass 商品 ID 与接口映射

核实日期：2026-12-29。以下 6 个 ID 同时见于[微软官方开发文档](https://docs.xbox.com/zh-CN/publishing/xstore-commerce/xstore-detecting-game-pass)，并已用美国区 DisplayCatalog 实际查询名称；均返回 `ProductKind: "PASS"`。

## 商品 ID

| Product ID | API 返回的名称 | 说明 |
| --- | --- | --- |
| `CFQ7TTC0KHS0` | Xbox Game Pass Ultimate | Ultimate |
| `CFQ7TTC0KGQ8` | PC Game Pass | PC 订阅 |
| `CFQ7TTC0P85B` | Xbox Game Pass Premium | 当前 Premium 档位 |
| `CFQ7TTC0K5DJ` | Xbox Game Pass Essential | 当前 Essential 档位 |
| `CFQ7TTC10QFD` | Xbox Game Pass (Starter Edition) | 官方文档列出的独立档位，不包含在其他档位中；元数据存在不代表所有地区都可购买 |
| `CFQ7TTC0K6L8` | Xbox Game Pass for Console | 官方文档标为已停用；历史目录仍可能出现，不能当作 Premium 的另一个 ID |

[Xbox 官方改名说明](https://www.linkedin.com/posts/xbox_xbox-game-pass-is-getting-an-upgrade-heres-activity-7379162426757480448-pVaZ)中的名称关系是 Core → Essential、Standard → Premium。名称变更与商品 ID 是两个维度，处理旧资料时以实际 Product ID 为准。

应用的名称映射在 [products.ts](../src/services/products.ts) 中，用于按订阅展示入库日期。未知 ID 暂不标注档位；先查官方文档和商品名称，再补映射。

## 可匿名查询的商品信息

### Emerald：沿用现有请求

订阅本身也是商品，因此同一个接口可以查游戏，也可以查订阅名称。本次已成功查询 Ultimate、PC、Premium、Console 四个订阅商品。

```http
POST https://emerald.xboxservices.com/xboxcomfd/products?locale=en-US
MS-CV: XboxLibrary.1.0
MsApiVersion: 1.0
Accept: application/json
Content-Type: application/json

{"productIds":["CFQ7TTC0KHS0","CFQ7TTC0KGQ8","CFQ7TTC0P85B","CFQ7TTC0K6L8"]}
```

读取 `productSummaries[].productId`、`title`、`productKind`。例如 Ultimate 返回 `title: "Xbox Game Pass Ultimate"` 和 `productKind: "PASS"`。应用继续复用 `loadProducts`，不为每次游戏详情额外请求订阅名称。

### DisplayCatalog：核对全部 6 个 ID

```http
GET https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=CFQ7TTC0KHS0,CFQ7TTC0KGQ8,CFQ7TTC0P85B,CFQ7TTC0K5DJ,CFQ7TTC0K6L8,CFQ7TTC10QFD&market=US&languages=en-us,neutral
Accept: application/json
```

读取 `Products[].ProductId`、`ProductKind` 和 `LocalizedProperties[].ProductTitle`。上表名称来自本次实际响应。这是商品元数据，不需要用户登录，也不包含用户实际订阅状态。

## 游戏返回字段怎样关联档位

| 字段 | 应用方式与边界 |
| --- | --- |
| `includedWithPassesProductIds` | 响应中的订阅商品 ID 列表，可以查表获得名称；不单独用它推导全部继承权益、最低可玩档位或用户会员 |
| `passMetadataByPassProductId` | 键是订阅 Product ID；值包含 `entryDateUTC` / `exitDateUTC`。每档日期分别显示，存在历史档位记录也不代表当前仍可加入该订阅 |
| `optimalSatisfyingPassId` | 单个订阅商品 ID；未找到这个字段的公开契约，不据此推导用户持有的档位 |
| `skuSummaries[].recurrencePolicySummary` | 订阅 SKU 的周期信息，例如按月或试用周期；SKU 不是上述档位 Product ID |
| `xCloudPropertiesV2.programs` | 云游戏内部项目代码；不把 `CALLISTO`、`DIA` 等未经证实的代码映射成订阅档位 |

实测 `House Flipper`（`9NBFGKQLMV33`）的 `includedWithPassesProductIds` 包含 Console、PC、Premium，而 `passMetadataByPassProductId` 另外还有 Ultimate。因此不能要求这两个字段相同，也不能因为前者没有 Ultimate 就判定 Ultimate 不可玩。

`catalog.gamepass.com/sigls/v3` 是目录查询。实测不传参数时返回 400，要求 `id`、`platformContext`、`subscriptionContext`；这里的订阅上下文是查询输入，并非返回用户档位的枚举接口。

## 查询用户实际订阅的关联 API

官方文档给出的服务端接口是：

```http
POST https://collections.mp.microsoft.com/v9.0/collections/publisherQuery
```

它要求发行商获得对应 Game Pass 档位的查询授权，并使用用户的服务端身份信息。普通匿名商品查询不能替代它，本应用目前没有接入此接口。

根据官方文档：

- 查询已授权的订阅 Product ID，可得到用户活跃的订阅权益。
- 更高档可能同时满足已授权的低档查询。例如只获 Essential 查询授权时，Ultimate 用户也可能只返回 Essential；不能据此认定其最高档位。
- Premium 和 Ultimate 包含 Essential；Starter Edition 是独立档位，不参与这种继承。文档没有给出可供本应用使用的完整档位排序表。
- `acquisitionType: "Recurring"` 与 `satisfiedByProductIds` 可用于已授权发行商识别游戏的订阅权益。没有授权时响应行为不同，不能按普通购买处理来推断真实订阅状态。

## 商店评分

详情页使用同一份 Emerald 响应中的 `averageRating` 和 `ratingCount`，标明微软商店来源，平均分按 5 分制展示。`ratingCount` 显示为“评分数”，不当作文字评论条数。

计数须为非负安全整数；零评分只显示数量，不显示 `0 / 5`。平均分仅在计数大于零且分数有效时展示。

本次同一游戏在 Emerald 与 DisplayCatalog 的评分聚合值并不相同，因此不混用两个来源的平均分和数量。当前界面仍固定使用 `en-US` 商品响应，不能视为全球统一统计。

## 即将入库列表

发现页和统计页通过 `Coming to Game Pass` 目录获取完整预告列表，再以商品 ID 批量查询 Emerald；不限制为用户游戏库内的游戏。

```http
GET https://catalog.gamepass.com/sigls/v3?language=en-us&market=US&id=095bda36-f5cd-43f2-9ee1-0a72f371fb96&platformContext=ConsoleGen8%3BConsoleGen9&subscriptionContext=cfq7ttc0khs0
```

PC 请求使用同一目录 ID，将 `platformContext` 改为 `pc`、`subscriptionContext` 改为 `cfq7ttc0kgq8`。两份目录合并后读取 `productSummaries`：

| 展示字段 | 来源及规则 |
| --- | --- |
| 名称 | `title`，点击打开精简游戏详情，详情内保留微软商店链接 |
| 入库时间 | 各订阅的 `entryDateUTC`，显示用户当地日期和时间；不以发售日期替代 |
| 距离入库天数 | 从准确入库时刻向上取整，按分钟更新；到点自动刷新并移除已生效的入库项 |
| 平台 | `availableOn` 中的 Xbox One、Xbox Series X\|S、PC、XCloud；Handheld 不另算订阅平台 |
| 最低订阅档位 | 只比较该次入库时已公布生效的 Essential、Premium、Ultimate；PC Game Pass 和 Starter 保留独立方案。退休 Console 不算当前最低档位 |

不同平台、不同最低档位的入库时间分行展示。PC 有专属入库元数据时，使用 PC 日期，不把可能属于主机的 Ultimate 日期提前套到 PC。`availableOn` 没有 PC 时也不会仅凭 PC 订阅元数据添加 PC 平台。未来日期、档位都可能调整，最终以地区商店为准。

9998/9999 年占位或未提供的日期显示“待定”；无法确定档位时显示“未确认”。部分目录或商品请求失败会提示结果不完整，全部失败可刷新重试。离线设置禁止这些新查询。

即将入库列表不展示或查询 MC 评分。

点击即将入库游戏后，使用其 Product ID 加载本地化商店详情，复用简介、截图、预告片、功能及年龄分级组件，并展示平台和有效的发售日期。精简详情不显示游戏时长、评分、购买记录或个人游玩操作，也不会将预告游戏加入用户游戏库。

离库列表也显示各平台最低订阅和 MC。最低档位复用同一套规则，但只取当前生效的入库记录或 `includedWithPassesProductIds`，排除明确未来入库、已经退出和退休 Console 档位；不因条目在 Ultimate 查询目录中就推断它最低需要 Ultimate。MC 复用游戏库已匹配的媒体评分，暂无数据时显示 `—`。

入库和离库列表按市场 `US` 与语言 `en-US` 分键持久缓存，通常在 5 天内有效；手动刷新绕过缓存。如果入库时间、公告离库日的当地日末或原始 API 退出时间中存在早于五天期限的未来时间，缓存会在最早的时间提前过期。页面停留期间及应用唤醒时自动检查缓存；只有完整成功的结果会写入，部分失败不会覆盖之前的成功缓存。显示的更新时间保留实际请求时间。设置中的清理缓存功能也会清除这些列表缓存。

关闭联网后只读取本地缓存，不发起目录或商品请求。过期缓存可作为参考查看，并显示过期提示，不再展示当前入离库倒计时。在线刷新部分失败时，保留已有完整结果并提示不完整，不因旧结果已过期而连续自动重试。

发现 → Game Pass 将目录、即将入库和即将离库放在同一入口，平台筛选在三个子栏目间共用；统计页保持独立筛选。离库可只看与游戏库有关的条目，在库不等同永久拥有。

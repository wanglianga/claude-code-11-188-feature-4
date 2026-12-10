# R1 旧版更正 · 柜台重新领用清单（工单 R1-CORR-2026-1210-01）

更正：青石桥维修网点（qingshi）`stores.qingshi.weekday`：周一至周五 09:00–16:30 → 周一至周五 09:00–17:00。

柜台（只领走 R1 单版维护资料、无法连总部）收到本增量后：
1. 将 `delta/maps/` 中的新 `.map` 复制到本地 `repair-maintenance-R1/maps/`（**保留旧哈希 map**，旧二维码原工单仍按旧 chunk 定位）；
2. 用 `delta/data/generated/edition-hours-r1.json` 替换包内同名营业表数据；
3. 按 `delta/pack-manifest.update.json` 更新清单并重算 `SHA256SUMS`；
4. 须重新领用内容共 4 个文件 / 930302 字节：

| 文件 | 字节 | 原因 |
| --- | ---: | --- |
| `repair-maintenance-R1/maps/hours-C70UbCM7.js.map` | 1769 | R1 营业表数据更正后，专属营业表 chunk 哈希与 sourcemap 重新生成（含更正后的 sourcesContent） |
| `repair-maintenance-R1/maps/index-Dcgr6s68.js.map` | 927603 | R1 入口 chunk 因引用新营业表 chunk 哈希而更名，其 sourcemap 须以新文件名提供，供新报错堆栈映射 App 帧 |
| `repair-maintenance-R1/data/generated/edition-hours-r1.json` | 671 | 更正后的 R1 专属营业表数据（青石桥网点工作日时间） |
| `repair-maintenance-R1/pack-manifest.update.json` | 259 | 版次清单更新说明（新映射与旧映射并存的索引方式） |

R2 版维护资料不在本次更正范围内，其原工单仍可离线定位（见 reports/shift-drill.json 与本脚本 r2Unaffected 结果）。

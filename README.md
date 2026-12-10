# 维修网点目录 · 双版静态发布 + 安全故障回执 + 断网授权查错（React + TypeScript + Vite）

居民扫描柜台二维码查询维修网点的接单（营业）时间；当营业表或柜台打印打不开时，居民可在页面**预览并复制一条公开故障回执**交柜台或转发社区群。本工程交付：

- **维修网点目录**：React 19 + TypeScript + Vite，4 个网点的地址、电话、营业表、柜台打印与二维码；两个在用发行版 `R1`（旧二维码印出版，时间冻结）与 `R2`（当前版，松桥网点已改新时间）可独立重建。
- **安全的公开故障回执（v2）**：每条 ≤512 字节、只有 9 个可对外字段，**不含门牌号、完整查询地址、堆栈/源码等内部信息，公开私有字段数为 0**；连续独立故障逐条生成、绝不合并。
- **维护员私有回查**：完整堆栈、入口路径、复现开关只保存在浏览器内存与维护侧私有工单登记中，凭回执上的工单号回查原始位置。
- **按“版次×区域×入口”授权的离线柜台包**：授权清单是唯一闸门，支持授权与撤权；断网后对每条回执给出 **可定位 / 缺资料 / 未授权** 三态结论，两台电脑结论确定一致。
- **两班两机交接演练、旧版更正补领、资料量计量、一键 Docker** 等完整产物。

题目附件 `fixture.zip` 仅作事故复现与口径参考，本工程不依赖附件，全部源码与产物在仓库内重建。

---

## 1. 场景与版次规则

| 入口 | URL（本机） | 服务版次 | 说明 |
| --- | --- | --- | --- |
| 根路径 | http://127.0.0.1:8080/ | **R2 当前版** | 新静态托管平台首页 |
| 目录前缀 | http://127.0.0.1:8080/directory/ | **R2 当前版** | 带 `/directory/` 前缀的迁移入口（自包含副本） |
| 旧二维码 | http://127.0.0.1:8080/R1/ | **R1 旧印出版** | 旧二维码 `…/R1/#/store/<网点>`，按印出时版次服务 |
| 当前版次入口 | http://127.0.0.1:8080/R2/ | **R2 当前版** | 当前打印发行包二维码入口 |

- 深链用哈希路由（`#/store/<id>`），任意静态托管平台无需 SPA 回退。
- 松桥网点 R1 为 `周一至周五 09:00–17:00`（旧二维码永远看到它），R2 为 `周一至周五 10:00–18:00`；两版其余网点时间一致。
- 网点页附加 `?hoursError=1`（营业表文件加载失败）或 `?printError=1`（柜台打印文件加载失败）可复现样本故障。

## 2. 公开故障回执（居民可转发的唯一内容）

真实浏览器捕获的一条回执（246 字节，UTF-8）：

```json
{"v":2,"rel":"R1","ent":"R1","area":"hours","outlet":"songqiao","ticket":"T-4bf62f5ec076120c","n":1,"at":"2026-12-10T21:56:06.823Z","msg":"资料暂时无法打开，请把本回执交柜台或转发社区群，工作人员可凭回执核对。"}
```

| 字段 | 含义 | 隐私口径 |
| --- | --- | --- |
| `v` | 回执格式版本（固定 2） | 公开 |
| `rel` | 版次 R1/R2 | 公开，区分版次 |
| `ent` | 受影响入口种类（root/directory/R1/R2），**不是实际 URL** | 公开，区分入口 |
| `area` | 故障区域 hours 营业表 / print 柜台打印 | 公开 |
| `outlet` | 网点 id（公开目录内标识，非门牌号） | 公开 |
| `ticket` | 工单号（随机十六进制，不含居民信息） | 公开，维护员凭它私有回查 |
| `n` | 同会话独立故障序号（从 1 递增） | 公开 |
| `at` | 发生时间（ISO） | 公开 |
| `msg` | 两版统一的公共故障提示 | 公开 |

强制口径（由 `src/shared/receipt-core.mjs` 与验收脚本双重保证）：

- **硬上限 512 字节**，构造时超限直接抛错；本批次实测 246–250 字节。
- 构造函数不接收门牌号、URL、堆栈，类型层面杜绝混入；`auditFaultReceipt()` 断言**公开私有字段数为 0**、无 `http(s)://`、无 `.js:`/`.ts:`/堆栈帧/`sourcemap` 字样。
- 居民输入的门牌号只留在页面输入框本地状态，**不进入回执、不进入剪贴板、不进入私有登记**（验收用 9 个独特门牌密语全局扫描，零泄露）。
- **连续独立故障不合并**：每次故障生成独立 `ticket` 与递增 `n`，页面分列展示、逐条复制。同版同入口两处报错显示**同一句** `msg`，但工单号不同，柜台仍能分别定位。
- 每次报错后面板提供「返回营业列表」与「重开原网点」两个出口（均有真实浏览器断言）。

## 3. 维护员私有回查（不对外）

- 故障发生时，完整堆栈、入口路径、复现开关写入浏览器内存 `window.__REPAIR_PRIVATE_FAULTS__`，维护员采集后按工单号登记到维护侧 `maintenance/<版>/tickets/<工单号>.json`（含 `stack`、`entryPath`、`reproFlag`、`reproUrl`），**不含门牌号**。
- 维护员用工单号取出私有堆栈，再用同版隐藏 sourcemap 定位到 `src/releases/r1/hours.ts:16`、`src/releases/r2/hours.ts:15`、`src/print/hours.ts:8` 等源码模块:行。
- 公开站点 `site/` 零 `.map`、零 `.ts/.tsx`、零 `sourceMappingURL`（构建 `sourcemap:'hidden'`）；`/maintenance/`、`/packs/` 匿名访问返回 401。

## 4. 授权模型与两班两机断网交接

授权粒度 = **版次 × 区域（营业表/打印）× 入口**，清单文件 `authorization/current.json` 是本机唯一权限闸门；留档的历史班次清单只供对账，不授予权限。

| 班次 | 授权（grants） | 撤权（revoked） |
| --- | --- | --- |
| 首班 `shift-1` | R1 营业表（入口 R1）；R2 柜台打印（root/directory/R2） | — |
| 次班 `shift-2` | R2 营业表（root/directory/R2）；R2 柜台打印（同首班） | R1 营业表（入口 R1） |

三个离线授权包（内置值班台，浏览器本地评估、不发外部请求）：

| 包 | 电脑 | 内容要点 |
| --- | --- | --- |
| `packs/counter-A-shift1` | 电脑 A 首班 | R1+R2 资料，首班授权 |
| `packs/counter-A-shift2` | 同一台电脑 A 次班 | **刻意保留首班 R1 的 map 与工单遗留**，但 current.json 已收回 R1 营业表权限 |
| `packs/counter-B-shift2` | 一台空电脑 B | 同一份次班授权（两机 current.json 的 SHA-256 完全相同），无任何首班遗留 |

三态判定（`src/shared/lookup-core.mjs` 纯函数，确定性）：

- **可定位 locatable**：授权覆盖该（版次×区域×入口），且本机工单登记与 sourcemap 齐全并完成定位；
- **缺资料 missing-materials**：已授权，但本机缺该工单登记或对应 map；**补齐资料后同一条已发出回执直接沿用，无需居民重新复制**；
- **未授权 unauthorized**：授权清单不覆盖——**即使本机仍留着旧 map/旧工单也一律拒绝**（撤权即失效，旧资料不能让本次未授权工单可查）。

对同一批 7 条回执，次班电脑 A 与空电脑 B 的逐条结论完全一致：`未授权,可定位,未授权,可定位,可定位,可定位,缺资料`，三类工单均可区分。

## 5. 目录结构

```
.
├── src/
│   ├── catalog/query.ts          # 版次/入口识别、哈希路由、QR、回执类型化再导出
│   ├── shared/receipt-core.mjs   # 公开回执纯逻辑（构造/序列化/512B 审计，浏览器+Node 共用）
│   ├── shared/lookup-core.mjs    # 授权清单/三态评估/sourcemap 解析纯逻辑
│   ├── releases/r1|r2/hours.ts   # 各版专属营业表（诊断 throw 行 16 / 15）
│   ├── print/hours.ts            # 两版共有柜台打印模块（throw 行 8）
│   ├── App.tsx                   # 居民目录：多故障列表面板、预览/复制、两个返回出口
│   └── duty/                     # 值班台（三态评估、授权与资料量、验收记录）
├── data/
│   ├── outlets.json / edition-hours.json
│   └── authorization/shift-1.json、shift-2.json   # 两班授权清单源
├── scripts/
│   ├── qr.mjs / gen-edition-data.mjs / build-releases.mjs / deploy-site.mjs
│   ├── build-packs.mjs           # maintenance/<版> 母版 + 分版全量母包
│   ├── issue-shift-packs.mjs     # 两班两机柜台授权包发行（撤权遗留/空电脑同授权）
│   ├── acceptance.mjs            # 真实浏览器：交错入口、7 故障、真实剪贴板、私有回查、泄露探测
│   ├── shift-drill.mjs           # 两机断网三态演练 + 补领沿用
│   ├── correct-r1.mjs            # 旧版单网点更正与补领清单
│   ├── measure.mjs / finalize-packs.mjs / check-duty-materials.mjs
│   ├── lookup.mjs                # CLI 三态评估 / 私有堆栈回查
│   ├── pack-io.mjs / serve-pack.mjs / server.mjs / browser.mjs / verify-all.mjs
├── site/                         # 公开静态发布（零 map/零源码）
├── duty-dist/                    # 值班台构建（总部 /duty/ 与每个离线包共用）
├── maintenance/R1|R2/            # 总部两版维护母版（maps、tickets、authorization、src/data 快照）
├── packs/
│   ├── repair-maintenance-R1|R2/（+ .tar.gz）       # 分版全量母包
│   ├── counter-A-shift1/、counter-A-shift2/、counter-B-shift2/（+ .tar.gz）  # 柜台授权包
├── reports/                      # 验收、计量、演练、对账记录与公开回执/私有工单索引
├── corrections/R1-qingshi/       # 旧版更正增量与补领清单
├── Dockerfile / docker-compose.yml / package.json
```

## 6. 本地启动（开发/演示）

环境：Node.js 22（固定入口 `/opt/node-22/bin/node`、npm 10.9）；浏览器自动化用 Playwright + 容器内已缓存的 Chromium。

```sh
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install   # 已配置 npmmirror
npm run build:all                                # 二维码→两版构建→site→值班台→维护母包
npm start                                        # 默认 127.0.0.1:8080，可用 PORT/HOST 覆盖
```

打开：

- 居民目录：<http://127.0.0.1:8080/>、`/directory/`、`/R1/`、`/R2/`（无需登录）
- 值班台：<http://127.0.0.1:8080/duty/>

**测试账号（值班员）**：用户名 `duty`，密码 `duty123`（可用 `DUTY_USER`/`DUTY_PASS` 覆盖）。

开发模式：`npm run dev`（目录）、`npm run dev:duty`（值班台）；类型检查 `npm run typecheck`。

### 柜台离线授权包（断网即用）

```sh
# 发行（在验收捕获工单之后；verify 流水线已自动按序执行）
npm run issue-packs

# 柜台拿到任一授权包后，无需总部、无需 npm install
cd packs/counter-A-shift2
node serve-pack.mjs . 8811        # 无 Node 时也可 python3 -m http.server 8811
# 浏览器打开 http://127.0.0.1:8811/ → 离线查错 → “填充本批次公开回执（7 条）” → 逐条评估
```

命令行等价：

```sh
# 公开回执三态评估
node scripts/lookup.mjs --pack packs/counter-A-shift2 --receipts reports/errors/public-receipts.json
# 维护员私有堆栈回查
node scripts/lookup.mjs --pack maintenance/R1 --error reports/errors/R1-error.json
node scripts/lookup.mjs --hq --error reports/errors/R2-error.json
```

## 7. 验证方式与实际结果（本环境均已实际执行）

一键全量（重新构建 + 起服务 + 全部检查，约 3–5 分钟）：

```sh
npm run verify
```

在本任务容器（Node v22.14.0、Playwright Chromium、Linux）实际运行 **8 个阶段全部 PASS、退出码 0**：

| 阶段 | 结果 |
| --- | --- |
| 构建两版发布 + 值班台 + 维护母包 | PASS |
| 发布验收（20 个 QR/入口真实浏览器流程 + 7 条故障 + 65 项断言 + 实际剪贴板 + 泄露探测 + 值班 UI） | PASS `ACCEPTANCE_PASS` |
| 两班两机授权包发行（撤权遗留 + 空电脑同授权，两机 current.json SHA-256 相同） | PASS |
| 两机断网三态演练（撤权/缺资料/补领沿用/两机结论一致） | PASS |
| 旧版 R1 单网点更正演练（隔离补丁 + 补领清单 + R2 指纹不变） | PASS |
| 资料量计量 | PASS |
| 收尾打包（报告入包 + SHA256SUMS + tar.gz） | PASS |
| 值班台授权与资料页 + 柜台 A 次班包浏览器三态断言 | PASS（可定位 4 / 缺资料 1 / 未授权 2） |

关键实测证据：

- **真实剪贴板**：授权剪贴板权限后点击复制，再 `navigator.clipboard.readText()` 回读，与页面回执逐字节一致；降级路径用临时 textarea + `execCommand` 兜底。
- **独立浏览器交错**：R1 旧入口、R2 根/目录前缀/版次入口在各自独立的浏览器上下文交错打开；同页连续两次故障（打印→营业表）生成两条独立回执、序号递增。
- **回执安全**：7 条回执 246–250 B，全部 `withinLimit / 私有字段 0 / 无 URL / 无源码`；9 个门牌密语在 reports、packs、maintenance、site 中零存储。
- **私有回查**：R1 营业表→`r1/hours.ts:16`、R2 营业表→`r2/hours.ts:15`、打印→`print/hours.ts:8`，全部 PASS；跨版误用明确版次拦截，不映射到无关文件。
- **撤权闸门**：电脑 A 次班包内 R1 的 map 与工单文件仍在磁盘，但 R1 营业表工单一律判“未授权”。
- **补领沿用**：把缺料工单登记补进副本后，原 7 条回执文本一字未改，缺料项转为“可定位”，R1 仍保持“未授权”。

证据文件：`reports/acceptance-report.json`、`reports/验收记录.md`、`reports/errors/public-receipts.json`（公开）、`reports/errors/ticket-index.json`（私有索引）、`reports/shift-drill.json`、`reports/shift-pack-accounting.json`、`reports/material-accounting.md`。

## 8. 资料量与授权包对账（实测字节）

口径：`finalize-packs` 后的交付目录含随包验收/演练报告（柜台包 +3 个报告文件）；纯资料口径（不含随包报告）见 `reports/material-bytes.json`。

| 项目 | 实测值 |
| --- | ---: |
| 总部 `maintenance/` 两版总量 | **2,306,121 B**（R1 1,139,101 + R2 1,167,020） |
| 分版母包 R1 / R2（纯资料，39 文件） | 1,391,350 B / 1,417,658 B |
| 分版母包交付目录（47 / 45 文件，含随包报告）/ tar.gz | 1,452,248 B（351,494 B）/ 1,475,822 B（354,071 B） |
| 柜台 A 首班 / 次班（纯资料，23 文件） | 2,149,983 B / 2,150,634 B（各含 4 条工单，次班另含 1 条待发） |
| 柜台 A 首班 / 次班交付目录（26 文件）/ tar.gz | 2,190,030 B（521,134 B）/ 2,190,681 B（521,254 B） |
| 空电脑 B 次班（纯资料 20 文件 → 交付 23 文件）/ tar.gz | 1,217,850 B / 1,257,897 B（306,705 B），仅 3 个 R2 map |
| 旧版 R1 更正一个网点的补领量 | **4 文件 / 930,302 B** |

每台电脑每个班次“领用/重领了什么、回收后实际还可查哪些工单”的逐条核对见 `reports/handover-accounting.md` 与 `reports/shift-pack-accounting.json`。

## 9. 安全边界

- 公开交付 `site/` 与访客可取得内容中，内部源码与调试映射字节为 0；历史事故路径（`/R1/archive/*.js.json`、`/R2/community-notes.txt`）与 `*.map` 匿名探测全部 404。
- sourcemap 以 `hidden` 生成，仅进入 `maintenance/` 与授权包；公开 JS 无 `sourceMappingURL`。
- `/maintenance/`、`/packs/` 与查错/验收 API 启用 HttpOnly 会话 Cookie 登录门禁（默认 `duty/duty123`，仅隔离演示，生产请用强口令并置于 HTTPS 后）。
- 柜台授权包经物理/受控分发获得，纯本地解析，包内不含总部地址或凭据；撤权以清单为准，不依赖删除旧文件。

## 10. Docker 一键启动

```sh
docker compose up --build            # http://localhost:8080
```

- 居民入口 `/`、`/directory/`、`/R1/`、`/R2/`；值班台 `/duty/`，账号 `duty / duty123`。
- 容器内验收：`docker compose --profile acceptance run --rm acceptance`
- 容器内完整流水线：`docker compose --profile verify run --rm verify`

> 本任务容器内无 Docker CLI/守护进程，未实际构建镜像；Dockerfile 基于 `node:22-bookworm-slim`，使用 npmmirror 并安装 Playwright Chromium，其构建内执行的 `npm run build:all` 与本机已实测通过的命令完全相同。

## 11. 常用命令速查

```sh
npm run typecheck       # tsc --noEmit（已通过）
npm run build:all       # 全量构建交付物
npm start               # 总部服务器 :8080
npm run accept          # 浏览器发布验收
npm run issue-packs     # 两班两机柜台授权包
npm run verify          # 一键全量验证（8 阶段）
node scripts/lookup.mjs --pack packs/counter-B-shift2 --receipts reports/errors/public-receipts.json
node scripts/serve-pack.mjs packs/counter-A-shift2 8811
```

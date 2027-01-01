# Morrow · 向野

**本地优先、事实诚实、隐私可证的短途旅行规划 Agent —— 改行程，但不弄丢已经订好的安排。**
A local-first itinerary planning agent for Chinese short trips: adapt plans around fixed bookings without losing them or inventing facts.

[架构文档 `ARCHITECTURE.md`](ARCHITECTURE.md) · [零密钥本地体验](#快速体验) · [核心场景导览](#核心场景导览) · [中英双语速览](#速览--at-a-glance) · [免密钥演示与录像](docs/alpha/walkthrough.md) · [自托管与 BYOK](docs/alpha/self-host.md) · [English](#english)

## 速览 · At a Glance

**给旅行者：**
- **一句话改行程，锁定项不动**：把已订车票、酒店、必去景点交给向野，临时下雨、走累了或想临时加一站都能先预览改前改后，确认后才写入，支持一键撤销。
- **旅行当天打开「随行视图」**：按真实时间定位当前/下一站与进站余量倒计时，接高德导航与一键打卡；非行程日可用预览时钟模拟。
- **装进口袋、离线可用、分享不漏隐私**：支持 PWA 安装与离线查看/编辑；可导出标准 `.ics` 日历与 2x 高清票根/浮岛分享长图，私人笔记与预订备注绝不外泄。

**For developers & reviewers:**
- **Clean monorepo layering**: unidirectional workspace DAG (`domain`/`protocol` → `web-core` → `amap`/`web-store` → `planner-engine` → Fastify gateway & React app). Both self-hosted and browser-direct (BYOK) modes share `@morrow/planner-engine`.
- **Local-first + CAS sync**: browser IndexedDB (`@morrow/web-store`) is the primary store with `opId` idempotency and `expectedRevision` compare-and-swap; `node:sqlite` sync rejects stale writes (`409`) and resolves conflicts explicitly per member.
- **Hard fact-honesty & privacy rules**: model-supplied opening hours or indoor walking meters are never accepted as verified facts (`UNKNOWN`/`DRAFT`/「待核」, never fake `FEASIBLE`/`已核`); `plannerProjection`, `publicTripDocument` and per-actor sync projections strip private notes and booking details by boundary.
- **Six-city WebGL islands, offline-first PWA**: ~18.71 MB `.glb` models lazy-load one city at a time with FPS quality degradation; a zero-dependency Service Worker precaches a ~1.08 MB light shell (works on both `/` and `/morrow-web/`) and caches city models on demand.

深入模块边界、隐私投影与缓存设计，请阅读 **[ARCHITECTURE.md](ARCHITECTURE.md)**；30 秒看一个真实改程闭环，可打开 [免密钥演示与录像](docs/alpha/walkthrough.md) 或 [六道可复现的冲突与决策案例](docs/alpha/cases.md)。

**可以先试这样一个问题：** 下午想换展馆，16:30 的车已经订好。若 15:50 离馆、路上 30 分钟、进站 20 分钟，最早 16:40 就绪。打开「回放一次冲突修正」（或顶栏「我的行程 → 试试雨天改程示例」），看首案为何被拒、换成近馆后几点到站，再看四项已确认安排是否保住。离线演示使用合成数据。

## 快速体验

运行环境：**Node.js 24** 与 **pnpm 11.25.0**（如本机未装 pnpm，可先执行 `corepack enable`）。以下命令均在项目根目录运行。

### 方式一：零密钥纯静态 Demo（无需任何模型或地图 Key）

最快体验全部离线工作台、浮岛、随行与导出能力，数据只保存在当前浏览器 IndexedDB：

```sh
pnpm install --frozen-lockfile
pnpm web:build:demo
pnpm web:demo
```

浏览器打开 [本机免密钥演示](http://127.0.0.1:4189/morrow-web/)（默认端口 `4189`，根路径会自动跳转到 `/morrow-web/`）。这个构建就是 GitHub Pages 部署的同一形态，支持 PWA 安装与断网刷新恢复本地行程；体验完成后可导出 `.ics`、分享 PNG 或 JSON 备份，导入备份会创建独立副本。第一次安装需要下载开源依赖。

如果希望同时试用带同源 Fastify 网关的生产构建（同样零密钥可跑，方便后续在「连接设置」里一键切换网关）：

```sh
pnpm install --frozen-lockfile
pnpm web:build
pnpm web:start
```

打开 [本机自托管工作台](http://127.0.0.1:4174/)（默认端口 `4174`）。

### 方式二：Docker / Docker Compose 自托管

仓库自带 [Dockerfile](Dockerfile) 与 [compose.yaml](compose.yaml)，一条命令构建并运行：

```sh
docker compose up --build
```

不使用 Compose 时等价命令：

```sh
docker build -t morrow-web .
docker run --rm -p 127.0.0.1:4174:4174 -e ALLOW_LAN=false -e TRUST_CONTAINER_PROXY=true morrow-web
```

打开 [http://127.0.0.1:4174/](http://127.0.0.1:4174/)。镜像内已执行 `pnpm web:build`，包含生产前端、PWA Manifest/Service Worker 与 Fastify 网关；默认不配置外部模型或高德 Key 也能离线使用完整工作台与合成示例。

`compose.yaml` 默认只向宿主机回环发布 `127.0.0.1:4174:4174`，固定 `ALLOW_LAN: 'false'` 并设置 `TRUST_CONTAINER_PROXY: 'true'`（使来自 Docker 网桥网关、同时携带回环 Host 的请求被识别为本机访问），并将命名卷 `morrow-data` 挂载到 `/app/.data`，重建容器后仍保留 `.data/morrow.sqlite` 的服务端数据。需要改环境变量时，可复制 [.env.example](.env.example) 为 `.env` 再启动 Compose。公网或局域网多设备部署的安全要求见 [自托管与 HTTPS 指南](docs/alpha/self-host.md)。

### 方式三：BYOK（接入自己的模型与高德）

支持**浏览器直连**与**本机/自托管网关**两条通道，共用同一套规划引擎与高德适配器（`@morrow/planner-engine`、`@morrow/amap`）：

- **浏览器直连（最快试用真实模型/地图）**：打开工作台右上角「连接设置」，填入 OpenAI 兼容服务与高德 Web 服务凭据：
  - 模型服务需支持流式输出与工具调用的 Chat Completions 接口；Base URL 填接口根路径（如 `https://api.example.com/v1`），仅本机回环地址允许 HTTP。界面提供常见服务商预设按钮（只填 Base URL 与模型占位，不填 Key、不发请求）。
  - 高德 Web 服务 Key 用于地点搜索与公共交通查询。保存不会发起请求；「手动测试连接」和实际使用才会向你配置的服务商发送凭据与请求（可能产生费用）。自检只发送固定测试内容、不发送行程；CORS 失败时可能补发一次不带密钥的 HEAD 请求辅助区分网络与跨域拦截。
- **本机/自托管网关（推荐多人/服务器部署）**：复制 [.env.example](.env.example) 为 `.env`（不入库），配置：
  - `MORROW_MODEL_BASE_URL`、`MORROW_MODEL_ID`、`MORROW_MODEL_API_KEY`：OpenAI 兼容端点、模型 ID 与密钥（端点与密钥必须同组配套，不会跨服务商混用）；
  - `AMAP_WEB_KEY`：服务端地点与路线检索凭据；
  - `LIVE_ENABLED=true` 与 `EXISTING_QUOTA_CONFIRMED=true`：确认自有服务额度后两者同时设为 `true` 才启用网关在线调用（默认均为 `false`）。
  保存后在根目录运行 `pnpm web:build && pnpm web:start` 并打开 `http://127.0.0.1:4174/`。在「连接设置 → 本机网关状态」可直接看到 `/api/health` 返回的未就绪原因及中文 `.env` 指引。完整的 DeepSeek、通义千问、OpenAI、Ollama、Gemini 配置示例表见 [self-host.md](docs/alpha/self-host.md)。

**连接与隐私注意事项：**
- 连接配置默认以明文存于当前来源 `localStorage`；勾选「仅本次会话保存」并保存后移入当前标签页的 `sessionStorage`（同标签页刷新有效），点「清空本地密钥」可同时清除本标签页会话配置与长期配置。导出的备份 JSON 不含连接配置。
- 浏览器直连的模型请求会包含对话与规划白名单投影（不含 `booking` 明细、`privateNotes`、`actorPreferences`、`privateChecklistItems`），高德只收到地点与路线查询。**请勿在对话或行程要求中粘贴密钥或私人票据**。浏览器直连受 CORS 限制时，可在连接设置中明确切换到本机网关。
- 「已订？填回信息」把每人费用、确认时间、车次或备注和保护状态一次写入，确认时间作为预订记录保存，活动起止时段保持原值。编辑窗口提供携程等外部查询链接（按行程城市与日期拼装），打开链接不会自动下单或读取订单。

## 核心场景导览

### 冲突修复

- **在哪**：首页「回放一次冲突修正」、顶栏「我的行程 → 试试雨天改程示例」、工作台「临时变化，尽量少改」按钮，或随行视图的「现场下雨换室内 / 走累了减步行」。
- **流程**：标记已完成活动、预约、固定车次与进站余量 → 选择场景（下雨换室内、减少剩余步行、想加一个地点）与受影响目标站（自动排除锁定与必去硬约束）→ 点「比较改法」查看 2–3 个候选方案的到站时间、步行距离、冲突原因与待核标记 → 对 `FEASIBLE` 或需确认的 `DRAFT` 方案点击「确认应用 / 确认保存为草案」整批写入，随后可点顶栏「撤销」回滚。
- **事实红线**：锁定项与必去项不会被自动放宽；模型工具入参 `candidateChange` 中 `costMinor`、`openingWindow`（营业时间）、`internalWalkMeters`（场馆内步行）均不可自填（`.strict()` 直接拒绝），缺实测接驳或营业事实时保持 `DRAFT`/`UNKNOWN` 而非冒认 `FEASIBLE`。在线 Agent 可用 `evaluate_candidates` 只读对比多个方案，经共享 `@morrow/protocol` 流式协议（阶段进度、`token`、`tool`、卡片、`usage` 与终止原因）输出，SSE 带心跳。
- **多人/多端同步**：自托管网关同步使用 `node:sqlite` CAS 乐观锁（过期版本返回 `409`），不会静默覆盖他端修改，冲突弹窗提供采用远端、保存副本、覆盖云端或导出本地的显式选项。

### 3D 浮岛

浮岛是向野的默认工作台（另有票根 `rail`、取景 `film`、原版 `classic` 外观，可在顶栏「切换外观」切换）。首页可预览**杭州、上海、重庆、广州、成都、苏州**六座本地 Blender 建模城市：

- 打开[苏州浮岛](http://127.0.0.1:4189/morrow-web/?city=suzhou)：乌篷船穿过石拱桥，点黄色地名牌进入三天合成示例，点乌篷船或码头加入游船体验，点太阳两次看夜景。
- 打开[成都浮岛](http://127.0.0.1:4189/morrow-web/?city=chengdu)：竹林随风、盖碗茶冒热气，点熊猫或茶席可加一站。
- 打开[广州浮岛](http://127.0.0.1:4189/morrow-web/?city=guangzhou)：木棉花飘落、电车沿江停靠，点电车把这段体验加进当天。
- 打开[重庆浮岛](http://127.0.0.1:4189/morrow-web/?city=chongqing)：轻轨穿过李子坝站、缆车交会，点列车把车站加入当天。
- 打开[上海浮岛](http://127.0.0.1:4189/morrow-web/?city=shanghai)：轮渡沿黄浦江往返，点东方明珠或轮渡选「加入当天」。杭州保留雷峰塔、断桥与西湖游船。
- 通用交互：拖动旋转，滚轮或双指缩放，视角按行程与日期保存在浏览器；太阳按钮切黄昏/夜间；波纹按钮单独控制水声。锁住一站后在「对话」输入「下午下雨换室内」，青色半透明建筑是未确认候选，确认后才写入，「撤销」可回退。
- **加载与降级**：六城 `.glb` 模型（合计约 18.71 MB）按城市独立分包、只加载当前一座城市；帧率持续偏低时自动降档画质（`auto → compact → basic` 精简特效，最低保留 `dpr=0.5` 的精简 3D 并可手动恢复），只有无 WebGL 2、城市套件加载失败、WebGL 上下文丢失或渲染异常时才回退为可交互的 2D 浮岛插画与标记；离线未缓存 3D chunk 时也有错误边界兜底不白屏。

模型与构建方法见 [scripts/island/README.md](scripts/island/README.md)，场景代码在 [apps/web/src/island3d/LakeWorld.tsx](apps/web/src/island3d/LakeWorld.tsx)，交互细节见 [PRODUCT.md](apps/web/PRODUCT.md)。

### 当日随行（On-Trip）

- **入口**：桌面顶栏「随行」（`进入随行视图`）或手机底部导航「随行」，一键在工作台与随行视图间切换，编辑/改程互不丢失。
- **实时态与预览时钟**：行程期内按行程时区定位进行中/下一站、进站余量与最晚出发倒计时，提供高德导航链接（新窗口打开）、一键「打卡完成」（复用 `completed` 保护状态并加入撤销栈）；取消打卡时若该站有 `booking` 则恢复预订锁定，否则恢复未锁定。非行程日显示日期选择器，配合「预览时刻」可模拟 13:00 等时刻体验随行态，不伪造真实倒计时。
- **现场应急与天气联动**：随行视图常驻「现场下雨换室内」「走累了减步行」快捷入口；工作台与随行页顶部的天气横幅 `WeatherBanner` 支持网关 `/api/weather` 与浏览器直连高德双通道获取实测天气预报，命中雨天可「一键室内改程」并自动预选未锁定户外站与雨天场景。
- **绝不编造天气**：离线、超期（TTL 30 分钟）或未配置 Key 时横幅明示「未获取实测天气」，绝不展示伪造的温度或降水概率，始终保留手动雨天改程入口。

### 离线分享卡与日历导出

工作台底部导出区提供四种离线导出（无需模型或地图 Key）：

| 导出项 | 内容与隐私边界 |
|---|---|
| **分享长图** | 纯前端 Canvas 2D 绘制 **2x 高清 PNG**（物理宽 `2160px`），**票根 / 浮岛**双风格与**单日 / 全程**切换实时预览，支持日期选择。移动端「分享图片」优先调系统原生分享（可直发社交软件），不支持时自动回退下载 PNG。模型入口先走 `publicTripDocument` 脱敏，只展示「已订/锁定」徽标，不含预订备注或私人笔记；纯矢量绘制、无外部图片，`toBlob` 无跨域污点。 |
| **导出日历（.ics）** | `web-core` 零依赖 RFC 5545 导出：CRLF、特殊字符转义、UTF-8 安全 ≤75 octets 折行；定时站点输出精确 UTC（`Z`）并以 `X-WR-TIMEZONE` 与当地时间描述保留行程时区，无时间站点输出 `VALUE=DATE` 全天事件（次日排他 `DTEND`）；车次/预订/锁定站写入 `VALARM`（默认提前 30 分钟，支持单站余量覆盖）；稳定 `UID` 与 `SEQUENCE` 支持重复导入覆盖。私人备注与预订 `remark` 零泄露。 |
| **备份 JSON** | 导出当前行程供本人备份与跨设备导入（保留公开费用和保护状态，不含预订详情、个人私有备注与清单；导入时重新映射实体 ID 创建独立副本）。 |
| **导出 Markdown** | 适合打印或贴进笔记的文本行程；勾选「含待排与共享清单」也只包含待排池与共享清单，**不含私人笔记与私人清单**。 |

## 工作原理与架构分层

完整 Mermaid 包依赖图、隐私投影边界表、CAS 同步时序、事实裁决规则与 PWA 缓存矩阵见 **[ARCHITECTURE.md](ARCHITECTURE.md)**。简版工作流如下：

1. **本地主存储**：`TripDocument` 保存在浏览器 IndexedDB（`@morrow/web-store`），支持 `opId` 幂等、`expectedRevision` CAS、保护状态规范化与基于操作快照的撤销；连接密钥与行程数据分开存放。
2. **共享规划引擎**：`@morrow/planner-engine` 用 `@morrow/amap` 检索 POI（室内外、营业说明、城市代码）、周边、天气和路线，自动保留未改动路段、补查缺失接驳并把 `HH:MM` 转成带时区时间，再用规则引擎复算硬条件；可修冲突有一次补查与重提机会。开机/打开旧行程时从 `placeDetails`、`dayDetails`、`facts` 预热既有事实缓存。
3. **事实真实性**：`costMinor`、`openingWindow`、`internalWalkMeters` 禁止模型自填；UI 只有无校验冲突、非估计且时效内的事实才标「已核」，其余一律「待核」。预算与过路费口径严格区分（`tollsMinor` 不按人头倍乘，也不冒充完整打车费）。
4. **包分层**：`@morrow/domain` / `@morrow/protocol`（无内部依赖）→ `@morrow/web-core` → `@morrow/amap` / `@morrow/web-store` → `@morrow/planner-engine` → `services/planner-api`（Fastify + SQLite）与 `apps/web`（React 19 + Three.js/R3F）；单向依赖由 workspace `package.json` 声明约束，并由 [docs-and-gate.test.mjs](services/planner-api/test/docs-and-gate.test.mjs) 自动校验精确依赖白名单、源码导入不越界与图无环。

## 开发与反馈

根目录提供统一 `web:*` 脚本（完整门禁与 CI 一致）：

```sh
pnpm web:typecheck
pnpm web:test
pnpm web:cases
pnpm web:eval
pnpm web:eval:agent   # 默认离线脚本自检，不访问网络；真实模型评测见 docs/alpha/self-host.md
pnpm web:build
pnpm web:build:demo
pnpm web:e2e
pnpm web:e2e:demo
pnpm web:check        # 依次执行 web:typecheck、web:test、web:build
pnpm web:trial        # 需先 web:build；在 127.0.0.1:4188 启动零密钥家庭试用服务
```

浏览器测试使用 Chrome（本地 `playwright.config.ts` 另配 Edge desktop、Mobile `390×844` 与 Mobile `375×812` 项目）。开发时可运行 `pnpm web:dev`（Vite 开发服务器代理 `/api` 到本地网关）。提交新冲突场景的方法见 [贡献指南](CONTRIBUTING.md)。本地候选、在线联测与公开部署的当前状态见 [发布记录](docs/alpha/release.md)。

GitHub Actions `Check Morrow`（配置见 [.github/workflows/check.yml](.github/workflows/check.yml)）在针对 `main` 的 Pull Request 和手动 `workflow_dispatch` 时运行：Ubuntu/Windows 类型检查、`web:test`（含 `public-files.txt`、`Dockerfile` 与发布包校验）与离线评测、双路径构建；`browser` 门禁在 Chrome 上运行生产构建的桌面（`Chrome desktop`）与移动端 `390×844`（`Mobile viewport`）E2E，以及 `/morrow-web/` 演示构建 E2E（`web:e2e:demo`）。公开 Pages 演示由 [.github/workflows/pages.yml](.github/workflows/pages.yml) 发布。

代码采用 [MIT](LICENSE)。外部服务和第三方组件的归属见 [第三方说明](THIRD_PARTY_NOTICES.md)。

## English

**Morrow Web** is a local-first itinerary planning agent for Chinese short trips. Its core promise is simple: change a trip around weather, fatigue, or an extra stop **without breaking fixed bookings**, and never pass off unverified facts (opening hours, indoor walking meters, missing transit legs) as verified.

### Key-free local quick start

Requires Node.js 24 and pnpm 11.25.0. Run from the repository root:

```sh
pnpm install --frozen-lockfile
pnpm web:build:demo
pnpm web:demo
```

Open [http://127.0.0.1:4189/morrow-web/](http://127.0.0.1:4189/morrow-web/). This is the exact static PWA build served on GitHub Pages: works offline with zero API keys, stores trips only in your browser's IndexedDB, and includes synthetic sample itineraries for all six cities (Hangzhou, Shanghai, Chongqing, Guangzhou, Chengdu, Suzhou).

Or build and run the self-hosted gateway container:

```sh
docker compose up --build
# then open http://127.0.0.1:4174/
```

### Core scenarios

- **Conflict repair (`Repair`)**: lock fixed bookings and must-visit stops, choose an occasion (rain-to-indoor, reduced remaining walking, or adding a stop), compare candidate plans side by side (`FEASIBLE` vs `DRAFT` with explicit unverified items), apply only after preview, and undo in one click.
- **3D floating islands**: six locally modeled cities rendered with WebGL (Three.js / R3F). Each city's model (~2.6–3.7 MB `.glb`, ~18.71 MB total) loads lazily on demand; frame-rate monitoring degrades quality automatically and falls back to an interactive 2D illustration when WebGL is unavailable or chunks are uncached offline.
- **On-Trip companion (`TodayView`)**: real-time current/next stop focus, station-buffer countdowns, AMap navigation links, one-tap check-in that restores `booking` protection when unchecked (and supports undo), a preview clock for non-trip days, and a dual-channel weather banner (gateway `/api/weather` or browser-direct AMap) with rain-to-indoor repair shortcuts. Never fabricates weather offline.
- **Offline exports**: RFC 5545 `.ics` calendar export (UTC instants with `X-WR-TIMEZONE`, all-day `VALUE=DATE`, `VALARM` reminders for locked/transit items, 75-octet folding, zero private fields) and a 2x (`2160px` wide) share card PNG in Rail/Island styles for single-day or full-trip scopes with native `navigator.share` + download fallback.

### Bring your own keys (BYOK) & architecture

Self-hosting supports an OpenAI-compatible endpoint with streaming tool calls (`MORROW_MODEL_BASE_URL`, `MORROW_MODEL_ID`, `MORROW_MODEL_API_KEY`) plus AMap Web Service credentials (`AMAP_WEB_KEY`), gated by `LIVE_ENABLED=true` and `EXISTING_QUOTA_CONFIRMED=true` once you confirm your own quota. Copy [.env.example](.env.example) to `.env`, set those values, run `pnpm web:build && pnpm web:start`, and open `http://127.0.0.1:4174/`. Alternatively configure browser-direct keys in the in-app **连接设置** drawer (stored in `localStorage`, or session-only in `sessionStorage`). Full provider examples and HTTPS/LAN security guidance are in [docs/alpha/self-host.md](docs/alpha/self-host.md).

Architecture, package DAG, privacy projections, CAS sync and caching rules: **[ARCHITECTURE.md](ARCHITECTURE.md)**. Tests and CI gates are documented in [ARCHITECTURE.md §9](ARCHITECTURE.md#9-测试评测与-ci-质量门禁). Licensed under [MIT](LICENSE); see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

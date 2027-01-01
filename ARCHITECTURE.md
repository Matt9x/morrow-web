# 向野（Morrow Web）架构说明

> 本文面向开发者与代码审阅者，说明 M0–M4 重构与功能落地后的模块边界、数据流、隐私投影、同步一致性、事实红线、3D 分包与 PWA 缓存机制。
> 面向普通旅行者的使用说明见 [README.md](README.md)；自托管与 BYOK 环境变量见 [自托管指南](docs/alpha/self-host.md)；界面交互细节见 [PRODUCT.md](apps/web/PRODUCT.md)。

## 1. 设计原则与全局视图

1. **离线优先（Local-First）**：浏览器 IndexedDB 是行程编辑的主存储，零密钥、断网、纯静态 Pages 托管下均可完整增删改、锁定、打卡、改程预览、撤销、导出 `.ics` 与生成分享长图；自托管网关同步是增强能力而非前置条件。
2. **共享引擎双端复用**：规划与规则校验集中在 `@morrow/planner-engine` 与 `@morrow/web-core`；本机网关（Fastify）与浏览器直连（BYOK）调用同一套工具循环与约束复算代码，避免两端行为漂移。
3. **隐私靠投影边界保证，而非靠调用方自觉**：发给模型、分享长图、`.ics` 日历、同行者同步的数据分别经过显式白名单投影；原始 `TripDocument` 中的私人字段不直接进入外部通道。
4. **事实真实性红线（绝不冒认已核）**：模型自报的营业时间、费用、场馆内步行数不被采纳为已核事实；缺少实测或有效证据的字段保持 `null` / `UNKNOWN` / `DRAFT` / 「待核」。
5. **分包与缓存有硬边界**：六城 3D 模型（`.glb` 合计约 18.71 MB）与 WebGL 引擎独立懒加载；PWA 安装预缓存只含轻量壳与四个轻量离线视图，运行期缓存严格隔离 `/api/*` 与 SSE。

## 2. 包分层 DAG（单向依赖）

箭头方向为 **依赖方向（上层调用方 → 被依赖方）**。下述依赖边来自各包 `package.json` 的 `workspace:*` 声明，并由 [docs-and-gate.test.mjs](services/planner-api/test/docs-and-gate.test.mjs) 中的依赖 DAG 单测强制约束：既校验各包声明的 `@morrow/*` 依赖集合与下述分层白名单完全一致、扫描各包 `src` 源码中的 `@morrow/*` 导入不得越界，又做 DFS 无环校验（保证 `web-core` 等底层包不反向依赖 `planner-engine` 等上层包）。

```mermaid
flowchart TB
  subgraph EXT["外部运行时依赖（非 workspace 包）"]
    ZOD["zod"]
    AI["ai / @ai-sdk/openai-compatible"]
    FASTIFY["fastify"]
    THREE["three / @react-three/fiber / react"]
  end

  DOMAIN["@morrow/domain<br/>packages/domain"]
  PROTOCOL["@morrow/protocol<br/>packages/protocol"]
  WEBCORE["@morrow/web-core<br/>packages/web-core"]
  AMAP["@morrow/amap<br/>packages/amap"]
  WEBSTORE["@morrow/web-store<br/>packages/web-store"]
  ENGINE["@morrow/planner-engine<br/>packages/planner-engine"]
  API["services/planner-api<br/>（包名 @morrow/planner-api）"]
  WEBAPP["apps/web<br/>（包名 @morrow/web）"]

  WEBCORE --> DOMAIN
  AMAP --> WEBCORE
  WEBSTORE --> WEBCORE
  ENGINE --> AMAP
  ENGINE --> WEBCORE

  API --> DOMAIN
  API --> PROTOCOL
  API --> WEBCORE
  API --> AMAP
  API --> ENGINE

  WEBAPP --> DOMAIN
  WEBAPP --> PROTOCOL
  WEBAPP --> WEBCORE
  WEBAPP --> WEBSTORE
  WEBAPP --> AMAP
  WEBAPP --> ENGINE

  WEBCORE -.-> ZOD
  ENGINE -.-> ZOD
  ENGINE -.-> AI
  API -.-> FASTIFY
  WEBAPP -.-> THREE
```

### 各层职责与边界

| 模块 | 路径 | 核心职责 | 允许依赖 |
|---|---|---|---|
| `@morrow/domain` | [packages/domain/src/index.ts](packages/domain/src/index.ts) | 领域类型（`TripSnapshot`、`PrivateNote`、成员角色）、绝对时间解析、命令应用与迁移、`DomainValidationError` 结构校验、`projectActorTrip` / `projectPeerTrip` 成员/同行者视图投影 | 无内部包依赖 |
| `@morrow/protocol` | [packages/protocol/src/index.ts](packages/protocol/src/index.ts) | 流式事件契约 `StreamEvent`（`stage`/`token`/`tool`/`card`/`sources`/`validation`/`usage`/`error`/`done`）、单调阶段 `STAGE_ORDER`、三态裁决 `SATISFIED`/`VIOLATED`/`UNKNOWN`、卡片 `PlanCard`/`QuestionCard`/`ChoicesCard`、`StreamValidator` | 无内部包依赖 |
| `@morrow/web-core` | [packages/web-core/src/index.ts](packages/web-core/src/index.ts) | `TripDocument` 与 Zod schema、命令变更（锁定/保护 `writeProtection`、解锁一次性重算、移除/移动）、`validatePlan` 硬条件复算（`FEASIBLE`/`DRAFT`/`CONFLICT`）、`publicTripDocument` 脱敏投影、备份与 Markdown、RFC 5545 `exportIcs` | `@morrow/domain`（+ `zod`） |
| `@morrow/amap` | [packages/amap/src/index.ts](packages/amap/src/index.ts) | 高德 Web 服务适配器（v5 `H-MM` 时间、`show_fields=cost`、`cost.duration`、`citycode`），POI 分类与室内外映射、路线/天气结果转换，前后端共用 | `@morrow/web-core` |
| `@morrow/web-store` | [packages/web-store/src/index.ts](packages/web-store/src/index.ts) | 浏览器 IndexedDB `TripStore`：`trips` 与 `operations` 双表事务、`expectedRevision` CAS、`opId` 幂等回执、撤销前快照、保护变更 `setProtection` | `@morrow/web-core` |
| `@morrow/planner-engine` | [packages/planner-engine/src/index.ts](packages/planner-engine/src/index.ts) | 在线 Agent 工具循环（9 个工具：`search_places`、`search_nearby`、`get_place_details`、`get_weather`、`get_route`、`compare_destinations`、`ask_clarification`、`evaluate_candidates`、`submit_plan`）、`plannerProjection` 模型输入白名单、`prewarmDocumentFacts` 事实预热、`user-facts.ts` 用户声明事实、无 Node 依赖的 `route-utils.ts` | `@morrow/web-core`、`@morrow/amap`（+ `ai` 等） |
| `@morrow/planner-api` | [services/planner-api/src/app.ts](services/planner-api/src/app.ts) | Fastify 网关：会话 Cookie/CSRF/LAN 口令与限流（`security.ts`）、SSE 规划流（`routes/plan-runs.ts`）、`GET /api/weather` / `POST /api/places/search` / `POST /api/routes/estimate`（会话缓存 + `cachedMapCall` + 共享地图信号量）与 `/_AMapService/*` 静态白名单直连代理（`routes/map-proxy.ts`）、`routes/sync.ts` + `storage.ts` SQLite CAS 持久化、`sync-projection.ts` 按成员投影与私有字段合并、生产静态托管 | `@morrow/domain`、`@morrow/protocol`、`@morrow/web-core`、`@morrow/amap`、`@morrow/planner-engine` |
| `@morrow/web` | [apps/web/src/App.tsx](apps/web/src/App.tsx) | React 19 工作台：四种外观（`rail`/`film`/`island`/`classic`）、`ItineraryPane`、当日随行 `TodayView` 与天气横幅 `WeatherBanner`、改程 `Repair`/`ConflictReplay`、在线发现 `Discovery`、离线分享卡 `share/`、PWA `pwa/`、3D 浮岛 `island3d/`、LAN 同步与冲突弹窗 `sync/`；浏览器 BYOK 直连时直接复用 `@morrow/planner-engine` 与 `@morrow/amap` | 上列六个 `@morrow/*` 包 |

> 为什么 `apps/web` 也直接依赖 `@morrow/planner-engine`？因为「浏览器直连 BYOK」模式下模型工具调用与规则复算直接在浏览器进程内运行（由 Vite 分包隔离，按需加载），无需本机网关；`vite.config.ts` 将 `react`、`three-core`、`three-render` 及六城 `island-<city>-*` 独立分包，分包不变式由 [bundles.spec.ts](test/web-e2e/world/bundles.spec.ts) 在构建后强制验证。

### 领域与流协议兼容约定

- `projectPeerTrip` 给活跃成员生成仅含共享字段的视图；`projectActorTrip` 从同一白名单出发，仅加回本人的私有字段。`tripPreferences` 是供同行者和规划器使用的共享偏好；`actorPreferences` 按创建者隔离，只推进个人版本，不进规划器或公开视图。两者都属于 v2 持久化结构。`migrateSnapshotV1ToV2` 只支持显式升级，不提供会丢失这些集合的反向迁移。
- [领域命令撤销 `evaluateUndo`](packages/domain/src/commands.ts) 依赖可信命令账本，只允许撤销本人的命令，且要求目标实体版本仍匹配。[工作台撤销](packages/web-store/src/index.ts) 则从 IndexedDB 读取最近一次可撤销操作的快照，并校验当前行程版本。
- `TextCard`（101）、`PlaceCard`（202）、`LoadingCard`（501）保留为流回放和其他客户端的兼容类型，不是当前网关的输出承诺。`StreamValidator` 与编解码共用同一套固定编号；未知编号不会被映射成默认卡片。网关的 `sources` 只报告候选方案用到的路线及非估算高德地点（`AMAP_POI`），不会枚举会话缓存；来源本身不等于通过核验。见 [协议和 API 测试](services/planner-api/test/api.test.mjs)。

## 3. 数据流与隐私投影边界

系统中存在多个**目的明确、互不等价**的投影函数，不能混用：

| 投影 / 函数 | 出处 | 保留 | 明确剥离 | 用途 |
|---|---|---|---|---|
| `plannerProjection(doc)` | `planner-engine/src/projection.ts` | 天数与日期/时区、地点最小规划字段（坐标、`citycode`、分类、室内外、`openingHoursText`、参考人均 `averageCostMinor`）、站点时间/最短停留/`costMinor`/`internalWalkMeters`/`openingWindow`/`mustVisit`/`protection`（锁定布尔与原因标签）/`bufferBeforeMinutes`、`tripPreferences`、最近 40 条 `confirmedDecisions`、待排池最小字段 | `visitDetails.booking`（车次号/备注等预订明细）、`privateNotes`、`actorPreferences`、`privateChecklistItems`、`privateRevisions` | 网关与浏览器直连发送给模型的行程上下文 |
| `publicTripDocument(doc)` | `web-core/src/document.ts` | 完整公开行程与 `protection`、共享清单等 | 所有 `visitDetails.booking`、`privateNotes`、`privateChecklistItems`、`privateRevisions`、`actorPreferences`、私人范围 `tombstones` | 离线分享长图模型（`apps/web/src/share/share-model.ts` 第一步强制调用）等公开视图 |
| `.ics` 组装器 `exportIcs` | `web-core/src/ics.ts` | 标题、起止时间/日期、地点名与地址白名单、时区说明、保护/锁定提醒 `VALARM` | `privateNotes`、`booking`（含 `remark`）、`actorPreferences`、`privateChecklistItems`、原文备注（仅输出白名单拼接文本） | 导出系统日历事件 |
| `projectForActor` / `mergePrivateFields` | `services/planner-api/src/sync-projection.ts`（基于 `@morrow/domain` 的 `projectActorTrip`） | 共享字段 + 请求者本人的私人字段；创建者保留自己的 `booking`；非创建者仅保留共享信息 | 其他成员的 `privateNotes`、`actorPreferences`、`privateChecklistItems` 与私人墓碑；非创建者不返回他人的 `booking`；`mergePrivateFields` 只合并调用者本人的私人记录，防止同行者视图覆盖他人隐私 | 多人同步下行拉取与上行合并 |
| `publicTripDocument` → `publicDocument`（`exportBackup`） | `web-core/src/document.ts` + `backup.ts` | 行程结构、公开费用与保护状态 | `visitDetails.booking` 全部预订详情，以及 `core` 中的 `privateNotes`、`privateChecklistItems`、`actorPreferences`、`privateRevisions` 等私有成员级列表；连接密钥从不写入文档 | 用户主动导出的 JSON 备份（用于本人恢复行程） |

### 数据流与信任边界图

实线框为可信执行域，虚线箭头表示**跨出域边界前必须经过白名单投影**的数据流。

```mermaid
flowchart LR
  subgraph LOCAL["浏览器本机可信域（主存储）"]
    STORE[("IndexedDB morrow-web-v1<br/>trips + operations")]
    DOC["完整内存态 TripDocument"]
    UI["工作台 / ItineraryPane / TodayView / Repair"]
    PROTECT["writeProtection / setStopProtection<br/>canonical protection"]
    STORE <--> DOC
    DOC <--> UI
    UI --> PROTECT --> STORE
  end

  subgraph GW["自托管 / 本机网关域（可选）"]
    AUTH["会话 Cookie + CSRF + actorId 授权"]
    SYNC["routes/sync.ts + storage.ts<br/>node:sqlite 事务 CAS + operation ledger"]
    APROJ["sync-projection.ts<br/>projectForActor / mergePrivateFields"]
    AUTH --> SYNC
    SYNC --> APROJ
  end

  subgraph OUT["域外服务与导出产物"]
    MODEL["模型服务<br/>（网关 MORROW_* 或浏览器 BYOK）"]
    MAPS["高德地图 API"]
    PEERS["同行者客户端"]
    EXPORT["本地导出物：.ics / 2x PNG 分享卡 / JSON 备份 / Markdown"]
  end

  UI -- "直连：plannerProjection（白名单 DTO）" --> MODEL
  UI -- "直连：地点/路线坐标与关键字查询" --> MAPS
  UI -- "同源规划/同步/代理 API（经会话授权）" --> AUTH
  AUTH -- "plannerProjection（白名单 DTO）经网关转发" --> MODEL
  AUTH -- "高德代理查询（AMAP_WEB_KEY 留在服务端）" --> MAPS
  APROJ -- "按 actorId 裁剪的行程视图" --> UI

  DOC -- "share-model 先调用 publicTripDocument" --> EXPORT
  DOC -- "exportIcs 字段白名单 + exportBackup/publicDocument" --> EXPORT
  APROJ -- "projectActorTrip 成员视图（仅本人私人数据）" --> PEERS
```

补充说明：

- **分享长图（`apps/web/src/share/`）**：`buildShareModel` 第一步即对 `publicTripDocument(doc)` 的返回值取数；对 `booking` 只读取「是否存在」以展示「已订/锁定」布尔徽标，不读取车次、金额或备注；`toBlob` 编码 2x Canvas 纯本地完成，不上传图片。
- **BYOK 密钥存储**：连接配置默认存于当前来源 `localStorage`，勾选「仅本次会话保存」后移入标签页级 `sessionStorage`；网关模式使用服务端环境变量，不接收浏览器密钥。详见 [README](README.md) 与 [self-host.md](docs/alpha/self-host.md)。

## 4. 离线优先 + CAS 同步与一致性机制

### 本地存储（`@morrow/web-store`）

- 数据库固定命名 `morrow-web-v1`（正则 `^morrow-web-[a-z0-9-]{1,80}$` 防误开任意库），版本 `1` 含两个对象仓库：
  - `trips`（`keyPath: 'id'`）：当前最新 `TripDocument`，每次读出都过 `TripDocumentSchema.parse` 校验，损坏数据抛 `STORE_DATA_INVALID` 而不是带病渲染。
  - `operations`（复合主键 `[tripId, opId]`，索引 `trip`）：每次写操作记录 `Operation { opId, revision, committedAt, fingerprint, before, after, kind, undone }`。
- 每次写事务使用 `db.transaction(['trips', 'operations'], 'readwrite', { durability: 'strict' })`，跨两个表原子提交，避免「行程已改但操作日志未记」。
- **幂等与 CAS**：
  - 同一 `opId` 重试时比对规范化 JSON `fingerprint`：一致则直接返回既有结果（幂等重放），不同则抛 `OP_ID_CONFLICT`。
  - `save` / `apply` 校验 `expectedRevision` 与当前 `revision` 一致，不一致抛 `CONFLICT`；成功后 `revision` 递增并写入新 `Operation`。
  - `undo(id, opId)` 通过操作记录中的 `before` 快照回滚，并标记 `undone`；预览中的方案在版本号推进后自动失效（`lastOp` 驱动顶部「撤销上一项修改」可用态）。

### 服务端同步（`services/planner-api`）与多人隔离

- **持久化**：`node:sqlite`（默认 `.data/morrow.sqlite`，可配 `MORROW_DB_PATH=:memory:`），表内保存 `document_json`、`ledger_json`、`revision` 与 `planning_version`。
- **CAS 写冲突**：`storage.ts` 的 `saveTrip` 在事务内比较 `expectedRevision` 与 `expectedPlanningVersion`，不匹配则返回 `{ ok: false, currentRevision }`，HTTP 层映射为：
  - `409 STALE_REVISION`（`expectedRevision` 过期，提示拉取重试）；
  - `409 CONFLICT`（并发命令冲突，携带 `currentRevision`）；
  - `409 STALE_CONVERSATION` / `409 INVALID_COMMAND` 等明确错误码（见 [routes/sync.ts](services/planner-api/src/routes/sync.ts)）。
- **前端冲突处理**：客户端不静默覆盖远端——`SyncConflictDialog` 呈现冲突项，由用户显式选择「采用远端」「保存为副本」「覆盖云端」或「导出本地 JSON」；`canEdit` 校验 `owner` / `editor` 成员角色（否则 `403 NOT_AUTHORIZED`）。
- **安全边界**：回环地址（回环来源 IP + 回环 `Host` 双条件）默认可免口令；局域网模式（`ALLOW_LAN=true`）强制要求 `INSTANCE_CODE` 口令与 HTTPS（`Secure` Cookie），非 GET 请求校验同源 `Origin` 与 `X-CSRF-Token`，口令错误按 IP 限流（HTTP `429`）。

```mermaid
sequenceDiagram
  autonumber
  participant C as 客户端（IndexedDB TripStore）
  participant S as 网关 sync 路由 / storage.ts (SQLite)
  participant P as 另一台设备（同行者/本机另一端）

  C->>C: TripStore.apply / setProtection(expectedRevision=r)
  C->>S: 上行提交（携带 expectedRevision=r 与 actor 会话）
  alt revision 未变（CAS 成功）
    S->>S: 事务内校验 ledger + 更新 document，revision -> r+1
    S-->>C: 200 OK（新 revision）
  else revision 已变（他人或他端先写）
    S-->>C: 409 STALE_REVISION / CONFLICT (currentRevision)
    C->>S: 拉取最新视图（经 projectForActor 裁剪）
    S-->>C: 返回共享 + 本人私人字段视图
    C->>C: 打开 SyncConflictDialog，等待用户显式选择处理方式
  end
  P->>S: GET /api/sync/trips/:id 或 GET /api/sync/trips（B 的会话 Cookie）
  S-->>P: projectForActor 投影（不含 A 的 privateNotes；非创建者不含 booking 明细）
```

## 5. 事实真实性红线（绝不冒认已核）

这是仓库最硬的领域约束，贯穿 `domain`、`web-core`、`planner-engine` 与 UI：

1. **模型禁止自填硬事实**：`submit_plan` / `evaluate_candidates` 共用的候选变更 schema `candidateChange`（[planner-engine/src/schemas.ts](packages/planner-engine/src/schemas.ts)）中，`costMinor`、`openingWindow`（营业时间）与 `internalWalkMeters`（场馆内部步行）三个字段均**有意缺省**且每个分支都是 `.strict()`——模型传了任意一个都会被 schema 直接拒绝；成本与营业事实只能来自高德 POI 实测/缓存或用户明确声明，绝不因模型编造字段而升级可行性。注意区分：`web-core/src/schemas.ts` 中的 `PlanChange` 是已审定方案落地时的内部命令结构，不是模型工具入参。
2. **三态裁决与方案状态分离**：
   - 协议层 `ValidationVerdict = 'SATISFIED' | 'VIOLATED' | 'UNKNOWN'`（[events.ts](packages/protocol/src/events.ts)）：缺事实、事实过期或证据冲突一律是 `UNKNOWN`，绝不把 `UNKNOWN` 当 `SATISFIED`。
   - 方案校验 `ValidationResult.status = 'FEASIBLE' | 'DRAFT' | 'CONFLICT'`（`web-core/src/types.ts`）：当硬条件存在未知项时只能给 `DRAFT`（界面提示保存为草案），从不冒称 `FEASIBLE`。
3. **UI 「已核 / 待核」判定与事实新鲜度**：以 [ItineraryPane.tsx](apps/web/src/workbench/ItineraryPane.tsx) 为例，只有当该站没有校验 findings、`source?.estimated` 不为真、且 `placeFresh(source, dayDate)` 在时效内时才显示「已核」；估计数据或超期数据一律显示「待核」。`SourceItem` 记录 `kind: 'AMAP_POI' | 'AMAP_ROUTE' | 'USER_DECLARED'`、`retrievedAt` 与 `expiresAt`（缓存 TTL 参考 `config.ts`：POI 24h、路线 30min、天气 30min）。
4. **用户事实优先级**：`planner-engine/src/user-facts.ts` 单独提取用户在原文档或对话中明确给出的事实（如明确告知场馆步行距离）参与复算，与模型猜测严格区分。
5. **金额与接驳口径**：`@morrow/amap` 统一解析高德 v5 `H-MM` 与 `cost.duration`；驾车过路费仅计入按车计的 `tollsMinor`，不按人数倍乘，也不把过路费冒充完整打车/油费。未配置模型或高德时，本地回放与静态演示输出确定性的教学草案并明示「待核」，不伪造在线查询结果。

## 6. 在线 Agent 工具循环与流式协议

- **双通道入口**：
  - 网关模式：`POST /api/plan-runs`（经会话鉴权与配额开关 `LIVE_ENABLED` + `EXISTING_QUOTA_CONFIRMED` 双重确认）以 SSE 推送 `StreamEvent`（`SSE_HEARTBEAT_MS` 心跳保活，默认 15s、运行时下限 1s，防代理空闲断流）。`GET /api/weather`、`POST /api/places/search`、`POST /api/routes/estimate` 共用 `cachedMapCall`（会话 TTL 缓存：POI 24h、路线与天气 30min、12s 超时）→ `withMapSlot`（全局并发信号量 3、单会话 `MAP_SESSION_LIMIT` 默认 200 次上限）→ `@morrow/amap` 客户端；客户端 `beforeRequest` 按 `AMAP_QPS`（默认 3 次/秒）做跨请求 QPS 平滑节流，`maxRetries: 2` 对高德 QPS 限制与 429/5xx 指数退避重试，`MODEL_MAX_RETRIES` 控制模型重试且日志脱敏。
  - 浏览器地图代理 `/_AMapService/*`（`services/planner-api/src/routes/map-proxy.ts`）：仅允许固定 10 个高德路径白名单，强制使用服务端 `AMAP_WEB_KEY` / `AMAP_SECURITY_CODE`（忽略请求自带的 `key`/`jscode`/`callback`），要求有效会话 Cookie（不要求 CSRF），纳入同一个 `withMapSlot` 全局并发信号量与单会话 `MAP_SESSION_LIMIT` 计数；在其内部按每会话 60 秒窗口独立计数，`++proxyRequests > 60` 抛 `Error('MAP_RATE_LIMIT')` → `429 MAP_RATE_LIMIT`。它**不经过** `cachedMapCall`、`amapClient` 的 `beforeRequest` QPS 节流、429/5xx 重试或会话 TTL 缓存，而是直接用 `mapFetch(url, { signal: AbortSignal.timeout(10000) })` 发起上游请求，成功时透传上游 HTTP 状态码、`Content-Type` 与脱敏后的响应正文；超时（`AbortSignal.timeout` 产生的 `TimeoutError`，`errorCodeOf` 不识别为 `deadline`）或网络/上游异常走 `mapErrorResponse` 兜底返回 `503 MAP_UPSTREAM`（**不是** 504；504 `MAP_TIMEOUT` 仅用于带显式 `deadline` 标记的通用超时）。
  - 浏览器直连（BYOK）：浏览器直接请求 OpenAI 兼容端点（仅允许 HTTPS 或本机回环 HTTP）与高德 Web 服务；CORS 或密钥限制失败时给出明确原因，支持手动切换到本机网关，不静默混用不同服务商端点与密钥。
- **工具集（9 个，`planner-engine/src/tools.ts`）**：`search_places`、`search_nearby`、`get_place_details`、`get_weather`、`get_route`、`compare_destinations`、`ask_clarification`、`evaluate_candidates`（只读对比 2–3 个候选，不落盘）、`submit_plan`（提交后经 `validatePlan` 规则复算）。
- **协议状态机**：`STAGE_ORDER` 保证阶段单调推进（不允许跳回早期阶段）；`StreamValidator` 校验事件顺序与终结事件唯一性（`TERMINAL_EVENT_TYPES`、`StopReason`）。澄清问题通过 `QuestionCard` / `ChoicesCard` 输出，用户可直接点选续接下一轮；多轮历史、`confirmedDecisions` 与共享偏好一起进入后续规划。前后端对 `costMinor`/`openingWindow`/`internalWalkMeters` 的约束一致，修改锁定站点或必去项不会自动放宽。

## 7. 3D 浮岛懒加载、画质降级与防白屏

### 分包与按需加载（构建期不变式）

- `Edition.tsx` 通过 `const LakeWorld = lazy(() => import('../island3d/LakeWorld'))` 将 3D 场景作为动态 chunk 隔离；不支持 WebGL 2 或未打开浮岛时不会下载 `LakeWorld` 与 Three.js chunk。
- [LakeWorld.tsx](apps/web/src/island3d/LakeWorld.tsx) 内的 `scenes` 字典为六城各维护一个动态导入函数（`() => import('./kits/hangzhou')` 等）：**只请求当前城市的一个 kit 与对应的 `.glb`（单城约 2.6–3.7 MB）和海报 `.webp`**，绝不预取六城合计 18.71 MB 的模型。
- [vite.config.ts](apps/web/vite.config.ts) 规则：
  - `three.core` 单独拆入 `three-core` chunk，`three.module` 拆入 `three-render` chunk；
  - `apps/web/src/island3d/kits/*` 输出命名固定为 `assets/island-[name]-[hash].js`，城市 kit 文件名稳定便于网络追踪。
  - [bundles.spec.ts](test/web-e2e/world/bundles.spec.ts) 断言「每个城市入口恰好拥有一个模型文件，且任何初始/共享 JS 均不包含 `.glb`」。

### 运行时画质降级与多层兜底

1. **帧率监控与画质降档（保留精简 3D，不自动退到 2D）**（[quality.ts](apps/web/src/island3d/quality.ts)）：`Quality` 分 `'auto'`、`'compact'`、`'basic'`、`'full'`；初始为 `'auto'`（完整材质、开阴影、`dpr=[1,1.6]`）。`monitorFrameRate` 忽略后台暂停与长间隔（`seconds >= 2`），在连续 4 帧超过 `0.15s`、连续 2 帧达到 `0.5s`，或连续两个采样窗口慢帧超标（完整档阈值 `0.046s`、economy 档 `0.07s`）时触发 `lowerQuality`：先降到 `'compact'`（`dpr=0.6`、关阴影、紧凑材质），继续卡顿则降到 `'basic'`（`dpr=0.5`、关阴影、`basicPaint` 精简材质，即界面「精简特效」档）。一旦进入 `'basic'` 或用户手动切到 `'full'`，`lowerLoad` 回调即置为 `undefined` 停止自动降档——**帧率监控的下限是 `'basic'` 精简 3D，不会因慢帧自动切换到 2D `'fallback'`**；用户可点「恢复完整画质 / 恢复自动画质」按钮（`.world-quality`）手动回升。
2. **进入 `'fallback'` 2D 平面模式的真实触发条件**：`state` 变为 `'fallback'`（渲染 `fallback` 2D 节点并附「3D 不可用 · 平面示意」提示）只发生在四种情况：挂载时 `webglAvailable()` 探测不到 WebGL 2（不初始化 Three 渲染器）、当前城市 kit 动态导入 `scenes[city]()` 失败、渲染器触发 `webglcontextlost` 事件（`onLoss`），或内部 `RendererBoundary` 捕获渲染异常（`onFail={onLoss}`）。这四种路径均保证行程数据与 2D 标记交互完整可用。
3. **节能与无障碍**：`IntersectionObserver` + `document.visibilitychange` 在浮岛滚出视口或标签页隐藏时暂停按需渲染（`frameloop="demand"` + 30fps 心跳 `invalidate`）；遵循 `prefers-reduced-motion`。
4. **动态 chunk 加载失败兜底（M4 评审加固）**：[ChunkErrorBoundary](apps/web/src/components/ChunkErrorBoundary.tsx) 同时包裹 `EditionCover` 与 `EditionStage` 的 `LakeWorld`：离线且 `LakeWorld` chunk 尚未缓存时动态 `import()` 拒绝，由边界平滑渲染原有 2D `cover-image` 或 2D `illustration`（含 `.island-marker` 站点按钮与路线），**不会导致整棵 React 树卸载白屏**。

## 8. PWA 双路径缓存架构

### 双路径与构建产物

- 同一份代码支持自托管根路径 `/`（`pnpm web:build` → `apps/web/dist`）与 GitHub Pages 子路径 `/morrow-web/`（`pnpm web:build:demo` → `apps/web/dist-demo`）。
- [manifest.webmanifest](apps/web/public/manifest.webmanifest) 全部使用相对 `./` 路径（`id: "./"`、`start_url: "./"`、`scope: "./"`、图标 `./icons/...`），由浏览器按 manifest 自身 URL 解析到各自作用域；图标含 `any` 192/512、安全区内缩的 `maskable` 192/512 与 iOS `apple-touch-icon`（180×180）。
- Vite 插件 [pwa-plugin.ts](apps/web/src/pwa/pwa-plugin.ts)（`morrowPwaPlugin`，零第三方依赖）在 `writeBundle` 阶段（Vite 8 中 `index.html` 已最终落盘）输出两个文件：
  - `pwa-manifest.json`：`buildId`（对 base、`index.html` 内容与 precache 清单做 FNV-1a 指纹）、`appShell`、`precache` 列表与字节数、`maxRuntimeEntries`、`maxAssetEntries`；
  - `sw.js`：纯原生 Service Worker 脚本，内嵌 `BUILD_MANIFEST` 与 `swClassify.toString()`（构建端分类函数源码自包含，单测在 Node `vm` 中运行同一份生成产物）。

### 四类缓存与严格网络直通策略

路由规则集中在 [sw-routing.ts](apps/web/src/pwa/sw-routing.ts) 的纯函数 `swClassify`：

| 类别 / 缓存名 | 匹配对象 | 策略与生命周期 |
|---|---|---|
| **Precache**<br/>`morrow-precache-<buildId>` | `index.html`、入口 JS 静态 `imports` 传递闭包（不递归 `dynamicImports`）、白名单离线轻量视图 **`TodayView`、`ShareCardDialog`、`Repair`、`ConflictReplay`** 的静态闭包及 `importedCss`、主 CSS、≤256KB 的西文/等宽 `.woff2`、品牌图标 | 安装期 `cache.addAll` **原子写入**（任一失败则整次安装失败，不激活半壳），**不自动 `skipWaiting`**；fetch 按 `ignoreSearch` 命中缓存，未命中回退网络。当前 29 项、约 1.08 MB 原始体积；6 MB 硬预算与 `.glb`/`.webp`/`LakeWorld`/`three-*`/`island-*` 禁入硬守卫。 |
| **Runtime（按 buildId 隔离）**<br/>`morrow-runtime-<buildId>` | 非 precache 的范围内懒加载 `.js`/`.css`（如 `LakeWorld`、`Discovery`、按需 planner-engine chunk）及图标等 | Cache-First，只缓存同源 `200`、非 `opaque`、无 `Set-Cookie` 且 `Cache-Control` 不含 `no-store` 的响应；FIFO 上限 `maxRuntimeEntries = 64`。随版本激活清理旧的 `buildId` 缓存，避免跨版本 chunk 混用。 |
| **Runtime-Assets（按 schema 隔离）**<br/>`morrow-runtime-assets-v1` | `/assets/` 下带内容哈希的 `.glb`、`.webp`、`.woff2`、`.woff`（六城模型与 CJK 字体） | 按需 Cache-First，**按实际访问的城市逐个缓存**（首装绝不预下载 18.71 MB 模型）。`activate` 清理过期 `morrow-precache-*`、旧 `morrow-runtime-<buildId>` 与非当前 schema 的 `morrow-runtime-assets-*`，但**保留当前 `ASSETS_CACHE`**——修一行文案发版不会让用户 Wi-Fi 下缓存的 3D 城市报废；未来 schema 升 `v2` 时自动清 `v0/v1`。独立 FIFO 上限 `maxAssetEntries = 96`。 |
| **Navigation（导航请求）** | `request.mode === 'navigate'` 或 `destination === 'document'`（`/api` 除外，已提前拦截） | Network-First：`networkResponse.ok` **或 `type === 'opaqueredirect'`** 直接返回网络响应（不把 Nginx/SSO 的 302 `opaqueredirect` 吞成缓存首页）；断网抛错或非 2xx 非重定向响应回退预缓存的 `index.html`（支持 `?view=rail` 等查询参数）。不覆写 precache 中的 `index.html`。 |
| **Network-Only（严格直通）** | `/api/*` 与作用域内 `/morrow-web/api/*`（含大小写、`%2f` 等编码变体）、`/_AMapService/*`（含 `%5F` 编码变体）、SSE（`Accept: text/event-stream`、`destination === 'eventsource'`、`/(sse|stream|events)/` 路径与查询标记）、所有跨源请求、非 `GET` 请求、带 `Range` 头请求、`sw.js`、`manifest.webmanifest`、`pwa-manifest.json` | **不调用 `event.respondWith`，不打开 CacheStorage**。单元测试断言 `caches.open` 次数零增长，真浏览器 E2E 断言所有缓存条目中无任何 `/api/` URL。 |

### 注册、双作用域推导与温和更新

```mermaid
flowchart TD
  REG["register.ts 从 link rel=manifest 的实际 href 推导<br/>scriptUrl = 同级 ./sw.js，scope = 同级 ./<br/>updateViaCache: 'none'"]
  REG --> INST{"是否已有 active worker<br/>或 controller？"}
  INST -- "首次安装" --> SILENT["后台安装 + activate clients.claim<br/>绝不弹更新提示、不自动刷新"]
  INST -- "已有旧版在控制页面" --> BG["新版本后台安装，进入 waiting<br/>旧 SW 继续控制当前编辑页"]
  BG --> PROMPT["PwaStatus 顶部显示「发现新版本，点击刷新」+「稍后」<br/>点击「稍后」仅本次收起，不刷新不打断编辑"]
  PROMPT -- "用户点击主按钮" --> SKIP["向仍处于 installed 状态的 waiting worker<br/>发送 type: 'SKIP_WAITING'<br/>（若他标签页已激活则立即单次刷新，不等超时）"]
  SKIP --> CC["监听 controllerchange → 仅 reload 一次<br/>（2.5s 兜底定时器，幂等清理）"]
  OFF["online / offline 事件监听"] --> CAP["离线胶囊「离线模式 · 修改已保存在本机」<br/>pointer-events: none 不遮挡交互"]
```

- **双路径注册**（[register.ts](apps/web/src/pwa/register.ts)）：`resolveSwRegistration` 从 `<link rel="manifest">` 的实际 `href` 解析 `scriptUrl` 与 `scope`——根路径构建得到 `/sw.js` 与 `/`，子路径构建得到 `/morrow-web/sw.js` 与 `/morrow-web/`。仅生产环境（非 `DEV`）且浏览器支持 `serviceWorker` 时注册。
- **首装与竞态守卫**：只有 `container.controller || reg.active` 已存在时才把 `reg.waiting` 视为更新；`watchInstalling` 在 `installed`/`redundant`/`activated` 终态立即移除 `statechange` 监听器；回页面可见/恢复联网时做 60s 节流的后台 `registration.update()` 检查，离线失败静默忽略。
- **托管响应头配套**：自托管静态服务（`services/planner-api/src/app.ts`）对 `.txt` 返回 `text/plain; charset=utf-8`（如 `third-party-licenses.txt`，不再落为 `application/octet-stream`）；请求路径先解码并做 POSIX 规范化（折叠重复斜杠、`.`/`..` 段与查询串）后再判断 PWA 元数据，对规范化后的 `/sw.js`、`/manifest.webmanifest`、`/pwa-manifest.json` 统一 `Cache-Control: no-cache`（并兼容 `%2E` 等编码形式），对规范化后的 `/assets/*` 保持 `immutable`；并下发 `application/manifest+json` 与 `application/json` MIME。演示服务器 `scripts/serve-demo.mjs` 同样全量 `no-cache` 并带 `Service-Worker-Allowed`。

## 9. 测试、评测与 CI 质量门禁

```mermaid
flowchart LR
  UT["单测与后端测试<br/>pnpm web:typecheck && pnpm web:test"] --> CASES["确定性案例与评测<br/>pnpm web:cases / web:eval / web:eval:agent"]
  CASES --> BUILD["双路径构建<br/>pnpm web:build && pnpm web:build:demo"]
  BUILD --> E2E1["pnpm web:e2e<br/>Chrome desktop + Mobile 390×844<br/>（本地配置另含 Edge / Mobile 375）"]
  BUILD --> E2E2["pnpm web:e2e:demo<br/>/morrow-web/ 静态演示与 3D 分包守卫"]
  E2E1 --> MERGE["CI Check Morrow<br/>browser 门禁全绿方可合并"]
  E2E2 --> MERGE
```

- **零外部网络沙箱**：`web:test` 通过 `node --import ./scripts/no-external-network.mjs` 运行后端测试，拦截测试期间的真实外部连接；新增 [m5-release-gate.spec.ts](test/web-e2e/m5-release-gate.spec.ts) 在桌面与 `390×844` 视口拦截所有非 `127.0.0.1` 请求并断言无未 mock 外网逃逸（天气用例通过浏览器内 mock 路由本地 fulfill）。
- **CI 配置**（[.github/workflows/check.yml](.github/workflows/check.yml)）：
  - `checks (ubuntu-latest)` 与 `checks (windows-latest)`：`web:typecheck`、`web:test`（含 [review-regressions.test.mjs](services/planner-api/test/review-regressions.test.mjs) 中的 Dockerfile 包拷贝检查、`public-files.txt` 全源码覆盖与 `release-source.py --check` 私密标记校验）、`web:cases`、`web:eval`、`web:eval:agent`、双路径构建。
  - `browser`（Ubuntu + Chrome）：`web:build` 后运行 `web:e2e --project="Chrome desktop" --project="Mobile viewport"`（M1–M5 核心回归含移动端 `390×844` 套件），再 `web:build:demo` 并运行 `web:e2e:demo`（验证 `/morrow-web/` 零外部请求静态演示、离线与 3D 分包不变式）。演示部署由 [pages.yml](.github/workflows/pages.yml) 发布。

## 10. 运行时配置、HTTP 接口与维护脚本

完整环境变量、自托管示例与安全说明见 [self-host.md](docs/alpha/self-host.md) 与 [.env.example](.env.example)。以下是常用但历史上未汇总在本文件的运行时项：

| 环境变量 | 默认值与行为 |
|---|---|
| `PORT`、`HOST` | `pnpm web:start` 监听端口与地址：`PORT` 默认 `4174`；`HOST` 默认 `127.0.0.1`，当 `ALLOW_LAN=true` 且未显式设置时默认 `0.0.0.0`。`Dockerfile` / `compose.yaml` 固定 `HOST=0.0.0.0`、`PORT=4174`（宿主机只映射回环）。 |
| `MAP_SESSION_LIMIT` | 单会话实时地图调用上限，覆盖 `POST /api/places/search`、`POST /api/routes/estimate`、`GET /api/weather` 与 `/_AMapService/*`；默认 `200`，只接受 1–10000 的安全整数，否则回退 200。 |
| `SSE_HEARTBEAT_MS` | `/api/plan-runs` SSE 心跳间隔毫秒数，默认 `15000`；`routes/plan-runs.ts` 运行时取 `Math.max(1000, sseHeartbeatMs ?? 15000)`。 |
| `MORROW_DEMO_PORT` | `pnpm web:demo`（`scripts/serve-demo.mjs`）仅监听 `127.0.0.1` 的静态演示端口，默认 `4189`；`scripts/bench-island.mjs` 会临时以 `4195` 启动同一服务。 |
| `MORROW_EVAL_OUT` | `pnpm web:eval:agent` 报告输出目录，默认 `eval-results`；命令行 `--out <dir>` 优先于该变量。 |

HTTP 接口总览（`GET /api/health`、`GET /api/client-config`、`GET /api/session` 与用于创建会话的 `POST /api/session` 不要求既有会话 Cookie，其余接口均要求有效会话 Cookie；所有非 GET 请求校验同源 `Origin`，写操作还校验 `X-CSRF-Token`，但 `POST /api/session` 不需要 `X-CSRF-Token`；`/api/*` 写请求要求 `Content-Type: application/json`，`/api/plan-runs/*`（如无请求体的 `DELETE /api/plan-runs/:id`）除外）：

| 接口 | 作用 |
|---|---|
| `GET /api/health`、`GET /api/client-config` | 健康/在线配置原因；客户端配置返回 `{ amapJsKey, amapServiceHost: '/_AMapService' }`（未启用 live 时 `amapJsKey` 为 `null`）。 |
| `GET /api/session`、`POST /api/session` | `GET` 为只读会话探测（`Cache-Control: no-store`，不返回 401、不累计失败次数；有效 Cookie 返回 `authenticated/csrfToken/actorId/localRequest`，否则返回 `authenticated:false/requiresCode/localRequest`）；`POST` 创建会话：校验 `code` 与可选 `actorId` 后下发 HttpOnly Cookie 与 `csrfToken`，不需要既有会话 Cookie 与 `X-CSRF-Token`（仍校验同源 `Origin` 与 JSON `Content-Type`），错误按 IP 固定窗口限流并返回 `429 SESSION_CODE_RATE_LIMIT`。 |
| `POST /api/places/search`、`POST /api/routes/estimate` | 高德地点搜索（最多返回 10 条并写入会话候选）与路线估计（`walk`/`transit`/`drive`，支持 `date` 与可选 `departureTime`，最多返回 3 条；可传 `document` 预热事实缓存，未知/无坐标地点返回 400）。 |
| `GET /api/weather` | 高德天气查询（`Cache-Control: no-store`）；未启用/缺 Key 时仍返回 200 `{ available:false, code, reason }`，不伪造天气。 |
| `POST /api/plan-runs`、`DELETE /api/plan-runs/:id` | 创建规划运行并以 SSE 推送事件；`DELETE` 仅允许运行发起会话取消，成功中止控制器并返回 `204`，否则 `404 RUN_NOT_FOUND`。 |
| `GET /api/plan-runs/:id/trace`、`GET /api/agent-runs` | 读取单次运行 Trace 与最近运行列表，按会话作用域与 trip 成员/actor 权限过滤。 |
| `GET/PUT /api/sync/trips`、`GET/PUT /api/sync/trips/:id`、`POST /api/sync/trips/:id/commands`、`GET/PUT /api/sync/conversations/:id` | 跨端同步与成员级投影/权限校验、CAS 写入与命令账本。 |
| `GET /_AMapService/*` | 浏览器高德同源代理（10 个白名单路径、服务端密钥注入、会话 + 每分钟 60 次窗口限流，详见 §6）。 |

维护与发布脚本（根目录 `package.json` 的全部 `web:*` 脚本之外）：

- `pnpm web:check`：依次运行 `pnpm web:typecheck`、`pnpm web:test`、`pnpm web:build` 的本地总门禁；`pnpm web:trial`：需先 `pnpm web:build`，由 `scripts/try-family.mjs` 在 `127.0.0.1:4188` 启动零密钥家庭试用服务（服务 `apps/web/dist`）。
- `node scripts/license-inventory.mjs`：扫描 `node_modules/.pnpm`，把已安装依赖（含开发工具）的名称/版本/许可写入 `outputs/web/dependency-licenses.json` 并打印 `{ packages, unknown }`。
- `node scripts/prepare-web-release.mjs`：跨平台查找 Python 3 并调用 `scripts/release-source.py` 的统一入口（Windows 依次尝试 `py -3` / `python` / `python3`，POSIX 尝试 `python3` / `python`，透传 `--check` 等参数）；`scripts/package-web.ps1` 仅转发到该脚本。
- `node scripts/generate-pwa-icons.mjs`：零依赖确定性生成 `apps/web/public/icons/` 下的 `icon.svg`、192/512 常规与 maskable PNG 以及 Apple touch icon（复用 `favicon.svg` 的山脊几何）。

## English Summary

Morrow Web uses a strict unidirectional TypeScript monorepo graph (`domain`/`protocol` leaves; `web-core` on `domain`; `amap`/`web-store` on `web-core`; `planner-engine` on `web-core`+`amap`; both the Fastify `services/planner-api` and the React `apps/web` share `planner-engine` so gateway and browser-direct BYOK planning execute identical rules). Browser IndexedDB (`@morrow/web-store`) is the local-first master store with `opId` idempotency and `expectedRevision` CAS; server sync (`node:sqlite`) enforces CAS returning `409` on stale revisions, projects per-actor privacy views (`projectForActor`/`mergePrivateFields`), and surfaces conflicts in an explicit user dialog. Privacy projections (`plannerProjection`, `publicTripDocument`, `exportIcs` whitelist, `projectForActor`) are separated by audience, and unverified facts never masquerade as verified (`UNKNOWN`/`DRAFT`/待核). Six-city WebGL islands (~18.71 MB `.glb` total) lazy-load one city at a time with frame-rate quality degradation, 2D fallbacks and `ChunkErrorBoundary` offline protection. The zero-dependency Vite-built Service Worker supports `/` and `/morrow-web/` via relative manifest scope, precaches only a ~1.08 MB light shell plus four lightweight offline views, keeps immutable `/assets/` media/fonts in a schema-versioned `morrow-runtime-assets-v1` cache across builds, and passes `/api/*` and SSE straight to the network.

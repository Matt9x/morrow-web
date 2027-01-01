# @morrow/web-core

Pure browser-safe planning rules, mutations and JSON/Markdown exchange for the Morrow web application. The canonical itinerary remains `core` (`@morrow/domain` `TripSnapshot`); this package stores only web planning constraints and supporting facts alongside it. It depends only on `@morrow/domain` (plus `zod`) and has no Node-only APIs, so the same code runs in the browser IndexedDB workspace, browser-direct BYOK mode and the Fastify gateway.

## 已落地能力

- **文档与校验**：`TripDocumentSchema` / `TripDocument` 组合核心快照、`placeDetails`、`dayDetails`、`facts`、私人字段与预订；`validatePlan` 以规则复算硬条件并输出 `FEASIBLE` / `DRAFT` / `CONFLICT`，缺事实或事实过期不会冒认可行，预算相关 finding（如 `BUDGET_EXCEEDED`）不会重复发出。
- **命令与撤销安全**：`applyChanges`、`applyProposal`、`setStopProtection`、`reviewWithExceptions` 接收 `PlanChange`（`kind` 为 `addVisit` / `replaceVisit` / `updateVisit` / `moveVisit` / `parkVisit` 等）并校验实体版本与 tombstone（含 place tombstone），处理同日移动索引边界与 `parkVisit` 例外评审；返回 `ApplyResult`（成功为 `{ ok: true, document, validation }`，失败附带 `code` 与 `findings`），不返回前后快照。操作日志的前后快照由 `@morrow/web-store` 事务写入，撤销由 `restoreDocument` 执行，撤销删除后再次操作不会触发 `BATCH_FAILED`。
- **事实与保护**：公开导出 `canonicalProtection`、`readProtection`、`setStopProtection` 统一规范化、读取与设置锁定/保护状态（包内 `writeProtection` 仅作内部写入辅助），区分用户声明事实与估计值；金额一律使用整数分（CNY minor units），时间与跨日/营业窗口结合日期校验。
- **隐私投影与导出**：`publicTripDocument` 脱敏行程（移除 `booking`、`privateNotes`、`privateChecklistItems`、`privateRevisions`、`actorPreferences` 与私人墓碑）供分享卡等公开视图使用；`exportIcs` 按白名单导出 RFC 5545 日历（CRLF、转义、75 octet 折行、UTC/全天事件、`VALARM`）；同时提供 `exportMarkdown`、`exportBackup` / `importBackup`（导入时重新映射 ID 创建独立副本）。
- **合成样例**：为杭州、苏州、成都、重庆、上海、广州六座城市提供 1/3/7 天合成行程，数据仅用于演示与确定性评测，不是真实路线或营业数据。缺失硬事实保持 `DRAFT`，不作为现实出行依据。
- **支撑的产品能力**：这些规则支撑工作台与移动端四标签（行程、路线、对话、随行）共享的当日随行（M1）、天气窗口校验（M2）、预订与保护（已订？填回信息）、分享卡/`.ics` 导出（M3），以及家庭协作同步中的成员级隐私投影与 tombstone 合并。

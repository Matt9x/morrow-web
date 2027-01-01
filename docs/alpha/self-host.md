# 自托管与真实调用

未配置外部服务时，可使用完整工作台给行程添加地点、编辑固定安排、导入与备份。要使用在线 Agent，需要支持结构化工具调用的兼容模型服务，以及高德 Web 服务凭据。模型名和服务地址由自托管者指定。

## 配置

复制发布包内的 `.env.example` 为根目录下的 `.env`，在自己的编辑器中填写。也可以从启动服务的进程注入变量。

| 设置 | 用途 |
|---|---|
| `MORROW_MODEL_BASE_URL` | 支持流式输出与 Chat Completions 工具调用的 OpenAI 兼容服务端 API 地址（主配置项） |
| `MORROW_MODEL_ID` | 网关、规划引擎和在线评测共用同一默认值 `gpt-4o-mini`（与网页 OpenAI 预设一致）。其他端点，包括沿用旧变量的端点，请显式填写服务商支持的模型 ID。 |
| `MORROW_MODEL_API_KEY` | 服务端模型凭据。仅当 `MORROW_MODEL_BASE_URL` 或 `MORROW_MODEL_API_KEY` 非空时启用 `MORROW_*` 组；两者均留空时回退兼容旧的 `AGNES_BASE_URL` / `AGNES_API_KEY`（端点与凭据绝不跨服务商混用） |
| `AMAP_WEB_KEY` | 高德 Web 服务端地点检索和路线查询 |
| `AMAP_JS_KEY`、`AMAP_SECURITY_CODE` | 可选的浏览器地图显示与服务端代理配置；给 JS key 设置允许的来源 |
| `LIVE_ENABLED`、`EXISTING_QUOTA_CONFIRMED` | 确认自己的服务额度后，两个开关都设为 `true` 才启用外部调用；默认 `false`，零密钥/未启用时优雅降级为本地离线模式 |

### 常见 OpenAI 兼容服务商示例

在 `.env` 中把 `MORROW_MODEL_BASE_URL`、`MORROW_MODEL_ID`、`MORROW_MODEL_API_KEY` 三项配套填写（以下仅为格式示例，不要提交真实 Key）：

| 服务商 | `MORROW_MODEL_BASE_URL` | `MORROW_MODEL_ID` 示例 |
|---|---|---|
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| 通义千问（阿里云百炼 DashScope 兼容模式） | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini`（或账户可用的其他工具调用模型） |
| 本机 Ollama | `http://127.0.0.1:11434/v1` | `qwen2.5:7b`（需先 `ollama pull`；本地密钥可填任意非空占位如 `ollama`） |
| Gemini（Google AI Studio OpenAI 兼容端点） | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.5-flash` |

也可以在工作台右上角「连接设置 → OpenAI 兼容服务」点击快捷预设按钮，仅填入 Base URL 与推荐模型占位值（不填 API Key、不发起网络请求）。在「连接设置 → 本机网关状态」可直接查看 `/api/health` 返回的 `reasons`（如 `LIVE_DISABLED`、`QUOTA_UNCONFIRMED`、`MODEL_KEY_MISSING`、`AMAP_KEY_MISSING`）对应的中文 `.env` 配置指引；网关条件满足后可一键切换到本机网关。未设置 `MORROW_MODEL_BASE_URL` 与 `MORROW_MODEL_API_KEY` 时，旧变量仍可提供端点与密钥；只设置 `AGNES_API_KEY` 时仍指向原服务商。新配置只填密钥而不填端点会保持未就绪，不会向其他服务商发送密钥。

运行 `pnpm web:build`、`pnpm web:start`，在本机打开 `http://127.0.0.1:4174/`。浏览器本地 IndexedDB 仍是工作台主存储；网关同时用 Node 内置 `node:sqlite` 做轻量服务端持久化（默认路径 `.data/morrow.sqlite`，可用 `MORROW_DB_PATH` 修改或设为 `:memory:` 关闭落盘），保存会话地点/路线缓存、对话历史、同步行程与 Agent Run Trace，重启进程后会话与历史可恢复。应用把必要的旅行要求和公开行程视图发给模型（不含 `booking`、`privateNotes`、`actorPreferences`、`privateChecklistItems`），把地点及路线查询发给地图服务。请勿上传私人票据。公开 Pages 演示不需要这些配置。

### Docker Compose 本机部署

仓库的 `Dockerfile` 与 `compose.yaml` 支持直接 `docker compose up --build`：

- 端口默认只发布到宿主机 `127.0.0.1:4174:4174`。容器内服务监听 `0.0.0.0:4174` 是容器网卡需要，宿主机只暴露回环。
- 命名卷 `morrow-data` 挂载到容器 `/app/.data`，持久化默认路径 `/app/.data/morrow.sqlite`（会话、同步行程、对话历史与运行追踪）；重建容器后数据仍在，除非显式 `docker compose down -v` 或把 `MORROW_DB_PATH` 指向别处。
- 容器收到的 TCP 来源 IP 是 Docker 网桥网关（如 `172.17.0.1`）而非 `127.0.0.1`。`compose.yaml` 显式设置 `ALLOW_LAN: 'false'`（覆盖 `.env` 中可能的 `ALLOW_LAN=true`）和 `TRUST_CONTAINER_PROXY: 'true'`：仅当请求同时带有回环 `Host`（`127.0.0.1`/`localhost`/`[::1]`）、来源为 RFC1918 私网网桥地址且服务端未开启 LAN 模式时，才视为本机免口令会话。`TRUST_CONTAINER_PROXY` 在裸机/`web:start` 默认是 `false`，且在 `ALLOW_LAN=true` 时绝不豁免 `INSTANCE_CODE`。

可选运维与同步配置：

| 设置 | 用途与默认值 |
|---|---|
| `MORROW_DB_PATH` | `web:start` 默认 `.data/morrow.sqlite`；`createApp` 测试默认 `:memory:` |
| `AMAP_QPS` | 高德 HTTP 请求平滑限速（默认 `3` 次/秒），配合并发上限 3、QPS/429 与 5xx 指数退避重试 |
| `MODEL_MAX_RETRIES` | 模型 429 / 5xx 自动重试次数（默认 `2`），上游错误中的密钥会被脱敏 |
| `LOG_LEVEL` | 结构化日志级别（默认 `warn`，记录失败请求、密钥脱敏后的堆栈与慢请求；设 `silent` 关闭） |
| `MORROW_TRACE_DIR` | 可选目录，额外把每次运行的完整 Agent Trace JSON 落盘；Trace 默认也写入 SQLite |
| `MODEL_INPUT_PRICE_PER_MILLION`、`MODEL_OUTPUT_PRICE_PER_MILLION`、`MODEL_COST_CURRENCY` | 可选模型单价，用于在 Trace 与评测报告中估算 Token 成本；未设置时不编造成本 |
| `ALLOW_LAN`、`INSTANCE_CODE` | 开启局域网访问后，其他设备凭 `INSTANCE_CODE` 登录；同一 `INSTANCE_CODE` 下的电脑与手机共享服务端同步作用域。回环请求必须同时满足回环 Host 与回环来源 IP 才免填口令，错误口令有按 IP 限流防爆破 |
| `TRUST_CONTAINER_PROXY` | 默认 `false`；仅在 `docker compose`（`ALLOW_LAN=false`）下由编排文件开启，用于把容器看到的私网网桥网关来源视为本机回环访问（仍需回环 Host） |
| `PORT`、`HOST` | 网关监听端口与地址：`PORT` 默认 `4174`；`HOST` 默认 `127.0.0.1`，`ALLOW_LAN=true` 且未显式设置时默认 `0.0.0.0`。`Dockerfile` / `compose.yaml` 显式固定 `HOST=0.0.0.0`、`PORT=4174` |
| `MAP_SESSION_LIMIT` | 单会话实时地图调用上限，覆盖地点搜索、路线估计、天气与 `/_AMapService` 代理（默认 `200`，只接受 1–10000 的安全整数，否则回退 `200`） |
| `SSE_HEARTBEAT_MS` | `/api/plan-runs` SSE 心跳间隔毫秒数（默认 `15000`，运行时下限 `1000`） |
| `MORROW_DEMO_PORT` | `pnpm web:demo` 仅监听 `127.0.0.1` 的静态演示端口（默认 `4189`）；`scripts/bench-island.mjs` 临时用 `4195` 启动同一服务 |
| `MORROW_EVAL_OUT` | `pnpm web:eval:agent` 报告输出目录（默认 `eval-results`；命令行 `--out` 参数优先） |

## 局域网与 HTTPS 反向代理（安全开启 `ALLOW_LAN`）

局域网内其他设备（手机、平板、另一台电脑）默认**不能**直接免口令登录，必须满足：

1. 网关显式设置 `ALLOW_LAN=true` 与足够强度的 `INSTANCE_CODE`（`pnpm web:start` 在 `ALLOW_LAN=true` 且缺少 `INSTANCE_CODE` 时直接拒绝启动，避免裸奔）。
2. `pnpm web:start` 以 `NODE_ENV=production` 运行，会话 Cookie 带有 `HttpOnly; SameSite=Strict; Secure`。**浏览器在普通 HTTP 局域网 IP（如 `http://192.168.x.x`）下不会回传 `Secure` Cookie**，因此局域网访问必须经由 HTTPS 访问（本机回环 `http://localhost` / `http://127.0.0.1` 由浏览器视为可信上下文，免口令自动登录）。
3. 后端会话保护仍然生效：非回环来源必须校验 `INSTANCE_CODE`；连续输错会按 IP 触发限流（HTTP `429 SESSION_CODE_RATE_LIMIT`，默认窗口 600 秒、上限 8 次，可用 `SESSION_ATTEMPT_LIMIT` / `SESSION_ATTEMPT_WINDOW_MS` 调整）；所有非 GET 请求校验同源 `Origin`，除创建会话的 `POST /api/session` 外，写操作还校验 `X-CSRF-Token`。

### 推荐拓扑：本机回环监听 + 宿主机 HTTPS 反向代理

让应用仍只监听本机回环或私网接口（不要直接把 `4174` 暴露到公网；仓库自带 `compose.yaml` 固定 `127.0.0.1:4174:4174`、`ALLOW_LAN: 'false'`，适合纯单机 Docker 使用。开启多设备局域网模式建议裸机 `pnpm web:start`）：

```ini
# .env（示例，勿提交真实值）
LIVE_ENABLED=false
MORROW_MODEL_BASE_URL=
MORROW_MODEL_API_KEY=
MORROW_MODEL_ID=
AMAP_WEB_KEY=
ALLOW_LAN=true
INSTANCE_CODE=换成足够长的家庭/团队口令
ALLOWED_HOSTS=travel.example.com
# 若希望反向代理所在机器本机用 localhost 访问也共享同一 LAN 同步作用域，无需额外配置；
# 同一 INSTANCE_CODE 下的电脑与手机自动共享同步 ownerScope。
```

Nginx 反向代理示例（将 HTTPS `travel.example.com` 转发到本机 `127.0.0.1:4174`）：

```nginx
server {
    listen 443 ssl http2;
    server_name travel.example.com;

    ssl_certificate     /etc/letsencrypt/live/travel.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/travel.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:4174;
        # 关键：透传原始 Host，不要改写成 127.0.0.1 或 localhost！
        proxy_set_header Host $host;
        proxy_set_header Origin $http_origin;
        # SSE 规划流式输出必须关闭代理缓冲
        proxy_buffering off;
        proxy_read_timeout 360s;
        proxy_set_header Connection "";
        proxy_http_version 1.1;
    }
}
```

或使用 Caddy（自动签发证书）：

```caddy
travel.example.com {
    reverse_proxy 127.0.0.1:4174 {
        flush_interval -1
    }
}
```

**安全要点与常见坑：**

- **必须透传原始 `Host`**（`proxy_set_header Host $host;` 或 Caddy 默认行为），并设置 `ALLOWED_HOSTS=travel.example.com`（精确匹配逗号分隔的 Host 白名单，防止 DNS rebinding / Host 伪造）。
  - 原因一：`ALLOW_LAN=true` 且未设 `ALLOWED_HOSTS` 时，后端只允许本机回环 Host 或 RFC1918 私网 IP Host；公网域名会被 `403 HOST_NOT_ALLOWED` 拒绝。
  - 原因二：本机代理发出的 TCP 连接来源 IP 是 `127.0.0.1`。如果反代把 `Host` 改写成 `localhost` / `127.0.0.1`，后端会误判为「本机回环访问」而**跳过口令校验**！透传真实域名 `Host` 后 `isLocalHost(host)` 为 `false`，设备仍须输入 `INSTANCE_CODE`。
  - 原因三：后端同源检查要求请求 `Origin` 的 host 与 `Host` 一致。篡改 `Origin` 或 `Host` 会导致写操作 `403 ORIGIN_NOT_ALLOWED`。
- **前端「局域网会话」登录入口**：前端先调用只读的 `GET /api/session` 探测会话（响应带 `Cache-Control: no-store`，有效 Cookie 直接返回 `authenticated: true`、`csrfToken` 与 `actorId` 复用会话；未登录返回 `authenticated: false`、`requiresCode` 与 `localRequest`，**不会返回 401 也不累计口令失败次数**）。仅当 `authenticated: false` 且 `requiresCode: true` 时自动弹出「连接局域网会话」轻量弹窗，输入 `INSTANCE_CODE` 与可选 `成员标识（actorId）` 后提交 `POST /api/session` 换取会话 Cookie 与 `csrfToken`；旧的空 POST 探测依赖 401 触发弹窗并计入限流的机制已移除。也可随时在「连接设置 → 局域网 / 跨端会话」或「我的行程」菜单中切换身份。口令不会写入 `localStorage` / `sessionStorage`。未登录或会话过期时本地离线工作台仍可正常使用。
- **可选 `actorId` 身份**：留空时使用默认绑定作用域会话（按行程创建者身份读写自己的行程）；显式填 `actorId`（1–80 位字母数字/`-`/`_`）则会话绑定到固定成员，后端严格按该成员角色与 `projectForActor` 投影隔离私人字段（非创建者看不到 `booking` 与他人的 `privateNotes` / `privateChecklistItems` / `actorPreferences`）。

## 跨端同步与追踪接口

以下接口除 `GET /api/health`、`GET /api/client-config`、`GET /api/session` 与创建会话的 `POST /api/session` 外均要求有效会话 Cookie（写操作另需 `X-CSRF-Token` 与同源 `Origin`，`POST /api/session` 不需要既有 Cookie 与 `X-CSRF-Token`，但仍校验同源 `Origin` 与 JSON `Content-Type`；`/api/plan-runs/*` 豁免 JSON `Content-Type` 要求）：

- `GET /api/health`：返回 `ready`、`serverAvailable`、`liveEnabled`、`quotaConfirmed`、`modelConfigured`、`mapConfigured`、`model` 与未就绪原因 `reasons`。
- `GET /api/client-config`：返回 `{ amapJsKey, amapServiceHost: '/_AMapService' }`，未启用在线地图（`LIVE_ENABLED` / `EXISTING_QUOTA_CONFIRMED` 未同时为 true）时 `amapJsKey` 固定为 `null`，不会把服务端 `AMAP_WEB_KEY` 下发浏览器。
- `GET /api/session`：只读会话探测（`Cache-Control: no-store`），有效 Cookie 返回 `{ authenticated: true, csrfToken, actorId, defaultActor, localRequest }`；未登录或过期返回 `{ authenticated: false, requiresCode, localRequest }`，不返回 401、不递增失败计数。
- `DELETE /api/session`：在「连接设置」中退出登录，清除当前会话 Cookie 及服务端会话，保留设备上的离线行程。退出后本机回环也需手动重新登录。服务端启动时及每小时清理过期会话和超过 30 天的运行记录。
- `POST /api/session`：校验 `code`（非回环来源在 `ALLOW_LAN=true` 时必须匹配 `INSTANCE_CODE`）与可选 `actorId`（1–80 位字母数字/`-`/`_`），成功设置 HttpOnly 会话 Cookie 并返回 `{ csrfToken, actorId, defaultActor }`；错误口令按 IP 固定窗口限流（窗口自首次失败起计时，到期后重新计数；默认 600 秒内最多 8 次，可用 `SESSION_ATTEMPT_LIMIT` / `SESSION_ATTEMPT_WINDOW_MS` 调整），超限返回 `429 SESSION_CODE_RATE_LIMIT`。
- `POST /api/places/search`：鉴权 + CSRF + JSON，请求体 `{ city, query }`，需 `LIVE_ENABLED` 与 `EXISTING_QUOTA_CONFIRMED` 且配置 `AMAP_WEB_KEY`（否则 `503 MAP_UNAVAILABLE`）；命中会话 24h 缓存或经 `cachedMapCall` / `withMapSlot` 调高德，最多返回 10 条候选并写入会话候选表供路线估计引用。
- `POST /api/routes/estimate`：鉴权 + CSRF + JSON，请求体 `{ from: { id }, to: { id }, mode: 'walk' | 'transit' | 'drive', date, departureTime?, document? }`（`departureTime` 为 `HH:MM`）；可传 `document` 预热事实缓存，地点必须来自当前会话候选或预热结果，否则 `400 UNKNOWN_PLACE` / `PLACE_DATA_INCOMPLETE`；最多返回 3 条路线并写入会话路线缓存。
- `GET /api/weather?city=...`：只读会话鉴权（不要求 CSRF），响应 `Cache-Control: no-store`；未启用或缺少 `AMAP_WEB_KEY` 时仍返回 `200 { available: false, code, reason }`，不会伪造天气或抛 5xx。
- `POST /api/plan-runs`、`DELETE /api/plan-runs/:id`：创建规划运行（请求体包含 `document`、`prompt`、`mode`，可选 `conversationId` 与 `history`）并返回 SSE；`DELETE /api/plan-runs/:id` 无请求体、豁免 JSON `Content-Type` 要求，仅允许该运行所属会话调用，成功中止运行（原因 `user-cancelled`）并返回 `204`，否则返回 `404 RUN_NOT_FOUND`。
- `GET /api/sync/trips`、`GET /api/sync/trips/:id`：拉取当前同步作用域的行程。返回视图按 `@morrow/domain` 投影隔离：不包含其他成员的 `privateNotes`、`actorPreferences`、`privateChecklistItems`；非创建者看不到 `visitDetails.booking`。
- `PUT /api/sync/trips/:id`：带 `expectedRevision`（及可选 `expectedPlanningVersion`）的 CAS 乐观锁写入。除创建者保护外，非 owner 的 `editor` 不得修改 `ownerId`、`members`、`membershipVersion` 或 `core.trip.id`（违规则 `403 NOT_AUTHORIZED`）。服务端合并时只更新调用者本人的私人字段，其他成员的私人备注与票据备注不会被覆盖；版本不匹配返回 `409 STALE_REVISION` 与 `currentRevision`。
- `PATCH /api/sync/trips/:id/members/:actorId`：仅所有者可管理成员。提交 `expectedRevision` 与 `role`（`viewer`、`editor` 或移除时的 `null`）。查看者对自己的备注和私有清单逐条发送领域命令，不上传整份行程。
- `DELETE /api/sync/trips/:id`：所有者确认后按 `expectedRevision` 删除云端行程，再移除本机副本。未登录或非所有者仅移除本机副本。其他设备推送已删除的行程时保留本地副本，不自动重建或覆盖。
- `POST /api/sync/trips/:id/commands`：直接调用 `@morrow/domain` 的 `evaluateCommand` 执行命令，落实角色权限、`expectedPlanningVersion` / 实体版本 / 成员版本 CAS、`opId` 幂等回放与操作账本。
- `GET /api/sync/conversations/:id`、`PUT /api/sync/conversations/:id`：带 `version` CAS 的对话记录跨端读写；在 `ownerScope` 之外校验 trip 成员/`actorId` 访问权限，非本行程成员返回 `403 NOT_AUTHORIZED`。`/api/plan-runs` 也会自动持久化每轮问答，刷新或未传 `history` 时自动带上服务端历史。
- `GET /api/plan-runs/:id/trace`、`GET /api/agent-runs`：查看单次运行的完整 Trace（prompt、工具入参与返回、首案被拒原因、耗时、Token 与可选估算成本）或最近运行列表；同样在 `ownerScope` 之外校验对应行程的成员/`actorId` 访问权限，隐藏无权查看的运行。
- `GET /_AMapService/*`：浏览器高德同源代理，仅允许固定 10 个路径白名单，要求有效会话 Cookie（不要求 CSRF），强制注入服务端 `AMAP_WEB_KEY` / `AMAP_SECURITY_CODE` 且忽略请求传入的 `key`/`jscode`/`callback`；与其它地图接口共享 `withMapSlot` 并发 3 与 `MAP_SESSION_LIMIT` 计数，并按会话 60 秒窗口最多 60 次计数（超出返回 `429 MAP_RATE_LIMIT`）；直接 `mapFetch` 请求上游，不走 QPS 节流/缓存/重试，超时或网络错误兜底返回 `503 MAP_UPSTREAM`。
- **前端运行追踪面板**：在对话区输入框上方点击「查看运行追踪」（非静态 Demo 且会话就绪，或本次会话有浏览器直连运行记录时出现）。本机网关模式通过 `/api/agent-runs` 与 `/api/plan-runs/:id/trace` 拉取；浏览器直连模式在内存中保留本次 `runPlanner` 返回的 `trace` 与 `usage`（刷新即清空，不落盘）。时间线按工具调用折叠展示名称、耗时、入参/返回摘要、首案未通过校验的量化原因与总耗时 / Token；未配置单价时不显示编造的费用。所有展示内容在前端二次脱敏，隐藏 API Key、Cookie、CSRF、URL `key=` 参数以及 `booking`、`privateNotes`、`privateChecklistItems`、`actorPreferences`。

前端对应客户端封装在 `apps/web/src/providers/sync.ts`（会话登录封装在 `apps/web/src/providers/session.ts`，UI 在 `apps/web/src/sync/`）。非静态 Demo 且会话就绪（**不依赖模型或高德 Key**，`LIVE_ENABLED=false` 也能跨端同步）时：创建或导入行程、应用提案、手动编辑、保护设置变更、撤销、路线更新与改程确认后都会排队做非阻塞 CAS 推送，并同步维护 `morrow.syncRevisions.v1` 与本地同步基线哈希；切换行程且本地无较新未同步轮次时会从 `GET /api/sync/conversations/:id` 恢复历史对话。「我的行程」菜单支持一键「拉取并合并云端行程」：本地干净时快进更新，本地有未同步修改时保留本地并进入分歧队列，绝不静默覆盖。遇到 `409 STALE_REVISION` 内容分歧时弹出冲突处理面板，提供「采用云端版本」「保留本地版本（另存副本）」「保留本地版本（确认覆盖云端，带二次确认）」「导出本地 JSON 备份」四种明确非破坏性选项，绝不盲目重试覆盖远端或本地。`SIGINT`/`SIGTERM` 或服务关闭时会先中止进行中的规划运行、向 SSE 客户端补发取消终止帧再关闭 SQLite，避免悬挂连接。

成员身份与视图隔离规则（HTTP 层严格以调用方 `auth.session.actorId` 为准，绝不回退使用行程 `stored.actorId`）：

- 默认会话（未显式指定 `actorId`）按每次请求解析为**当前所访问行程**的创建者（不修改也不落盘 `session.actorId`，因此同一浏览器可同时拥有并同步多个各自独立 `creatorId` 的行程），实现「电脑排、手机改」无感同步；也可在 `POST /api/session` 请求体传 `actorId`（1–80 位字母数字/`-`/`_`），把该会话显式绑定为某个固定成员身份。
- 显式绑定的 `session.actorId` 必须是该行程 `members` 中的 `active` 成员才能读取或写入：非成员一律返回 `403 NOT_AUTHORIZED`（不会冒充创建者）；`viewer` 角色可被 `evaluateCommand` 拒绝公共编辑命令，但仍能写自己的私人备注（`receipt.actorId` 为 `viewer` 自身）。
- `booking` 是创建者私人字段：创建者提交时以创建者输入为准（允许删除预订）；非创建者提交的对等视图不含 `booking`，服务端既保留原预订不被误删，也会剥除伪造写入的 `booking`。

### 事实真实性边界（绝不冒认已核）

- `submit_plan` / `evaluate_candidates` 的模型 schema 不含 `costMinor`、`openingWindow`、`internalWalkMeters`（`.strict()` 直接拒绝模型自填，且不消耗提交配额）。程序只写入：高德结构化人均费用 `biz_ext.cost`（`costMinor`）、从高德营业说明 `opentime` 解析出的时段（`openingWindow`）、原文档已有的用户已核字段，或**用户在 prompt / `naturalLanguage` / `confirmedDecisions` 中明确写出的场馆事实**。用户给定事实的逐行格式：
  `室内茶室：内部步行 120 米，营业 10:00-22:00，人均 60 元`
- 高德 POI 不测量场馆内部步行距离：程序派生的 `internalWalkMeters` 一律为 `null`（类别估算仅作为工具返回中明确标注的 `estimatedInternalWalkMeters` 参考值，绝不写入 `visitDetails`），因此新增未提供场馆步行的活动会维持 `DRAFT`（`VENUE_WALK_UNKNOWN`）而非伪造 `FEASIBLE`；用户明确给出内部步行且其余事实齐备时可真实达到 `FEASIBLE`。
- 驾车（`drive`）路段的过路费按车收取，单独放在 `tollsMinor`；`fareMinor` 为 `null`，`validatePlan` 不会按人数倍乘过路费，也不会因为存在过路费就判定总车费已知（设了总预算上限时输出 `BUDGET_UNKNOWN`），同时不会因此关闭连接时刻或每日容量校验。

### CI

`.github/workflows/check.yml`（`Check Morrow`）在针对 `main` 的 `pull_request` 与手动 `workflow_dispatch` 触发，覆盖 Ubuntu / Windows 类型检查、`vitest` 与 `node --test`、`web:cases`、`web:eval`、离线 `web:eval:agent`、生产与演示构建，以及真实 Chrome 的 `Chrome desktop`、`Mobile viewport`（移动端 `390×844`）E2E 与 `/morrow-web/` Demo E2E。公开 Pages 静态演示由 `.github/workflows/pages.yml` 手动触发发布（`apps/web/dist-demo`）。

## 发布、维护与本地脚本

- `pnpm web:check`：一次执行 `pnpm web:typecheck && pnpm web:test && pnpm web:build`，与本地提交前门禁一致。
- `pnpm web:trial`：需先 `pnpm web:build`；`scripts/try-family.mjs` 以零密钥、回环监听模式在 `127.0.0.1:4188` 托管 `apps/web/dist`，供家庭试用（见 [亲自试用](../family-pilot/亲自试用.md)）。
- `node scripts/license-inventory.mjs`：扫描 `node_modules/.pnpm` 的依赖名称/版本/许可到 `outputs/web/dependency-licenses.json`，终端打印 `{ packages, unknown }`。
- `node scripts/prepare-web-release.mjs [--check]`：跨平台查找 Python 3（Windows 尝试 `py -3` / `python` / `python3`，其它系统尝试 `python3` / `python`）并调用 `scripts/release-source.py`，透传全部参数；`scripts/package-web.ps1` 是它的 PowerShell 封装。发布细节见[发布记录](release.md)。
- `node scripts/generate-pwa-icons.mjs`：从 `favicon.svg` 的山脊几何确定性重建 `apps/web/public/icons/` 的 SVG、192/512、maskable 与 Apple touch PNG 图标。

## Agent 评测（真实模型 + 冻结工具沙箱）

仓库提供覆盖公开题卡 Q1–Q6 的评测器 `services/planner-api/evals/`。工具侧全部是冻结合成沙箱（绝不调用高德，模型 fetch 也加了只允许模型端点 Origin 的网络守卫），`Q3` 在同一对话内连跑 A/B 两轮并验证撤回交通数据后不把未知当已知，`Q4–Q6` 的到站时间与余程步行直接由程序从提案计算复核，不靠模型自述。

- 离线自检（CI / `pnpm web:test` 默认执行）：`pnpm web:eval:agent`。输出明确标注「离线脚本自检（非模型能力成绩）」，验证沙箱、评分器、流式循环与 `REPAIR_ONCE` 自修复链路。
- 真实模型评测（支持 Qwen / DeepSeek / OpenAI / Gemini 等 OpenAI 兼容端点，要求支持工具调用与流式输出）：

```sh
MORROW_EVAL_MODEL=1 \
MORROW_MODEL_API_KEY=你的模型Key \
MORROW_MODEL_BASE_URL=https://你的兼容端点/v1 \
MORROW_MODEL_ID=qwen-plus \
pnpm web:eval:agent --out eval-results
```

可选 `MODEL_INPUT_PRICE_PER_MILLION`、`MODEL_OUTPUT_PRICE_PER_MILLION` 用于输出成本估算，`MORROW_EVAL_STREAM=false` 可切换非流式调用，`MORROW_EVAL_STRICT=1` 在有题目未通过时返回非零退出码。报告输出工具调用成功率、首案可行率、修复成功率、硬违例与「冒认已核」计数、Token 与耗时；只有真实模型跑出的结果才可作为模型评测证据。

## 独立联测

1. 选一个与六题不同的公共地点组合，用提供方支持的日期。一站的开放时段、最低停留和固定返程时间要有依据。记录模型 ID、日期与服务额度条件。
2. 从空会话请求初始计划；查看真实工具的来源、适用时段和未知项。行程经用户确认后，给固定预约加保护。
3. 输入一个新的时间或步行限制，核对原案是否发生冲突。记录首次拒绝、补查的路段、第二案的到达时间和用户确认。若首案已可行，按实际情况记录；不可用模拟事件冒充线上拒绝。
4. 核对未受影响的安排、累计请求次数、耗时和费用依据。仅公布可分享的摘要。没有取得初始行程、修正和确认的真实证据时，将结果保留为部分或未验证。

可配置端点表示实现兼容相应协议。每个实际模型组合的验收状态见[发布记录](release.md)。

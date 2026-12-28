# 自托管与真实调用

未配置外部服务时，可使用完整工作台给行程添加地点、编辑固定安排、导入与备份。要使用在线 Agent，需要支持结构化工具调用的兼容模型服务，以及高德 Web 服务凭据。模型名和服务地址由自托管者指定。

## 配置

复制发布包内的 `.env.example` 为根目录下的 `.env`，在自己的编辑器中填写。也可以从启动服务的进程注入变量。

| 设置 | 用途 |
|---|---|
| `MORROW_MODEL_ID` | 提供方实际支持的模型 ID，旧配置默认使用 `agnes-3.0-flash` |
| `MORROW_MODEL_BASE_URL` | 支持 Chat Completions 工具调用的服务端 API 地址 |
| `MORROW_MODEL_API_KEY` | 服务端模型凭据。既有 `AGNES_BASE_URL`、`AGNES_API_KEY` 配置仍可用 |
| `AMAP_WEB_KEY` | 高德 Web 服务端地点检索和路线查询 |
| `AMAP_JS_KEY`、`AMAP_SECURITY_CODE` | 可选的浏览器地图显示与服务端代理配置；给 JS key 设置允许的来源 |
| `LIVE_ENABLED`、`EXISTING_QUOTA_CONFIRMED` | 确认自己的服务额度后，两个开关都设为 `true` 才启用外部调用 |

运行 `pnpm web:build`、`pnpm web:start`，在本机打开 `http://127.0.0.1:4174/`。浏览器本地 IndexedDB 仍是工作台主存储；网关同时用 Node 内置 `node:sqlite` 做轻量服务端持久化（默认路径 `.data/morrow.sqlite`，可用 `MORROW_DB_PATH` 修改或设为 `:memory:` 关闭落盘），保存会话地点/路线缓存、对话历史、同步行程与 Agent Run Trace，重启进程后会话与历史可恢复。应用把必要的旅行要求和公开行程视图发给模型（不含 `booking`、`privateNotes`、`actorPreferences`），把地点及路线查询发给地图服务。请勿上传私人票据。公开 Pages 演示不需要这些配置。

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

## 跨端同步与追踪接口

以下接口均走现有会话 Cookie（写操作另需 `X-CSRF-Token` 与同源 Origin）：

- `GET /api/sync/trips`、`GET /api/sync/trips/:id`：拉取当前同步作用域的行程。返回视图按 `@morrow/domain` 投影隔离：不包含其他成员的 `privateNotes`、`actorPreferences`、`privateChecklistItems`；非创建者看不到 `visitDetails.booking`。
- `PUT /api/sync/trips/:id`：带 `expectedRevision`（及可选 `expectedPlanningVersion`）的 CAS 乐观锁写入。服务端合并时只更新调用者本人的私人字段，其他成员的私人备注与票据备注不会被覆盖；版本不匹配返回 `409 STALE_REVISION` 与 `currentRevision`。
- `POST /api/sync/trips/:id/commands`：直接调用 `@morrow/domain` 的 `evaluateCommand` 执行命令，落实角色权限、`expectedPlanningVersion` / 实体版本 / 成员版本 CAS、`opId` 幂等回放与操作账本。
- `GET /api/sync/conversations/:id`、`PUT /api/sync/conversations/:id`：带 `version` CAS 的对话记录跨端读写。`/api/plan-runs` 也会自动持久化每轮问答，刷新或未传 `history` 时自动带上服务端历史。
- `GET /api/plan-runs/:id/trace`、`GET /api/agent-runs`：查看单次运行的完整 Trace（prompt、工具入参与返回、首案被拒原因、耗时、Token 与可选估算成本）或最近运行列表。

前端对应客户端封装在 `apps/web/src/providers/sync.ts`。本机网关在线模式下，确认应用提案后会非阻塞地尝试按 CAS 推送行程，绝不覆盖远端较新版本。`SIGINT`/`SIGTERM` 或服务关闭时会先中止进行中的规划运行并关闭 SQLite，避免悬挂连接。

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

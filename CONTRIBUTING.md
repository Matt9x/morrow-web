# 贡献一个旅行冲突案例

最容易参与的方法是把一次实际遇到的误车、错过预约或步行超量，改写成一份最小案例。可以从[六题](docs/alpha/cases.md)中的任意一题开始，也可以使用[冲突案例模板](.github/ISSUE_TEMPLATE/conflict.yml)。

请给出原先的顺序、出发时区、固定与可调整的事项、后来发生的变化。写清到达时刻与进站/入园余量，以及你认可的一种或多种解法。说明最后谁还得再查哪条资料。使用公共地点或虚构的点位；照片、真实订单、家庭住址和访问凭据不随案例提交。

在 PR 中写明原行为、修正和新增回归样例。规则变更可先运行 `pnpm web:cases` 和 `pnpm web:test`。涉及网页或接口时，按 [README](README.md) 做类型检查、构建和浏览器验证。真实服务调用只在本地显式启用，CI 使用合成数据。

## 本地门禁与维护脚本

根目录 `package.json` 提供全部 `web:*` 脚本，提交前可运行总门禁：

- `pnpm web:check`：依次执行 `pnpm web:typecheck`、`pnpm web:test`、`pnpm web:build`。
- `pnpm web:typecheck`、`pnpm web:test`、`pnpm web:cases`、`pnpm web:eval`、`pnpm web:eval:agent`：类型检查（`tsconfig.web.json` 覆盖 `packages/domain/src` 与其余前端/共享包）、Vitest + `node --test`（含 `packages/domain/test/itinerary-import.test.mjs`，并加载 `scripts/no-external-network.mjs` 拦截外部网络）、六道案例、确定性评测与离线 Agent 评测自检。
- `pnpm web:build`、`pnpm web:build:demo`、`pnpm web:e2e`、`pnpm web:e2e:demo`：生产构建（`apps/web/dist`）、`/morrow-web/` 静态演示构建（`apps/web/dist-demo`）及对应 Playwright E2E。
- `pnpm web:dev`、`pnpm web:start`、`pnpm web:trial`：Vite 开发服务器、生产网关、以及需先 `pnpm web:build` 的本机家庭试用服务（`scripts/try-family.mjs`，仅监听 `127.0.0.1:4188`）。

其他维护脚本：

- `node scripts/license-inventory.mjs`：扫描 `node_modules/.pnpm` 的依赖名称/版本/许可并写入 `outputs/web/dependency-licenses.json`。
- `node scripts/prepare-web-release.mjs [--check]`（以及转发给它的 `scripts/package-web.ps1`）：跨平台查找 Python 3 并调用 `scripts/release-source.py` 校验/打包公开源码；发布流程见 [发布记录](docs/alpha/release.md)。
- `node scripts/generate-pwa-icons.mjs`：确定性重建 `apps/web/public/icons/` 下的 SVG、192/512、maskable 与 Apple touch PNG 图标。
- 新增或删除任何受版本控制的文件时，必须同步更新 `scripts/public-files.txt`，使其与 `git -c core.quotepath=false ls-files` 严格 1:1 一致；文档中新增的相对文件链接必须指向仓库内且列在 `scripts/public-files.txt` 的目标。
- 自托管与联调文档：环境变量（含 `PORT`、`HOST`、`MAP_SESSION_LIMIT`、`SSE_HEARTBEAT_MS`、`MORROW_DEMO_PORT`、`MORROW_EVAL_OUT` 等）见 [.env.example](.env.example)；HTTP 接口（含 `GET /api/session`、`GET /api/client-config`、`POST /api/places/search`、`POST /api/routes/estimate`、`DELETE /api/plan-runs/:id` 及同步/代理接口）与局域网安全要求见 [自托管指南](docs/alpha/self-host.md)。

代码采用 MIT。请为任何新增图片、样式和外部数据保留作者、来源和许可。

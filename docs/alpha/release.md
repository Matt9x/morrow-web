# Morrow Web Alpha 发布记录

当前仓库提供 Web 源码、六座城市的可编辑场景、离线演示及合成测试。参见[本地运行说明](../../README.md)和[场景构建说明](../../scripts/island/README.md)。

## GitHub Pages 静态演示

- 构建命令：`pnpm web:build:demo`（即 `pnpm --filter @morrow/web exec vite build --mode demo --base=/morrow-web/ --outDir dist-demo`），产出 `apps/web/dist-demo`，与 `pnpm web:demo` 本地演示（默认 `127.0.0.1:4189/morrow-web/`，可用 `MORROW_DEMO_PORT` 改端口）使用同一份子路径静态产物。
- 发布工作流：[.github/workflows/pages.yml](../../.github/workflows/pages.yml)。由维护者手动 `workflow_dispatch` 触发，必须填写已审查提交的完整 `candidate_sha`，且工作流第一步校验 `candidate_sha == GITHUB_SHA`。`build` job 在 `ubuntu-latest` 上依次执行 `pnpm install --frozen-lockfile`、`pnpm web:typecheck`、`pnpm web:cases`、`pnpm web:build:demo`，安装 Playwright Chrome 后运行 `pnpm web:e2e:demo --reporter=line`，再把 `apps/web/dist-demo` 上传为 Pages artifact；`deploy` job 通过 `actions/deploy-pages@v4` 部署到 `github-pages` 环境，并发组为 `morrow-pages`（不取消进行中的发布）。是否已部署及最新线上版本以 GitHub Actions 运行记录和 Pages 环境页为准，本记录不代替运行证据。
- 该静态演示是零密钥离线 PWA：不访问任何外部模型或高德服务，数据只保存在浏览器 IndexedDB；模型与高德的真实联测依赖自托管者自己的凭据，不在公开演示中运行。

## 源码发布与 Web 打包

- 源码发布校验与打包：`python3 scripts/release-source.py --check` 只校验 `scripts/public-files.txt` 白名单、文件存在于工作树、无符号链接/硬链接和私密标记（私钥、常见 token、本机绝对路径、带凭据的 URL 等），打印 `{"files": N, "treeSha256": "..."}` 而不写出任何文件；去掉 `--check` 后，在 `outputs/oss/<treeSha256>/` 生成 `source/` 目录、`manifest.json`（`format: morrow-public-source-v1`）、`morrow-web-v0.1.0-alpha.zip`（未压缩存储以保证跨平台可复现）与 `SHA256SUMS`，并在结尾再次逐字节校验。打包直接读取仓库内受版本控制的 `.env.example`，不再生成或覆盖为硬编码模板；公开包中的根 `package.json` 只保留 `web:*` 脚本并统一 `name`/`version`/`license`，`packages/domain`、`packages/protocol`、`packages/amap` 的测试脚本会因依赖未随公开包发布的同级包而被移除。
- 跨平台封装：`node scripts/prepare-web-release.mjs [--check]` 在 Windows 依次尝试 `py -3`、`python`、`python3`，在 POSIX 依次尝试 `python3`、`python`，以 `-I` 隔离模式调用同一个 `scripts/release-source.py` 并透传参数与退出码；`scripts/package-web.ps1` 只是把参数转发给 `prepare-web-release.mjs` 的 PowerShell 薄封装。
- 前端打包与自托管：`pnpm web:build` 产出 `apps/web/dist`（根路径 `/`，含 `third-party-licenses.txt`、PWA Manifest/Service Worker 与哈希资源）；`pnpm web:start` 或 Docker/Compose 运行 Fastify 网关并托管该构建。镜像构建配置见 `Dockerfile` 与 `compose.yaml`，自托管环境变量与 HTTPS/LAN 安全要求见[自行部署](self-host.md)。
- 维护脚本：`node scripts/license-inventory.mjs` 扫描 `node_modules/.pnpm` 生成 `outputs/web/dependency-licenses.json` 并打印包数与未知许可数量；`node scripts/generate-pwa-icons.mjs` 零依赖重建 `apps/web/public/icons/` 下的 SVG、192/512、maskable 与 Apple touch PNG 图标。

## 当前边界

模型与高德的真实联测结果取决于自托管者配置的 OpenAI 兼容端点（`MORROW_MODEL_BASE_URL` / `MORROW_MODEL_ID` / `MORROW_MODEL_API_KEY`）与高德凭据（`AMAP_WEB_KEY` 等），仓库不附带共享密钥、固定在线额度或已完成的线上模型成绩声明。正式版本标签与发布包是否已对外发布以仓库 Release 页面为准；如无对应运行证据，不应把本地离线评测或合成案例当作线上实测结果。请勿在公开 Issue 中附上真实行程、地址、凭据或私人票据。

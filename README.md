<p align="center">
  <img src="/logo.png" width="128" alt="NextList" />
</p>

<h1 align="center">NextList</h1>

<p align="center">
  <b>A modern, full-stack file list &amp; cloud drive manager</b><br/>
  A full-stack TypeScript fork of OpenList — a lightweight Node.js (Hono) backend<br/>
  replaces the original Go binary, so deployment is lighter and startup is faster.
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a>
</p>

---

## ✨ Why NextList

NextList mounts local folders, cloud drives and WebDAV servers into one modern web UI, with browsing, previewing, upload/download, sharing and an admin panel out of the box.

- **Full-stack TypeScript** — SolidJS frontend + Hono backend share one language and types; no Go toolchain required
- **Edge-first** — the backend relies only on Web standard APIs (`fetch` / `Web Crypto` / `ReadableStream`); the same code runs on Cloudflare Workers, Tencent EdgeOne, Alibaba ESA, Vercel, AWS Lambda and Node containers
- **60+ storage drivers** — a unified `StorageDriver` interface covers domestic & international drives, object storage, self-hosted services and code hosting
- **Zero database** — everything persists to Cloudflare KV (edge) or a JSON file (`public_data/db.json`, container)

> [!NOTE]
> NextList is a fork / re-implementation of [OpenList](https://github.com/OpenListTeam/OpenList). The frontend experience is preserved; the backend and storage-driver layer are rewritten.

---

## 🚀 Features

- **Browsing & preview** — list / grid views, search, sorting, paging, folder tree; PDF, Markdown (math / Mermaid), Monaco code, Office (docx / pptx / xlsx), image gallery, video / audio (subtitles / HLS)
- **File management** — upload, download, mkdir, rename, move, copy, batch rename, ZIP package download (streamed in the browser)
- **Sharing** — links with password / expiry, share browsing `/@s/`, direct share download `/sd/`
- **Download acceleration** — direct links, HTTP Range resume, proxy download `/d` `/p`
- **Accounts & security** — JWT auth, users, protected routes, 2FA (TOTP), audit-ready admin panel
- **Plugin system** — ZIP / URL install, visual config, OpenListNext-compatible plugin format
- **AI integration** — built-in MCP server at `/api/mcp` (Streamable HTTP + SSE)
- **WebDAV** — full RFC 4918 Class 1/2 server at `/dav`
- **Backup & restore** — JSON export / import (OpenList-compatible)

See the [documentation site](https://nextlist-web.pages.dev/) for the full feature set.

---

## 🗺️ Supported Platforms

| Platform                  | How                                       | Guide                                                                         |
| ------------------------- | ----------------------------------------- | ----------------------------------------------------------------------------- |
| **Cloudflare Workers** ⭐ | `pnpm deploy` (auto-creates KV)           | [Deploy to Cloudflare Workers](https://nextlist-web.pages.dev/deploy/workers) |
| **Tencent EdgeOne**       | Import the repo in the Makers console     | [Deploy to EdgeOne](https://nextlist-web.pages.dev/deploy/edgeone)            |
| **Alibaba Cloud ESA**     | Edge Routine + remote KV                  | [Deploy to ESA](https://nextlist-web.pages.dev/deploy/esa)                    |
| **Vercel**                | Platform import (`api/[...route].ts`)     | —                                                                             |
| **AWS Lambda**            | `pnpm sls:deploy`                         | —                                                                             |
| **Node container**        | Build + self-host via `@hono/node-server` | —                                                                             |

---

## 🚀 构建与部署命令

```bash
pnpm install                 # 安装依赖（Node ≥20.19 / pnpm 9+）
pnpm build                   # 前端 vite build + Edge 产物 scripts/build-edge.mjs
npx tsc -p tsconfig.json --noEmit   # 类型检查（= pnpm lint）
pnpm deploy                  # 一键：确保 KV/构建/部署（scripts/deploy.js）
npx wrangler deploy          # 直接部署当前 dist（本仓库生产用）
npx wrangler d1 migrations apply nextlist --remote   # 应用 D1 表结构
npx wrangler secret put JWT_SECRET                   # 登录态密钥（≥32 位）
npx wrangler r2 bucket create <bucket-name>          # 需要绑定式 R2 时
```

回归脚本：`pnpm test:store` / `test:login` / `test:189` / `test:webdav`，以及
`npx tsx --test scripts/test-{r2-binding,multipart,db-cache,oplog-paging,smallkv-d1}.mts`。

## 🧩 存储绑定：哪些必须、哪些可选

初始化向导只负责创建管理员，**数据要落盘仍然需要至少一种持久化绑定**；没有任何绑定时所有配置只存在内存里，冷启动/重新部署就回到出厂状态（这也是"刷新后配置全没了"的典型原因）。

| 绑定                      | 是否必须         | 作用                                                                                    |
| ------------------------- | ---------------- | --------------------------------------------------------------------------------------- |
| `ASSETS`                  | 必须             | 前端静态资源（`dist/`）                                                                 |
| `D1`（`env.DB`）          | 二者取一         | 主数据：设置 / 用户 / 存储 / 元数据 / 分享 / 插件，强一致                               |
| `KV`（`env.NEXTLIST_KV`） | 二者取一         | 无 D1 时作主存储（整库单键）；有 D1 时只存 JWT 密钥、登录失败计数、操作日志、注销黑名单 |
| `JWT_SECRET`（secret）    | 无 KV 时建议必须 | 登录态签名密钥；不设且无 KV 时每次冷启动随机生成，登录会被频繁踢下线                    |

- **纯 D1（推荐）**：只绑 `DB`，执行 `wrangler d1 migrations apply nextlist --remote`，再 `wrangler secret put JWT_SECRET`（≥32 位）。主配置与文件操作日志都落 D1，完全不需要 KV。
- **配置示例**：全新部署可参考 [`wrangler.example.toml`](wrangler.example.toml)（不含任何绑定，按需启用）。
- **R2 绑定式存储（可选）**：加 `[[r2_buckets]] binding = "FILE_STORE"` + 建桶，然后管理后台挂载驱动 `R2Binding`，`binding` 填同一个变量名。与 S3 驱动不同，它不需要 AccessKey/endpoint，下载由 Worker 直接流式返回（支持 Range）。
- ⚠️ **已有数据实例不要删改绑定段**：`wrangler deploy` 以配置文件为准，删掉 `[[d1_databases]]` / `[[kv_namespaces]]` 会在下次部署时解绑，worker 看不到库，表现为"数据全没了"。

## 🚀 Quick Start

Requirements: Node.js ≥ 20.19 (22 LTS recommended) and pnpm 9+.

```bash
git clone https://github.com/Mcchen1008/NextList.git
cd NextList
pnpm install
pnpm dev            # Vite + Hono dev server → http://localhost:3000
```

Deploy to Cloudflare Workers with one command:

```bash
pnpm deploy         # detects / creates NEXTLIST_KV, builds, wrangler deploy
```

Default admin account: `admin` / `admin` — **change the password immediately after the first login**.

---

## ⚙️ Environment Variables

| Variable          | Default | Description                                      |
| ----------------- | ------- | ------------------------------------------------ |
| `VITE_API_URL`    | `/api`  | Backend API base URL used by the frontend        |
| `ADMIN_USERNAME`  | `admin` | Initial admin username                           |
| `ADMIN_PASSWORD`  | `admin` | Initial admin password                           |
| `DATABASE_JSON`   | —       | Optional: inject JSON database state directly    |
| `DB_BACKEND`      | `auto`  | Storage backend: `auto` / `d1` / `kv`            |
| `DB_LAYOUT`       | `blob`  | KV layout: `blob`（单键低模式）/ `row`（行级键） |
| `DB_CACHE_TTL_MS` | `10000` | KV 低模式的进程内缓存窗口（毫秒）                |
| `AUDIT_KV`        | off     | 审计日志是否落 KV（`1` 开启，默认仅内存）        |
| `OPLOG_FLUSH_MS`  | `15000` | 文件操作日志落盘间隔（毫秒）                     |

Persistence:

- **KV 低模式（默认 `DB_LAYOUT=blob`）**：整库仍是单键 `nextlist_config`，一次读/一次写各计一次配额；配 10s 进程内缓存 + 内容去重，连续的后台操作不再重复读写（实测 100 次读取 + 10 次保存 = 3 读 / 10 写）。
- **KV 行级（`DB_LAYOUT=row`）**：`nl:meta` / `nl:idx:*` / `nl:r:*` 每实体一键，单次改动只重写变更实体，但读次数高一个量级（同一场景 313 读 / 172 写）。
- **D1（绑定后自动优先）**：按实体存表（`migrations/0001_init.sql`），差量写 + `batch` 事务。
- 两种布局与 D1 之间会自动迁移：首次读取整键/行级/表级任一形态都能接管，不会丢配置。

See [Environment Variables & Bindings](https://nextlist-web.pages.dev/deploy/env) for the complete list.

---

## 🔄 Sync a Fork with Upstream

This repo ships a **Sync with Upstream** workflow ([.github/workflows/sync_upstream.yml](.github/workflows/sync_upstream.yml)). After forking, run it from the **Actions** tab to merge the latest upstream code into your fork (`method`: `merge` or `rebase`). Resolve conflicts manually if the workflow fails.

---

## 📚 Documentation

Full documentation lives at **[nextlist-web.pages.dev](https://nextlist-web.pages.dev/)**:

- [Quick Start](https://nextlist-web.pages.dev/guide/quick-start)
- [Deploy to Cloudflare Workers / EdgeOne / ESA](https://nextlist-web.pages.dev/deploy/workers)
- [Add Storage (driver credentials)](https://nextlist-web.pages.dev/storage/)
- [REST API Reference](https://nextlist-web.pages.dev/advanced/api) · [MCP Integration](https://nextlist-web.pages.dev/advanced/mcp)
- [FAQ](https://nextlist-web.pages.dev/faq) · [OpenList Compatibility](https://nextlist-web.pages.dev/advanced/compat)

---

## 🤝 Related Projects

| Project          | Description                                                               | Link                                             |
| ---------------- | ------------------------------------------------------------------------- | ------------------------------------------------ |
| **OpenListNext** | JS/TS upstream kernel (Serverless rewrite of OpenList), plugin-compatible | <https://github.com/Polonium-salts/openlistnext> |
| **OpenList**     | Upstream original (Go backend)                                            | <https://github.com/OpenListTeam/OpenList>       |
| **AList**        | Predecessor of OpenList                                                   | <https://github.com/alist-org/alist>             |
| **OpenList API** | Token helper service for some drivers                                     | <https://api.oplist.org/>                        |

---

## 📄 License & Compliance

本项目以 **[GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE)** 发布。

- **上游归属**：后端、存储驱动与界面源自 OpenList / AList / OpenListNext（同为 AGPL-3.0），详见 [NOTICE.md](NOTICE.md)。
- **AGPL-3.0 §13（网络服务）**：若你以网络服务形式对外提供本程序的修改版本，须向该服务的用户提供对应源码。仓库页脚已链接到源码地址；部署修改版时请把该链接改成你自己公开的仓库。
- 第三方依赖的许可证遵循上游项目的方式，随各自 npm 包分发（`package.json` / `pnpm-lock.yaml`）。

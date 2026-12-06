# Contributing

## Setup your machine

NextList 是 TypeScript 全栈项目（SolidJS 前端 + Hono 后端）。

Prerequisites:

- [git](https://git-scm.com)
- [Node.js](https://nodejs.org/) ≥ 20.19（推荐 22 LTS）
- [pnpm](https://pnpm.io/) 9+

## Cloning a fork

```shell
git clone https://github.com/<your-username>/NextList.git
cd NextList
pnpm install
```

## Development

```shell
pnpm dev          # Vite + Hono dev server → http://localhost:3000
pnpm lint         # tsc --noEmit
pnpm format       # prettier
```

Backend lives in `src/backend/`（`server/` 路由、`internal/` 业务、`drivers/` 存储驱动），
frontend lives in `src/pages/`、`src/components/`、`src/store/`、`src/utils/`。

## Tests

```shell
pnpm test:store      # 存储后端（D1 / KV 行级 / 单键低模式）
pnpm test:login      # 登录防爆破
pnpm test:189        # 天翼云盘驱动
pnpm test:webdav     # WebDAV 服务端 e2e
```

## Pull requests

- 一个 PR 只做一件可独立验证的事，提交信息使用 Conventional Commits（`feat:` / `fix:` / `docs:` …）。
- 改动存储层、认证、权限、WebDAV、分享等不变量相关的代码，请附回归用例或说明为何不适用。
- 不要提交构建产物（`dist/`、`cloud-functions/[[default]].js` 由构建生成）、日志与含密钥的 `.env`。

## 许可

提交即表示你同意以本项目的 AGPL-3.0 许可（见 [LICENSE](LICENSE)）发布你的贡献；
来自上游项目的移植代码请保留原文件头的来源说明。

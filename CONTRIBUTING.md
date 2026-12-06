---

# 贡献指南 (Contributing)

## 环境准备 (Setup your machine)

NextList 是一个 TypeScript 全栈项目（SolidJS 前端 + Hono 后端）。

**前置要求：**

- [git](https://git-scm.com)
- [Node.js](https://nodejs.org/) ≥ 20.19（推荐 22 LTS）
- [pnpm](https://pnpm.io/) 9+

## 克隆分支 (Cloning a fork)

```shell
git clone https://github.com/<your-username>/NextList.git
cd NextList
pnpm install
```

## 本地开发 (Development)

```shell
pnpm dev          # 启动 Vite + Hono 开发服务器 → http://localhost:3000
pnpm lint         # 运行类型检查 (tsc --noEmit)
pnpm format       # 运行代码格式化 (prettier)
```

**目录结构：**
- 后端位于 `src/backend/`（`server/` 处理路由、`internal/` 处理业务逻辑、`drivers/` 处理存储驱动）。
- 前端位于 `src/pages/`、`src/components/`、`src/store/`、`src/utils/`。

## 测试 (Tests)

```shell
pnpm test:store      # 测试存储后端（D1 / KV 行级 / 单键低模式）
pnpm test:login      # 测试登录防爆破
pnpm test:189        # 测试天翼云盘驱动
pnpm test:webdav     # 测试 WebDAV 服务端 e2e
```

## 提交 PR (Pull requests)

- **保持原子性**：一个 PR 只做一件可独立验证的事。提交信息请使用 Conventional Commits 规范（如 `feat:` / `fix:` / `docs:` 等）。
- **附带测试**：修改涉及存储层、认证、权限、WebDAV、分享等核心不变量的代码时，请附带回归测试用例，或在 PR 中说明为何不需要测试。
- **保持干净**：不要提交构建产物（`dist/`、`cloud-functions/[[default]].js` 由构建自动生成）、日志文件以及包含敏感密钥的 `.env`。

## 许可 (License)

提交代码即表示你同意以本项目的 **AGPL-3.0** 许可（见 [LICENSE](LICENSE)）发布你的贡献。
*注：如果代码是从上游项目移植而来，请务必保留原文件头部的来源说明。*

---
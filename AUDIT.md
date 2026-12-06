# 全量审查与重构记录

审查对象：`/home/lyxy/pi/NextList` @ `main`（本文件提交时的 HEAD）
审查方式：静态调用链排查 + 机器扫描（未引用导出、重复实现、i18n key 覆盖）+ 回归脚本验证
原则：**一次只做一个可独立验证的原子单元**，每个单元都必须保持「接口兼容 + 现有功能完整」，全绿后才进入下一个单元。

---

## 一、系统结构（现状）

### 1. 运行时与入口

| 入口 | 文件 | 说明 |
| --- | --- | --- |
| 通用应用 | `src/backend/index.ts` | Hono app；`setEnvCtx` 注入绑定上下文；`/api` `setupRouter`；根级 `/d` `/sd` `/p` `/dav`；静态资产 + SPA fallback + `customize_head/body` 注入 |
| Cloudflare Workers | `src/backend/worker.ts` + `wrangler.toml` | `main` 指向 worker；`[assets] run_worker_first` 让 HTML 入口进 Worker |
| EdgeOne Makers | `api/_makers.ts` + `cloud-functions/[[default]].js` | 构建期内联 index.html（`setSpaFallbackHtml`） |
| Vercel | `api/[...route].ts` | 捕获 `/api/*` 与 WebDAV 方法 |
| AWS Lambda | `handler.ts` + `serverless.yml` | `hono/aws-lambda` |
| 本地开发 | `vite.config.ts` | `@hono/vite-dev-server`，仅 `/api /d /sd /p /dav` 走后端 |

### 2. 后端分层（重构后的目标形态）

```
server/*.ts        路由层：只做参数解析 → 调用 internal/op → 返回统一 {code,message,data}
internal/op/*.ts   领域操作：storage / health / search / share / sshkey
internal/model/*   数据层：db.ts（主配置 + 缓存 + 迁移）、kv.ts（小键统一入口）、oplog.ts
internal/store/*   持久化后端：d1.ts / kv.ts（行级）/ blob.ts（单键低模式）/ schema.ts
internal/driver/   驱动契约（StorageDriver）与排序
drivers/<name>/    各家云盘实现 + meta.ts 表单定义
pkg/*              无状态工具：crypto / password / totp / permission / http / xml / stream / errs
compat/openlist.ts 与 Go 版 OpenList 的备份/字段双向兼容层
```

### 3. 数据流（一次写操作）

```
请求 → server/router → 路由 handler
      → getDb(env)               # D1: SELECT rev；KV: 10s TTL 缓存；命中则不读
      → 修改内存对象（db.storages / db.settings …）
      → saveDb(db, env)          # 与上次落盘快照做实体差量
      → store 后端写             # D1: batch 事务；KV blob: 单键（内容相同则跳过）；KV row: 行键
      → 返回 {code:200}
```

读：`getDb` 命中 revision → 直接返回进程内对象；revision 变化才重新装配（D1 6 条 SELECT / KV 1+6+N 键）。

### 4. 关键不变量（重构不得破坏）

1. `db` 对象形状固定：`settings/users/storages/metas/shares/plugins` + 标量 `install_completed` 等（未知顶层键进 extras）。
2. `/api/compat/export|import` 的备份格式与 OpenList 互导不变。
3. 认证与权限：JWT（`role==2` 才进 `/api/admin`）、WebDAV 权限位 8/9、guest 关闭时未登录一律跳登录。
4. 首次初始化：`/api/install/status` 与 `complete` 的判定条件（管理员默认口令 / `install_completed`）不得放宽。
5. 未配置持久化绑定时不得静默写入（内存模式必须显式暴露）。
6. 读写失败不得用默认值覆盖真实数据（`saveDb` 在读失败且无快照时拒绝写入）。

---

## 二、已完成的重构单元（Stage 1）

### 单元 1：小键 KV 访问统一（消除 4 套重复实现）

- 新增 `src/backend/internal/model/kv.ts`：`kvGetText / kvGetJson / kvPutText / kvPutJson / kvRemove / kvAvailable`，内部只依赖 `store/kv.ts` 的三模式（blob / binding / REST）实现。
- 改造调用方：
  - `server/middlewares.ts`：JWT 密钥读写、注销黑名单加载/追加（-4 处手写分支）
  - `server/auth.ts`：登录失败计数读取/持久化/清除（-3 处）
  - `internal/model/oplog.ts`：操作日志加载/落盘（-2 处）
- 效果：blob/binding/REST 三种模式的分支从 4 份收敛为 1 份；以后再修 KV 兼容问题只改一处。

### 单元 2：删除确认无引用的死代码

| 文件 | 行数 | 判定依据 |
| --- | --- | --- |
| `src/backend/pkg/cron.ts` | 43 | 全仓库 0 引用（Serverless 无常驻定时任务） |
| `src/backend/pkg/sign.ts` | 189 | 下载签名策略从未接入 `raw.ts`（0 引用） |
| `src/backend/internal/model/audit.ts` | 283 | 仅被未挂载的 `auditMiddleware` 引用；审计能力由 `pkg/audit.ts` 承担 |
| `server/middlewares.ts` 的 `auditMiddleware` | 48 | 未在任何 router 挂载 |
| `server/middlewares.ts` 的 `csrfProtection` | 70 | 与 `pkg/csrf.ts` 同名实现重复，且未挂载 |
| `internal/model/db.ts` 的 `getUsers/getStorages/getMetas/getPlugins` | 16 | 0 引用（调用方直接用 `getDb()`） |

### 单元 3：（前序已做，此处归档）重复写入与重复设置键

- 健康检查探测与首次保存合并为单次写（`op/health.ts` 的 `persist` 参数）。
- `defaultDb` 中 `customize_head` / `customize_body` 的重复键删除。
- `logs` 命名空间补齐（此前 26 处 `t("logs.*")` 无对应语言文件）。

### 验证（Stage 1）

```
npx tsc -p tsconfig.json --noEmit        # 通过
scripts/test-store.mts                    # 14/14
scripts/test-login-lock.mts               # 3/3
src/backend/drivers/189/util.test.ts      # 20/20
scripts/test-oplog.mts                    # PASSED
scripts/test-compat-convert.mts           # 115/115
pnpm build                                # 通过
```

---

## 三、待做阶段（需逐阶段独立验证）

### Stage 2：路由与权限统一（影响面：`server/*.ts`）

现状问题：
- `/api/share/*` 路由没有鉴权中间件（列表/创建/修改分享仅靠前端隐藏）；
- `/api/fs/*` 的权限位校验散落在各 handler 内，写法不一致（部分用 `userCan`，部分直接比较 role）；
- `/api/me` 同时有 `app.route("/me", meRouter)` 与 `app.get("/me")` 两处挂载。

方案：抽出 `requirePermission(bit)` 中间件 + `defineRoute` 包装（统一参数校验、错误码、oplog 记录），逐个路由迁移；不改 URL 与响应体。
验证：为每个写接口补 401/403/200 三态用例（`scripts/test-permissions.mts`）。

### Stage 3：审计与日志合并（影响面：`pkg/audit.ts`、`internal/model/oplog.ts`、`server/auth.ts`）

现状：文件操作走 oplog（KV 键，15s 批量），登录事件走 `pkg/audit`（内存 + 可选 KV），两套语义、两套查询入口。
方案：单一日志层 `internal/model/journal.ts`（分类：file/auth/admin），统一存储后端（D1 表 / KV 键），保留 oplog 现有查询 API。
验证：`/admin/oplog/*` 行为不变 + 新增分类过滤用例。

### Stage 4：存储后端收敛（影响面：`internal/model/store/*`、`db.ts`）

现状：blob / row / d1 三布局共存，row 布局读取成本高，实际只在显式 `DB_LAYOUT=row` 时启用。
方案：保留 blob 与 d1 为**受支持**布局；row 标记 experimental 并写入 README 说明；`store/index.ts` 增 `layoutTag` 类型化（去掉 `as any`）。
验证：test-store 现有 14 例 + 新增 no-op/失败注入用例。

### Stage 5：前端契约与 i18n 一致性（影响面：`src/pages/**`、`src/lang/**`）

现状：`t()` 的 key 无静态校验（`logs` 缺命名空间就是这么漏的）；`store/obj` 与 `hooks/usePath` 双向耦合。
方案：
1. 新增 `scripts/check-i18n.mts`：扫描 `t("ns.key")` 与 `entry.ts` 合并结果比对，CI/提交前运行；
2. `usePath` 只暴露 fetch 语义，写状态的动作收敛到 `store/obj` 的 setter；
3. 管理页设置字段的 `help` 文案（现为英文）纳入 i18n。
验证：check-i18n 0 缺失 + 手动回归 首页/管理页 6 个关键路径。

### Stage 6：驱动层边界（影响面：`drivers/**`、`internal/op/storage.ts`）

- `proton_drive` 仅有骨架（未注册），要么补齐要么删除；
- S3/WebDAV 同时存在「存储驱动」与「协议服务端」，需在 README 明确两者职责，避免二次实现；
- 驱动注册表 `drivers/registry.ts` 与 `admin.ts` 内置 `driverConfigs` 存在两份表单定义，需合并为 meta 单一来源。

---

## 四、风险与回滚

| 风险 | 缓解 |
| --- | --- |
| 存储层改动导致线上数据不可读 | 每个阶段都保留 `DB_LAYOUT` / `DB_BACKEND` 开关，可回退到上一布局；迁移均为幂等 upsert |
| 权限收紧导致现有用户被拒 | Stage 2 只收紧"当前无鉴权"的写接口，读接口保持；先在本地跑 401/403 用例 |
| 日志层合并丢历史 | oplog 的 KV 键名与响应结构不变，历史数据不迁移 |
| 前端 i18n 改动导致文案缺失 | 用 check-i18n 脚本卡口，缺 key 直接失败 |

回滚单位：每个 Stage 一个提交；回滚命令 `git revert <commit>`（不涉及数据格式变更的 Stage 可安全回滚，涉及库结构的只允许 forward-fix）。


---

## 五、已修复的缺陷（按发现顺序）

### 1. 登录：口令设置与校验的契约不一致（根因）

**症状**：刚设置好的密码，登录提示密码错误；与重试次数/IP 无关；此前几次"修复"后仍复现。

**根因**：`pkg/password.ts` 用 `isHex64()` 猜输入形态（明文 or 前端静态哈希），任何"看起来像哈希"的输入都会被当成哈希；而登录成功后的迁移 `finalizeLoginSuccess` 无条件把收到的凭证再哈希一次。两者叠加导致：

- 历史单层记录（`salt` 为空、`password = staticHash(pwd)`）通过 `/auth/login/hash` 登录：第一次能过，迁移时把**静态哈希当明文**再哈希 → 记录变成"哈希的哈希" → 之后永久 401；
- 备份导入（`compat.ts` / `install.ts`）把备份里**已经是哈希**的 `password` 交给 `setUserPassword` 再哈希 → 导入用户从来无法用原密码登录；
- `usersFromOpenList` / `usersToOpenList` 丢掉了 `salt` 字段，导入后无法还原两层格式。

**修改点**：

| 位置 | 改动 |
| --- | --- |
| `pkg/password.ts` | 新增 `CredentialKind = "plain" \| "static"`，`expectedPasswordHash()`；`verifyUserPassword(credential, user, kind)` 的 kind 变为**必填**，删除猜测逻辑；新增 `applyImportedPassword()`（保留上游 password+salt，不重复哈希） |
| `server/auth.ts` | `handleLogin(c, credential, kind)`；`/auth/login` 传 `plain`、`/auth/login/hash` 传 `static`；`finalizeLoginSuccess` 只在 `kind === "plain"` 且无 salt 时迁移；`validateUserPassword` 增加 kind 参数（WebDAV Basic 明文） |
| `server/user.ts` | `update_pwd` 的旧口令校验显式 `plain` |
| `server/install.ts` | `isAdminPasswordDefault` 显式 `plain`；备份导入改用 `applyImportedPassword` |
| `server/compat.ts` | 同上；`compat/openlist.ts` 双向保留 `salt` |

**验证**：`scripts/test-login-password.mts` 7 例（设置后明文/哈希各登录两次、历史单层静态登录不改写记录、历史单层明文登录正确升级、导入哈希可登录、64 位 hex 明文不被误判、连续失败后正确口令仍可登录、kind 契约不串味）。

### 2. 登录锁把管理员锁死

锁只影响"错误口令"的响应码（401 → 429），正确口令一律放行；全局锁上限 1 小时。

### 3. 纯 D1 下小键无处存

`internal/model/kv.ts` 增加 D1 回退（`nl_kv` 表，带 `exp`），JWT 密钥/登录失败计数/注销黑名单不再依赖 KV。

### 4. 自定义头部/脚本不生效

Cloudflare Assets 在 Worker 之前直出 `index.html`，服务端注入从未执行；改用 `assets.run_worker_first`。

---

## 六、文档清单（清理后）

| 文档 | 用途 |
| --- | --- |
| `README.md` / `README.zh-CN.md` | 项目说明、部署、绑定要求 |
| `AUDIT.md` | 本文件：结构、数据流、不变量、分阶段重构与缺陷记录 |
| `NOTICE.md` | 上游归属与 AGPL-3.0 §13 源码义务 |
| `CONTRIBUTING.md` / `SECURITY.md` / `CODE_OF_CONDUCT.md` | 与上游同名的社区文件 |
| `.github/PULL_REQUEST_TEMPLATE.md` | PR 规范（Conventional Commits） |
| `plugins_src/oplist-plugin-live2d/README.md` | 示例插件说明 |

已删除：`PROGRESS.md`（内容已被 README + AUDIT 覆盖，且长期与代码脱节）、`.github/ISSUE_TEMPLATE/do-not-submit-any-issue-here.md`（指向上游仓库的占位模板）。


---

## 七、当前状态（本文件更新时的仓库实况）

### 运行时与绑定

| 项 | 现状 |
| --- | --- |
| 部署目标 | Cloudflare Workers（`wrangler.toml`）；Vercel / EdgeOne / Lambda 入口保留但非当前运行路径 |
| 持久化 | **纯 D1**：主配置（`nl_meta` + 6 张实体表）、小键（`nl_kv`）、文件操作日志（`nl_oplogs`） |
| KV | 未绑定；代码在无 KV 时自动落 D1（`internal/model/kv.ts`），不再需要 KV |
| R2 | 绑定式驱动 `R2Binding`（`env.FILE_STORE`），下载由 Worker 直出（支持 Range） |
| 密钥 | `JWT_SECRET`（secret，≥32 位）；`ADMIN_PASSWORD` 明文变量已移除 |
| 静态资产 | `[assets] run_worker_first = ["/", "/index.html", "/*.html"]`，HTML 走 Worker 以便注入自定义头部/脚本 |

### 代码现状要点

- 读路径：`getDb()` 请求级 rev 记忆（`AsyncLocalStorage`）+ 模块级快照；settings 走内存索引（`getSettingsView()`）。
- 存储层：挂载点根目录在 `op/storage.getItem()` 统一按目录返回，无目录对象的驱动（R2/S3/Azure/USS）不再抛 `object not found`。
- 探测：`op/health` TTL 60s + 并发 4 + `scheduleStorageHealthCheck` 异步回填。
- 日志：`oplog` 落 D1（`nl_oplogs`），SQL 分页 + 聚合统计；`pkg/audit` 只记录认证事件。
- 上传：`/fs/multipart/*`（会话 Map、单片 8MB 上限 25MB、并发 3 的浏览器分片器）。
- 公共接口：`/api/public/bootstrap`（settings + guest + install 状态）；`/api/public/settings` 白名单 31 键。
- i18n：`scripts/check-i18n.mts` 为卡口，当前 0 缺失。
- 驱动：`/admin/driver/list` 只返回 `{name,label}`，表单走 `/admin/driver/info`；中文名集中在各驱动 `meta.ts` 的 `label`。

### 本文档历史章节的定位

第一～六章保留的是重构过程的记录（含已删除文件的清单与当时的判断），**不代表当前代码**：
`pkg/cron.ts`、`pkg/sign.ts`、`internal/model/audit.ts`、`PROGRESS.md` 等都已在过程中删除；
Stage 2–6 中的 #11–#15 已落地，其余（如安装页渲染导入日志）仍为待办。

# 安全政策

## 支持的版本

只有最新发布版本会接收安全补丁。请始终确保你的部署处于最新状态。

| 版本 | 是否支持 |
| --- | --- |
| 最新发布版 | :white_check_mark: |
| 旧版本 | :x: |

## 漏洞报告

**请务必不要通过公开的 GitHub Issues 报告安全漏洞。**

如果你在 NextList 中发现了安全漏洞，请通过以下方式之一进行私下报告：

- **GitHub 私有安全公告**（首选）：打开本仓库的 _Security → Advisories → New draft security advisory_。
- 在项目的讨论区或联系渠道中私下联系项目维护者。

请在报告中尽可能包含以下信息：

- 漏洞描述及其潜在影响。
- 受影响的版本和部署平台（Cloudflare Workers / EdgeOne / ESA / Vercel / Lambda / Node）。
- 详细的复现步骤。
- 概念验证（PoC）代码或截图（如适用）。
- 建议的缓解措施或修复方案（可选，但非常感激）。

## 用户安全最佳实践

- **立即修改默认管理员凭证**；在实例初始化完成后，请从 `wrangler.toml` 中删除 `ADMIN_PASSWORD`。
- **设置强随机的 `JWT_SECRET`**（至少 32 位随机字符）作为 Worker 环境变量（Secret），切勿留空。
- **仅通过 HTTPS 提供服务**；在条件允许的情况下，开启平台的 WAF 或速率限制（Rate Limiting）。
- **保持存储绑定私有**（KV / D1）；切勿将命名空间 ID（namespace IDs）与 Token 一同提交到代码库。
- **上传前检查**：在任何地方上传 `public_data/` 和备份文件之前，请务必进行安全审查。
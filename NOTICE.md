# NOTICE — 版权与许可

本项目遵循上游官方许可：**GNU Affero 通用公共许可证第 3 版（AGPL-3.0）**，全文见 [LICENSE](LICENSE)。

## 上游项目与版权

本项目的后端、存储驱动与前端界面源自下列 AGPL-3.0 项目，原始版权归各自作者与贡献者所有：

- **OpenList** — https://github.com/OpenListTeam/OpenList（本项目的上游基准：驱动、协议语义、备份格式）
- **AList** — https://github.com/alist-org/alist（OpenList 的前身：密码哈希、权限位、界面设计）
- **OpenListNext** — https://github.com/Polonium-salts/openlistnext（JS/TS 内核，本仓库在其基础上分叉）

驱动目录中标注 `Ported from` / `Re-ported from` 的文件均为上述项目的移植版本，遵循同一许可。

## 修改与源码提供（AGPL-3.0 §13）

本仓库相对上游的全部修改都以源码形式公开在本仓库（含 git 历史）。若你以网络服务形式对外提供本程序的修改版本，必须让该服务的用户能够获取对应源码：

- 仓库页脚固定链接到源码地址（`src/pages/home/Footer.tsx`）；
- 部署修改版时，请把该链接改成你自己公开的源码仓库。

## 与上游的文件对齐

本项目的许可文件与社区文件与上游 OpenList 保持一致：

| 文件                 | 说明                                                             |
| -------------------- | ---------------------------------------------------------------- |
| `LICENSE`            | GNU AGPL-3.0，与上游 `OpenListTeam/OpenList` 的 LICENSE 字节一致 |
| `NOTICE.md`          | 本项目新增：上游版权归属、修改声明与 AGPL-3.0 §13 源码义务       |
| `CONTRIBUTING.md`    | 与上游同名文件对应，内容改为本项目的 TS 技术栈                   |
| `SECURITY.md`        | 与上游同名文件对应，报告渠道改为本仓库                           |
| `CODE_OF_CONDUCT.md` | 采用上游同一份 Contributor Covenant                              |

第三方依赖的许可证随各自 npm 包分发（`package.json` / `pnpm-lock.yaml` 与包内 LICENSE 文件），与上游的处理方式相同。构建产物中随包分发的字体为 SIL OFL 1.1 的思源黑体，许可证全文见 `src/components/artplayer-plugin-ass/fonts/OFL-1.1.txt`。

## 名称与商标

「OpenList」「AList」等名称/商标归各自权利人所有；本项目以 NextList 名义发布，不代表上游官方立场。

---
name: takepill-build-db
description: 处理 TakePill 首次打开初始化（检查依赖、构建本地安全引擎、建立 家庭药箱/ 初始文件、校验工坊）、排查药库故障，以及在用户明确同意后协助从官方上游下载 DDInter 2.0 与 iDISK 2.0 原始 CSV 并在本机重建只读药库。
---

# TakePill 工坊初始化、本地药库构建与许可边界

## 一、首次打开初始化（用户说“初始化并开始查药”）

按顺序检查，绝不覆盖用户已有的个人文件：

1. **检查依赖与后台引擎**：
   - 检查本目录是否已有 `node_modules/` 与 `apps/mcp-server/dist/tool.mjs`。
   - 若缺失依赖或未构建，先向用户简短说明将执行本地安装/构建（仅在本文件夹内），获同意后运行 `pnpm install`（若缺依赖）与 `pnpm run build:engine`。
2. **准备 `家庭药箱/` 空白起步文件（绝不覆盖已有文件）**：
   - 确保 `家庭药箱/`、`家庭药箱/随手记/`、`家庭药箱/体检报告/`、`家庭药箱/就医一页纸/` 存在。
   - 若 `家庭药箱/随手记.md` 不存在，从 `初始模板/随手记.md` 复制一份；若已存在，**绝对不要改写**。
   - 若 `家庭药箱/全家药箱总览.md` 不存在，从 `初始模板/全家药箱总览.md` 复制一份；若已存在，**绝对不要覆盖**。
3. **运行自检与药库状态核验**：
   - 运行 `node scripts/check-workshop.mjs` 确认入口、路由、技能与 `.gitignore` 隐私保护完整。
   - 运行 `node scripts/takepill-tool.mjs takepill_status` 确认 `database.status === "ready"`。
4. **用大白话汇报结果**：告知用户初始化已完成（或哪一步需要补充），自然给出下一步选项（比如先跑一个感冒药叠加演示、建第一位家人档案，或直接发药盒照片）。

## 二、官方上游与许可红线

- **DDInter 2.0**（`https://ddinter2.scbdd.com/`，条款见 `https://ddinter2.scbdd.com/terms/`）：按 CC BY-NC-SA 4.0（署名－非商业－相同方式共享）使用，仅限非商业用途；再分发须保留来源、署名、许可链接与修改说明，并对改编的 DDInter 数据采用相同许可。
- **iDISK 2.0**（`https://github.com/houyurain/iDISK2.0`）：上游仓库标为 Apache 2.0，但该协议不自动覆盖其汇集的第三方数据（NIH DSLD、加拿大 LNHPD、MSKCC 等；其中 `dsi_d.csv` 的相互作用说明含 MSKCC 受版权保护的正文）。在未逐项核清原始条款前，**不得由项目随包分发，也不得视为可自由再分发**；本机自建后**仅限用户自行核对条款并用于个人本机**，禁止公开上传、转发或商用。
- **不替用户作法律背书**：本技能只提供官方上游入口与本机构建步骤，不保证特定个人使用方式在所有法域均无限制；是否符合上游条款须由用户自行核对并决定。
- **绝不把药库或原始 CSV 放进 `家庭药箱/` 或 `apps/mcp-server/dist/`**：`apps/mcp-server/dist/` 与 `家庭药箱/` 默认不包含 `takepill.db*` 或原始 CSV。

## 三、按需协助用户下载并接入 iDISK 2.0（仅限本机自用）

当用户说“帮我下载 iDISK 补充剂数据”“补齐保健品/红曲米数据”或药库缺少 iDISK 时，严格按以下步骤执行：

1. **先核对现状**：
   - 先调 `takepill_status` 查看当前 `dbPath` 与药库版本/覆盖情况。
   - **免重下 DDInter**：仓库自带已校验的纯 DDInter 2.0 公共库（`packages/core/assets/takepill.db.gz`）；`pnpm run db:add-idisk` 只需下载 2 份 iDISK CSV 即可增量合入本机 `takepill.local.*`，无需 8 份 DDInter 原始 CSV。
2. **先提示条款并等用户明确同意（严禁跳过）**：
   - 用大白话向用户说明：
     - iDISK 2.0 上游地址：`https://github.com/houyurain/iDISK2.0`（所需文件为 `DSI.csv` 与 `dsi_d.csv`，**不要**下载体积过大的 `DSP.csv`）。
     - 其中包含 MSKCC 等第三方受版权保护的说明文字，项目不替用户打包分发，也不能替用户作法律背书。
     - 拼出来的 `takepill.local.*` 混合药库已被 `.gitignore` 保护，**只能留在用户自己电脑上使用**，切勿上传到公开 GitHub 或打包发给别人。
   - **停下来等待用户本轮明确回复“同意”**。未获明确同意前，**严禁**发起下载或写入 `fixtures/`。
3. **获同意后一键下载并增量合入**：
   - 首选在项目根目录运行一键命令（交互式确认可去掉 `--yes`）：
     ```bash
     pnpm run db:add-idisk
     ```
     脚本会自动从官方 Google Drive 目录下载 `DSI.csv` 与 `dsi_d.csv`、校验 CSV 表头、调用 `upgrade:idisk` 合入 `packages/core/assets/takepill.local.{db,db.gz,manifest.json}` 并同步各端已有资源目录。若需撤销并恢复公共 DDInter 2.0 库，运行 `pnpm run db:remove-idisk`。
   - **严禁绕过任何条款确认弹窗、登录、权限限制或验证码**。若网络受限导致自动下载失败，脚本会打印官方目录链接与存放路径，请用户手动放入：
     - `fixtures/idisk/DSI.csv`
     - `fixtures/idisk/dsi_d.csv`
     后重跑 `pnpm run db:add-idisk`（自动复用本地文件并完成校验合入）。
4. **校验状态并汇报**：
   - 确认 `fixtures/idisk/` 与 `packages/core/assets/takepill.local.*` 未被 Git 跟踪。
   - 最后运行 `node scripts/takepill-tool.mjs takepill_status` 确认 `status: "ready"`、新版本号与 iDISK 来源已生效。
   - 如确需从全部 10 份原始 CSV 全量重打隔离库，仍可使用 `pnpm --filter @takepill/build-db run build <隔离输出路径>` 与 `verify`。

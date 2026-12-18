---
name: takepill-build-db
description: 引导用户在本机按需从上游获取 DDInter 2.0 与 iDISK 2.0 原始 CSV（含条款告知与明确同意流程），构建、验证、更新与排查 TakePill 只读药库（takepill.db / takepill.db.gz / takepill.manifest.json），并说明如何在升级后更新专用工作区的药库路径。
---

# TakePill 本地药库构建与许可边界

## 官方上游与许可红线

- **DDInter 2.0**（`https://ddinter2.scbdd.com/`，条款见 `https://ddinter2.scbdd.com/terms/`）：按 CC BY-NC-SA 4.0（署名－非商业－相同方式共享）使用，仅限非商业用途；再分发须保留来源、署名、许可链接与修改说明，并对改编的 DDInter 数据采用相同许可。
- **iDISK 2.0**（`https://github.com/houyurain/iDISK2.0`）：上游仓库标为 Apache 2.0，但该协议不自动覆盖其汇集的第三方数据（NIH DSLD、加拿大 LNHPD、MSKCC 等；其中 `dsi_d.csv` 的相互作用说明含 MSKCC 受版权保护的正文）。在未逐项核清原始条款前，**不得由项目随包分发，也不得视为可自由再分发**；本机自建后**仅限用户自行核对条款并用于个人本机**，禁止公开上传、转发或商用。
- **不替用户作法律背书**：本技能只提供官方上游入口与本机构建步骤，不保证特定个人使用方式在所有法域均无限制；是否符合上游条款须由用户自行核对并决定。
- **绝不随套件或工作区复制混合药库**：`apps/mcp-server/dist/`、`agent-kit/` 与本工作区目录默认**不包含** `takepill.db*`，仅通过 `.mcp.json` / `.agents/plugins/takepill/mcp_config.json` 中的 `TAKEPILL_DB_PATH` 引用本机药库路径。

## 按需协助用户下载并接入 iDISK 2.0（仅限本机自用）

当用户说“帮我下载 iDISK 补充剂数据”“补齐保健品/红曲米数据”或药库缺少 iDISK 时，严格按以下步骤执行：

1. **先核对现状与前提**：
   - 先调 `takepill_status` 查看当前 `dbPath` 与状态。
   - **前提限制**：当前 `scripts/build-db` 为**全量重打**，必须在已具备 TakePill 源码仓库与 `pnpm` 的本机执行，且同时需要 **8 份 DDInter CSV + 2 份 iDISK CSV**；暂不支持在不含源码的独立工作区里直接把 2 份 iDISK CSV 增量塞进已有 `takepill.db.gz`。若本机没有源码仓库，先如实说明并引导用户克隆/进入源码仓库。
2. **先提示条款并等用户明确同意（严禁跳过）**：
   - 用大白话向用户说明：
     - iDISK 2.0 上游地址：`https://github.com/houyurain/iDISK2.0`（所需文件为 `DSI.csv` 与 `dsi_d.csv`，**不要**下载体积过大的 `DSP.csv`）。
     - 其中包含 MSKCC 等第三方受版权保护的说明文字，项目不替用户打包分发，也不能替用户作法律背书。
     - 拼出来的混合药库**只能留在用户自己电脑上使用**，切勿上传到公开 GitHub 或打包发给别人。
   - **停下来等待用户本轮明确回复“同意”**。未获明确同意前，**严禁**发起下载或写入 `fixtures/`。
3. **获同意后从官方上游获取文件**：
   - 仅从上述官方地址查找并下载 `DSI.csv` 与 `dsi_d.csv`；若本机同时缺少 8 份 DDInter CSV，同样先提示 `https://ddinter2.scbdd.com/terms/` 与 CC BY-NC-SA 4.0，获同意后再从 `https://ddinter2.scbdd.com/` 获取。
   - **严禁绕过任何条款确认弹窗、登录、权限限制或验证码**。若上游页面需要人工勾选同意，或当前宿主没有网络权限，直接把官方链接和目标存放路径发给用户，请用户手动下载放入：
     - `<TakePill源码仓库>/fixtures/idisk/DSI.csv`
     - `<TakePill源码仓库>/fixtures/idisk/dsi_d.csv`
     - `<TakePill源码仓库>/fixtures/ddinter/ddinter_downloads_code_{A,B,D,H,L,P,R,V}.csv`
4. **核对文件、绝不提交 Git，并记录真实下载日期**：
   - 确认上述 10 个 CSV 均已存在，且未被 Git 跟踪（原始 CSV 不得提交到仓库）。
   - **不要**用文件修改时间（mtime）冒充下载或发布日期。若确认为当天刚从上游下载，可用 `YYYY-MM-DD` 的 **UTC 日期**（避免因本地时区快于 UTC 导致校验报错“晚于构建时间”）传入环境变量 `TAKEPILL_IDISK_DATE` / `TAKEPILL_DDINTER_DATE`；日期不确定时留空即可。
5. **隔离构建、校验并切换工作区**：继续执行下方“本机构建与验证步骤”。完成后再次提醒用户保留旧药库备份，且不要把生成的混合药库公开上传或转发他人。

## 本机构建与验证步骤（在 TakePill 源码仓库内执行）

1. **检查现有状态**：先调 `takepill_status` 查看当前 `dbPath`、缺失原因或 SHA-256 校验和冲突详情。
2. **准备原始 CSV**（仅放本机源码仓库 `fixtures/`，不提交到 Git）：
   - `fixtures/ddinter/ddinter_downloads_code_{A,B,D,H,L,P,R,V}.csv`
   - `fixtures/idisk/DSI.csv` 与 `fixtures/idisk/dsi_d.csv`
3. **隔离输出构建与核验**（先打到全新目录，**勿在未留备份前覆盖已有药库**；脚本内部会自动执行校验，再对新路径运行 `verify` 复核）：
   - macOS / Linux（按需填入真实 UTC 下载日期，不确定则去掉两个环境变量）：
     ```bash
     TAKEPILL_DDINTER_DATE=YYYY-MM-DD TAKEPILL_IDISK_DATE=YYYY-MM-DD \
       pnpm --filter @takepill/build-db run build /tmp/takepill-new/takepill.db
     pnpm --filter @takepill/build-db run verify /tmp/takepill-new/takepill.db
     ```
   - Windows PowerShell（按需设置环境变量，不确定则省略前两行）：
     ```powershell
     $env:TAKEPILL_DDINTER_DATE = "YYYY-MM-DD"
     $env:TAKEPILL_IDISK_DATE = "YYYY-MM-DD"
     pnpm --filter @takepill/build-db run build D:/Temp/takepill-new/takepill.db
     pnpm --filter @takepill/build-db run verify D:/Temp/takepill-new/takepill.db
     ```
4. **更新当前工作区的药库指向**：
   - 将新构建的 `takepill.db.gz` 与同名 `takepill.manifest.json` 放在同一目录（切勿在未留备份前覆盖旧药库，也不要复制进工作区目录内）。
   - 在 TakePill 源码仓库运行安全升级命令，更新工作区 `mcp_config.json` 与 `.mcp.json` 的 `TAKEPILL_DB_PATH`（**不会改动** `data/`、`views/`、`reports/`、`handoffs/`、`inbox/`）：
     ```bash
     node scripts/init-workspace.mjs "<当前工作区路径>" --upgrade --db "<新 takepill.db.gz 路径>"
     ```
   - 重载或重新打开工作区后，再调 `takepill_status` 确认 `status: "ready"` 与新版本号。

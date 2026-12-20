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

1. **先核对现状与前提**：
   - 先调 `takepill_status` 查看当前 `dbPath` 与药库版本/覆盖情况。
   - **前提说明**：当前 `scripts/build-db` 为**全量重打**，需同时具备 **8 份 DDInter CSV + 2 份 iDISK CSV** 并在本目录通过 `pnpm` 执行构建（暂不支持脱离原始 DDInter CSV 单独增量塞入 2 份 iDISK CSV）。
2. **先提示条款并等用户明确同意（严禁跳过）**：
   - 用大白话向用户说明：
     - iDISK 2.0 上游地址：`https://github.com/houyurain/iDISK2.0`（所需文件为 `DSI.csv` 与 `dsi_d.csv`，**不要**下载体积过大的 `DSP.csv`）。
     - 其中包含 MSKCC 等第三方受版权保护的说明文字，项目不替用户打包分发，也不能替用户作法律背书。
     - 拼出来的混合药库**只能留在用户自己电脑上使用**，切勿上传到公开 GitHub 或打包发给别人。
   - **停下来等待用户本轮明确回复“同意”**。未获明确同意前，**严禁**发起下载或写入 `fixtures/`。
3. **获同意后从官方上游获取文件**：
   - 仅从上述官方地址查找并下载 `DSI.csv` 与 `dsi_d.csv`；若本机同时缺少 8 份 DDInter CSV，同样先提示 `https://ddinter2.scbdd.com/terms/` 与 CC BY-NC-SA 4.0，获同意后再从 `https://ddinter2.scbdd.com/` 获取。
   - **严禁绕过任何条款确认弹窗、登录、权限限制或验证码**。若上游页面需要人工勾选同意，或当前宿主没有网络权限，直接把官方链接和目标存放路径发给用户，请用户手动下载放入：
     - `fixtures/idisk/DSI.csv`
     - `fixtures/idisk/dsi_d.csv`
     - `fixtures/ddinter/ddinter_downloads_code_{A,B,D,H,L,P,R,V}.csv`
4. **核对文件、绝不提交 Git，并记录真实下载日期**：
   - 确认上述 10 个 CSV 均已存在，且未被 Git 跟踪（原始 CSV 不得提交到仓库）。
   - **不要**用文件修改时间（mtime）冒充下载或发布日期。若确认为当天刚从上游下载，可用 `YYYY-MM-DD` 的 **UTC 日期**（避免因本地时区快于 UTC 导致校验报错“晚于构建时间”）传入环境变量 `TAKEPILL_IDISK_DATE` / `TAKEPILL_DDINTER_DATE`；日期不确定时留空即可。
5. **隔离构建、校验并切换药库**：
   - 先打到全新隔离目录（**勿在未留备份前覆盖已有药库**）：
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
   - 校验通过并提醒用户备份旧药库后，可将新的 `takepill.db.gz` 与同名 `takepill.manifest.json` 置于本机选定目录（并通过环境变量 `TAKEPILL_DB_PATH` 指向它，或在用户明确确认保留备份后再替换 `packages/core/assets/` 中的本地三件套；**提醒用户切勿将混合药库推送到公开仓库**）。
   - 最后运行 `node scripts/takepill-tool.mjs takepill_status` 确认 `status: "ready"` 与新版本号。

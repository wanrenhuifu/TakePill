---
name: takepill-build-db
description: 引导用户在本机从 DDInter 2.0 与 iDISK 2.0 原始 CSV 构建、验证、更新与排查 TakePill 只读药库（takepill.db / takepill.db.gz / takepill.manifest.json），并说明如何在升级后更新专用工作区的药库路径。
---

# TakePill 本地药库构建与许可边界

## 许可与分发红线

- **DDInter 2.0**：按 CC BY-NC-SA 4.0（署名－非商业性使用－相同方式共享）使用，仅限非商业用途；再分发须保留来源与相同许可。
- **iDISK 2.0**：上游仓库为 Apache 2.0，但汇集了 NIH DSLD、加拿大 LNHPD、MSKCC 等第三方数据，授权边界未逐项核清前**仅限本机个人核对**。
- **绝不随套件或工作区复制混合药库**：`apps/mcp-server/dist/`、`agent-kit/` 与本工作区目录默认**不包含** `takepill.db*`，仅通过 `.mcp.json` / `.agents/plugins/takepill/mcp_config.json` 中的 `TAKEPILL_DB_PATH` 引用本机药库路径。

## 本机构建与验证步骤（在 TakePill 源码仓库内执行）

1. **检查现有状态**：先调 `takepill_status` 查看当前 `dbPath`、缺失原因或 SHA-256 校验和冲突详情。
2. **准备原始 CSV**（仅放本机源码仓库 `fixtures/`，不提交到 Git）：
   - `fixtures/ddinter/ddinter_downloads_code_{A,B,D,H,L,P,R,V}.csv`
   - `fixtures/idisk/DSI.csv` 与 `fixtures/idisk/dsi_d.csv`
3. **隔离输出构建与核验**（先打到临时路径，核对无误后再替换）：
   ```bash
   pnpm --filter @takepill/build-db run build D:/Temp/takepill-new/takepill.db
   pnpm --filter @takepill/build-db run verify
   ```
4. **更新当前工作区的药库指向**：
   - 将新构建的 `takepill.db.gz` 与同名 `takepill.manifest.json` 放在同一目录（切勿在未留备份前覆盖旧药库）。
   - 在 TakePill 源码仓库运行安全升级命令，更新工作区 `mcp_config.json` 与 `.mcp.json` 的 `TAKEPILL_DB_PATH`（**不会改动** `data/`、`views/`、`reports/`、`handoffs/`、`inbox/`）：
     ```bash
     node scripts/init-workspace.mjs "<当前工作区路径>" --upgrade --db "<新 takepill.db.gz 路径>"
     ```
   - 重载或重新打开工作区后，再调 `takepill_status` 确认 `status: "ready"` 与新版本号。

---
name: takepill-build-db
description: 引导用户在本机从 DDInter 2.0 与 iDISK 2.0 原始 CSV 构建、验证与排查 TakePill 只读药库（takepill.db / takepill.db.gz / takepill.manifest.json）。当 takepill_status 报错缺少药库、校验和不匹配或用户要更新本地药库时使用。
---

# TakePill 本地药库构建与许可边界

## 许可与分发红线

- **DDInter 2.0**：按 CC BY-NC-SA 4.0（署名－非商业性使用－相同方式共享）使用，仅限非商业用途；再分发须保留来源与相同许可。
- **iDISK 2.0**：上游仓库为 Apache 2.0，但汇集了 NIH DSLD、加拿大 LNHPD、MSKCC 等第三方数据，授权边界未逐项核清前**仅限本机个人核对**。
- **绝不公开捆绑**：`apps/mcp-server/dist`、`agent-kit/` 与本机混合药库（`takepill.db*`）分离存放；切勿把混合药库提交到公开仓库或打进公开分发包。

## 本机构建与验证步骤

1. **检查现有状态**：先调 `takepill_status` 确认缺失原因或校验和冲突详情。
2. **准备原始 CSV**（仅放本机 `fixtures/`，不提交到 Git）：
   - `fixtures/ddinter/ddinter_downloads_code_{A,B,D,H,L,P,R,V}.csv`
   - `fixtures/idisk/DSI.csv` 与 `fixtures/idisk/dsi_d.csv`
3. **隔离输出构建与核验**（先打到临时路径，核对无误后再替换）：
   ```bash
   pnpm --filter @takepill/build-db run build D:/Temp/takepill-new/takepill.db
   pnpm --filter @takepill/build-db run verify
   ```
4. **若仅从已有 `takepill.db.gz` 核验或告知 MCP 路径**：
   - 推荐将 `takepill.db.gz` 与同名 `takepill.manifest.json` 一起放在数据目录（Windows 默认 `%LOCALAPPDATA%\TakePill\`），或通过 `TAKEPILL_DB_PATH` / `--db` 指定。
   - **重要**：切勿删除或覆盖来源不明的旧药库前不留备份；清单缺失或 SHA-256 不匹配时，MCP Server 会拒绝使用该库以防损坏数据误判。

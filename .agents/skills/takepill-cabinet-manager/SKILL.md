---
name: takepill-cabinet-manager
description: 维护 家庭药箱/workspace.json 家庭成员档案与药箱（LocalWorkspaceBackupSchema），自动同步 家庭药箱/全家药箱总览.md，并支持导入导出 Web 版备份 JSON。当用户新建成员、录入/修改/停用/移除药品或导入 Web 备份时使用。
---

# TakePill 家庭档案与药箱管理

## 后台调用方式

通过 `node scripts/takepill-tool.mjs <工具名>`（或已连接的同名 MCP 工具）执行，默认读写 `家庭药箱/workspace.json` 并同步刷新 `家庭药箱/全家药箱总览.md`。跨进程预览确认令牌由工具自动保存在 `家庭药箱/.pending-patches.json`（一次性消费且 15 分钟过期，已被 `.gitignore` 忽略）。

## 核心边界

1. **权威数据与只读总览**：
   - `家庭药箱/workspace.json` 是唯一权威主数据（`LocalWorkspaceBackupSchema` `version: 1`，与 TakePill Web 版备份 100% 互通，**绝不存 API Key**）。
   - `家庭药箱/全家药箱总览.md` 是只读派生汇总视图，每次 `takepill_workspace_apply_patch` 成功后自动原子刷新（也可调用 `takepill_render_cabinet_view` 查看）。
   - **严禁直接手改或用普通文件写入工具覆盖 `家庭药箱/workspace.json` 或 `家庭药箱/全家药箱总览.md`**。
2. **未知不得填为“无”**：成员的年龄段、性别、孕期、哺乳期、肝肾功能、过敏史、慢性基础病未确认时一律填 `UNKNOWN`（历史字段为 `{ status: "UNKNOWN" }`），不得默认填成成人或 `NONE_REPORTED`。
3. **两步确认写入（禁止跳过）**：
   - 先调用 `takepill_workspace_preview_patch`（省略 `workspacePath` 即默认使用 `家庭药箱/workspace.json`；首次新建文件传 `createIfMissing: true`）。
   - 用大白话向用户清晰展示返回的 `diff` 摘要、变更前后风险变化（`riskChanges`）与 `warnings`。
   - **停下来等待用户本轮明确确认**。拿到确认后，再将预览返回的 `confirmationToken`、`expectedSha256` 与 `userConfirmed: true` 传给 `takepill_workspace_apply_patch`。
4. **自动备份与可恢复**：每次覆盖写入都会在同目录生成 `家庭药箱/workspace.json.bak`；若用户误操作，提醒可用 `.bak` 对比或恢复。
5. **如实记录 vs 推荐用药**：即使某组合存在 `HIGH` 或 `UNKNOWN` 风险，只要用户明确是在“如实记录自己在服或准备咨询的药”，仍可正常记录，但必须同步附上风险提示且声明记录不代表可用药。

## 常见流程

### 新建/修改成员或药箱
1. 调用 `takepill_status`（及按需调用 `takepill_render_cabinet_view`）了解当前成员与条目；如用户提到了 `家庭药箱/随手记.md`，先读出线索并向用户确认再整理。
2. 将自然语言整理为 `operations`（`upsert_profile` / `remove_profile` / `upsert_cabinet_item` / `remove_cabinet_item`）。用户说“停吃了”时优先设 `status: "STOPPED"` 与 `stoppedAt` 保留历史，除非明确要求移除记录。
3. 执行 `preview_patch` → 展示差异等待确认 → `apply_patch`。完成后告知用户 `家庭药箱/全家药箱总览.md` 已同步更新，并按需运行 `takepill_audit_cabinet` 输出最新体检结论。

### 从 TakePill Web 版备份 JSON 导入
1. 读取用户提供的外部备份 JSON 路径，先核对是否含合法 `version: 1`、`profiles`、`cabinetItems`（确认不含 API Key）。
2. 将其中的 `profiles` 与 `cabinetItems` 转为 `upsert_profile` / `upsert_cabinet_item` 操作列表（若与现有记录同名或同 ID，提前向用户说明是合并还是覆盖），走 `preview_patch` → 展示 diff 与风险变化 → 用户明确确认 → `apply_patch`。

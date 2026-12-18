---
name: takepill-cabinet-manager
description: 维护与 TakePill Web 版互通的本地 JSON 家庭成员档案与药箱文件（LocalWorkspaceBackupSchema）。当用户要求新建家庭成员、录入或更新药品、移除药箱条目或导入导出本地工作区数据时使用。
---

# TakePill 家庭档案与药箱管理

## 核心边界

1. **格式与 Web 版 100% 互通**：工作区文件遵循 `LocalWorkspaceBackupSchema`（`version: 1`），只存成员档案与药箱记录，**绝不写入任何 API Key 或模型配置**。
2. **未知不得填为“无”**：成员的年龄段、性别、孕期、哺乳期、肝肾功能、过敏史、慢性基础病未确认时一律填 `UNKNOWN`（历史字段为 `{ status: "UNKNOWN" }`），不得默认填成成人或 `NONE_REPORTED`。
3. **两步确认写入（禁止跳过）**：
   - 先调用 `takepill_workspace_preview_patch`（传入 `operations` 与 `workspacePath`，新建文件时传 `createIfMissing: true`）。
   - 向用户清晰展示返回的 `diff` 摘要、变更前后风险变化（`riskChanges`）与 `warnings`。
   - **停下来等待用户明确确认**。拿到确认后，再将预览返回的 `confirmationToken`、`expectedSha256` 与 `userConfirmed: true` 传给 `takepill_workspace_apply_patch`。
4. **可恢复**：每次覆盖写入都会在同目录生成 `<文件名>.bak` 备份；若操作失误可提醒用户查看或还原 `.bak`。
5. **如实记录 vs 推荐用药**：即使某组合存在 `HIGH` 或 `UNKNOWN` 风险，只要用户明确是在“如实记录自己在服或准备咨询的药”，仍可正常记录，但必须同步附上风险提示且声明记录不代表可用药。

## 快速流程

1. 先调用 `takepill_status` 查看默认工作区路径与当前状态（如用户指定了导出的 Web 备份路径，使用该绝对 `.json` 路径）。
2. 将用户的自然语言整理为拟议操作（`upsert_profile` / `remove_profile` / `upsert_cabinet_item` / `remove_cabinet_item`），注意停药条目设 `status: "STOPPED"` 与 `stoppedAt` 而不是直接丢失历史（除非用户明确要求删除）。
3. 走完 `preview_patch` → 用户确认 → `apply_patch`，完成后可按需调用 `takepill_audit_cabinet` 输出最新整箱体检结论。

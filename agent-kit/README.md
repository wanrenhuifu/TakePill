# TakePill Agent 套件

面向 Antigravity、Claude Code、Codex 等 AI Agent 宿主的 TakePill 本地用药安全套件：通过本地 `stdio` MCP Server（`@takepill/mcp-server`）把确定性相互作用检查、日剂量累计、红线拦截和两步安全写入交给代码完成，配合精简 `SKILL.md` 约束 Agent 不编造医学结论、不把未知当安全。

> **免责与定位**：本套件用于家庭用药信息整理与风险提示，**不是医疗器械**，不提供诊断、处方或急救服务，未经临床专家审阅。没有查到相互作用不代表安全；急症请立即联系当地急救服务。

---

## 包含内容

- **10 个确定性 MCP 工具（`takepill_*`）**
  - 只读：`takepill_status`、`takepill_pre_guardrail`、`takepill_lookup_drug`、`takepill_audit_cabinet`、`takepill_quick_check`、`takepill_derive_spacing`、`takepill_build_handoff`、`takepill_run_demo`
  - 两步写（与 Web 版 `LocalWorkspaceBackupSchema` 备份 JSON 互通）：`takepill_workspace_preview_patch` → 经用户明确确认后 `takepill_workspace_apply_patch`（校验 `confirmationToken`、`expectedSha256`、`userConfirmed: true`，自动保留 `.bak` 备份）
- **4 个跨宿主技能（`skills/`）**：`takepill-safety-check`、`takepill-cabinet-manager`、`takepill-doctor-handoff`、`takepill-build-db`
- **极简常驻规则（`rules/AGENTS.md`）**：仅在涉及用药/TakePill 时触发，不影响普通软件开发任务

---

## 隐私与药库许可边界

1. **隐私外发边界**：使用 Agent 套件时，你在对话中发给 Agent 宿主的药名、图片和药箱内容会经过**你所选 Agent 宿主的模型服务**，不再等同于离线零外发沙盒。若需要零外发或纯手动本地排查，请使用不填 Key 的 TakePill 本地 Web 版。
2. **药库不随套件打包**：`apps/mcp-server/dist` 与 `agent-kit/` **不包含** `takepill.db` / `takepill.db.gz`。本机混合药库包含 DDInter 2.0（CC BY-NC-SA 4.0 非商用）与 iDISK 2.0（含第三方受限来源），仅限本机自建核对，不得公开或商业再分发。
3. **默认文件位置**：
   - 本地药库：`TAKEPILL_DB_PATH` 或 `--db` > `%LOCALAPPDATA%\TakePill\takepill.db.gz`（macOS 为 `~/Library/Application Support/TakePill/`，Linux 为 `~/.local/share/takepill/`）> 仓库开发态 `packages/core/assets/takepill.db.gz`
   - 工作区 JSON：`TAKEPILL_WORKSPACE_PATH` > 上述数据目录下的 `workspace.json`（与 Web 版导出的备份 JSON 完全通用）

---

## 构建与接入方式

先在仓库根目录构建 MCP Server 产物（只生成 `server.mjs` 与 `sql-wasm.wasm`，不含药库）：

```bash
pnpm --filter @takepill/mcp-server build
```

### 1. Antigravity（推荐通过本机安装脚本生成完整插件目录）

```bash
# 先预览将要写入的文件
node scripts/install-antigravity.mjs --dry-run

# 安装到默认插件目录 ~/.gemini/config/plugins/takepill
node scripts/install-antigravity.mjs
```

安装后在 Antigravity 插件管理页面打开 `takepill` 启用（若界面未立即列出，刷新或重启桌面端即可）。新对话可直接试：`"用 TakePill 跑一下感冒药叠加演示"`。

### 2. Claude Code / Codex（手动接入 MCP + Skills）

将以下 MCP Server 配置加入宿主的 `.mcp.json` / `mcp_config.json`（把路径替换为本机绝对路径），并把 `agent-kit/skills/` 复制或链接到宿主的 skills 目录：

```json
{
  "mcpServers": {
    "takepill-safety": {
      "command": "node",
      "args": ["D:/Projects/TakePill/apps/mcp-server/dist/server.mjs"],
      "env": {
        "TAKEPILL_DB_PATH": "D:/Projects/TakePill/packages/core/assets/takepill.db.gz"
      }
    }
  }
}
```

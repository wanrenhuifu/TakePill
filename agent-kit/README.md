# TakePill Agent 套件源（专用工作区工程系统）

本目录是 TakePill **专用家庭用药工作区**的跨宿主源模板。TakePill 采用「**开发仓库与用户工作区分离**」模式，**不再提供**向 `~/.gemini/config/plugins/` 写入的全局插件安装方式：

- **开发仓库（本仓库）**：维护共享契约、确定性引擎、MCP Server、Web 版与本模板目录。
- **用户工作区（由 `scripts/init-workspace.mjs` 生成的独立目录）**：用户用 Antigravity、Claude Code 或 Codex 直接「打开该文件夹（Open Folder）」，打开即进入 TakePill 家庭用药安全工作台，且私密药箱数据与开源 Git 仓库物理隔离。

---

## 目录结构

```text
agent-kit/
├── plugin.json                  # 工作区内置插件清单（Antigravity .agents/plugins/takepill/）
├── mcp_config.template.json     # stdio MCP 配置模板（生成 mcp_config.json 与 .mcp.json）
├── assets/logo.svg              # 插件图标
├── skills/                      # 4 个通用 SKILL.md（安全检查、药箱管理、就医一页纸、药库构建）
└── workspace/
    ├── AGENTS.md                # 全权工作台前门（放工作区根目录，不在插件 rules/ 重复放）
    ├── CLAUDE.md                # 转发指针（兼顾 Claude Code）
    ├── README.md                # 面向家庭用户的操作手册
    ├── gitignore.template       # 隐私护栏（复制到工作区 .gitignore）
    └── family-cabinet.empty.md  # 新建工作区 views/family-cabinet.md 初始空态
```

## 初始化与安全升级工作区

先在仓库根目录构建 MCP Server（仅输出 `server.mjs` 与 `sql-wasm.wasm`，不含药库）：

```bash
pnpm --filter @takepill/mcp-server build

# 预览将要创建的文件（不触碰磁盘）
node scripts/init-workspace.mjs D:/MyFamilyMeds --dry-run

# 初始化新的独立家庭用药工作区（必须位于本仓库目录之外）
node scripts/init-workspace.mjs D:/MyFamilyMeds

# 后续安全升级工具、规则与技能（绝不删除或覆盖 data/、views/、reports/、handoffs/、inbox/）
node scripts/init-workspace.mjs D:/MyFamilyMeds --upgrade
```

可选参数 `--db <path>` 用于指定自定义的 `takepill.db.gz`（默认引用本仓库 `packages/core/assets/takepill.db.gz`，**绝不**把混合药库复制进工作区目录）。

## 生成工作区的多宿主发现布局

- **Antigravity**：自动读取根目录 `AGENTS.md` 与 `.agents/plugins/takepill/`（含 `plugin.json`、`mcp_config.json`、`skills/`；不放 `rules/` 副本以避免与根 `AGENTS.md` 重复注入）。首次打开时若需确认启用工作区插件，请在插件页启用。
- **Claude Code**：读取根目录 `CLAUDE.md`（转发至 `AGENTS.md`）、`.mcp.json` 与 `.claude/skills/`。
- **Codex / 其他宿主**：读取根目录 `AGENTS.md`，并按 `AGENTS.md` 中的相对路径直接读取 `.agents/plugins/takepill/skills/*/SKILL.md`（MCP 配置可复用 `.mcp.json`）。

## 隐私与许可边界

- 对话中提交给 Agent 宿主的药名、图片与药箱内容会经过该宿主所连接的模型服务，不再等同于离线零外发沙盒。
- 混合药库（DDInter 2.0 CC BY-NC-SA 4.0 + iDISK 2.0 第三方受限来源）仅限本机自建使用，不得随工作区或公开包再分发。

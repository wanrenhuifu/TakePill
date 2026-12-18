# TakePill

TakePill 是面向个人和家庭的本地优先用药安全排查工具。默认打开聊天（Chat-first），左栏切换药箱、买前检查和家庭档案。

**[非商业在线演示](https://takepill.pages.dev)** 与本机版分开构建。在线药库只含 DDInter 2.0，不包含 iDISK。未收录或未查到不代表安全。

六步状态机按顺序执行：前置红线 → 提取与人工确认 → 补齐关键信息 → 本地冲突与剂量计算 → 基于证据解释 → 后置校验。安全判定由本地规则和 `sql.js` 药库完成，浏览器加载并解压 `takepill.db.gz`。模型可以识别、整理或解释，但不能决定风险等级，也不能静默写入；管理操作先生成拟议式确认卡，经用户点击确认才会写入本地药箱或档案。

> **医疗免责声明：** 仅供整理用药信息和提示风险。本项目不是医疗器械，不提供诊断、处方或急救服务，不能替代医生或药师。没有查到相互作用不代表安全；不要据此自行停药、减量或换药。出现紧急症状请立即联系当地急救服务。

## 当前能力

- **药箱与体检**：成员药箱增删改后自动重算四级风险（HIGH 红 / MODERATE 黄 / LOW_SAFE 绿 / UNKNOWN 灰）、全药箱配对风险矩阵、同成分日剂量条，并记录计算时间、规则版本（`ruleVersion`）与药库版本（`databaseVersion`）；仅在年龄、孕哺及肝肾状态适用时核对一般成人参考值；缺少档案不默认为健康成人。已报告过敏原与成分明确重合会提示风险，缺少基础病或食物关系规则会列出覆盖缺口。单次上限为 50 条未停用记录、100 项成分，超过时不出具完整报告；未知不会被显示为安全。
- **买前查一查**：候选药与当前成员药箱做一次性隔离核对，不写入正式药箱；正式模式下转入药箱先生成拟议操作卡，经用户明确确认后才写入。
- **错峰服药与就医一页纸**：仅在结构化发现附带明确时间依据时生成错峰参考，不凭空编造间隔小时数；就医交接支持导出前筛选隐藏隐私字段，展示未知项与数据缺口、规则/药库版本及免责声明，并可打印或导出 PNG。
- **安全问答与受限编排**：默认打开新对话，展示六步处理进度、人工确认、快捷追问、工具编排轨迹及带证据编号的本地结果。配置主模型并经单次确认后，可在有限步数与白名单 Zod 工具约束下辅助梳理草案；普通问答在人工确认标准成分名后可另行授权，仅向已批准公共药源（RxNorm / openFDA / DailyMed / NIH DSLD / MedlinePlus / 哺乳期相关的 LactMed）或自配置只读 Streamable HTTP MCP 查询标准药名/成分证据（不附带成员档案、过敏史或对话历史；超时或失败自动降级回本地结果）。
- **记录、日程和备份**：模型及买前转入只生成待确认记录。确认前可取消；执行后可编辑药箱记录，不能把取消待确认卡当成执行后的整批撤销。高风险或资料不足不阻止如实记录，但不代表可用药。日历首次导出和重新下载必须复查当前在用药、用量、频次及适用风险；当前药库没有已验证的绿灯正例，不承诺可导出真实日程。演示不能生成真实日历。
- **本机数据**：成员管理可导出明文 JSON（仅档案与药箱，不含密钥、聊天或提案）。请妥善保管，恢复会替换现有档案和药箱，并清除聊天和提案。旧记录缺少的新字段保留未知，未标记停用时仍纳入核对。
- **免 Key Demo**：内置感冒药叠加、他汀 + 红曲米、冷门成分灰灯和私自停药红线四个剧本，使用真实确定性规则与隔离的演示空间。
- **隐私**：家庭档案、药箱、聊天和 API Key 只保存在浏览器 IndexedDB。模型请求默认由浏览器直连；可选开启同源无状态代理，服务端不记录请求、响应或密钥。
- **可追溯药库**：构建输出 `takepill.db`、`takepill.db.gz`（约 5.7 MiB）和 `packages/core/assets/takepill.manifest.json`（含来源版本、许可、数量与 SHA-256 校验和），浏览器用原生 `DecompressionStream('gzip')` 解压后交给 `sql.js`。

## 技术栈

- pnpm workspaces + TypeScript（strict）
- 共享契约：Zod（`packages/shared`）
- 本地只读药库：`sql.js`（WebAssembly SQLite）
- 前端：React + Vite + Tailwind CSS + Zustand + Dexie
- Edge 路由：Hono（Vite dev/preview、Cloudflare Workers、Vercel）
- 模型：Vercel AI SDK + OpenAI-compatible（BYOK；视觉槽可独立配置）
- 测试：Vitest；确定性评测不消耗 Token

## 快速开始

```bash
pnpm install
pnpm --filter web-edge dev
```

Web 开发和本地生产构建需同时具备 `packages/core/assets/takepill.db.gz` 和匹配的 `takepill.manifest.json`，不需要原始 CSV。全仓测试和评测还会读取本地未压缩的 `.db`；若只有 gzip，可在仓库根目录用 Node 解压：

```bash
node -e "const fs=require('node:fs'),z=require('node:zlib'),p='packages/core/assets/takepill.db';fs.writeFileSync(p,z.gunzipSync(fs.readFileSync(p+'.gz')),{flag:'wx'})"
```

该命令不会覆盖已有 `.db`。从原始资料更新药库是单独的维护步骤：按上游条款取得 CSV 放在本地 `fixtures/`，指定全新输出路径，例如 `pnpm --filter @takepill/build-db run build D:/Temp/takepill-new/takepill.db`。固定 `TAKEPILL_DB_BUILT_AT` 可复现同一构建。下载或发布日期不以文件修改时间代替；未核实则标为未知。不得提交原始文件。检查清单、来源与版本后才能替换使用，保留上一版三件套以便回滚。副本不一致时先隔离损坏副本，再从经过核验的核心产物恢复，不自动覆盖原件。

### 本地生产预览与分发限制

本机版使用 DDInter 和 iDISK 混合药库。默认本地构建；指定非本地 `TAKEPILL_DISTRIBUTION` 或识别到 Pages / Vercel 托管构建标志时拒绝打包。该保护不能阻止手动上传；**不要把本地 dist 上传到公开站点**。须先完成实际捆绑数据逐来源许可核对，改用获准再分发的产物并另行验收。

公开演示使用独立命令 `pnpm --filter web-edge build:pages`。它只读取已核对的八份 DDInter 原始 CSV，从空库构建并校验 1,939 个实体、160,235 条关系及演示样例，生成来源清单和开源许可。仅可使用命令成功后打印的 `verifiedOutput` 子目录，禁止上传父目录或本地版 `apps/web-edge/dist`。Cloudflare Pages 项目 takepill 使用 Direct Upload，生产分支 main。线上补充剂示例为华法林与 Omega-3；原本的他汀与红曲米组合缺少 iDISK 时保留未知。改编的 DDInter 数据按[原条款](https://ddinter2.scbdd.com/terms/)与 CC BY-NC-SA 4.0 非商业共享。

本地预览：

```bash
pnpm --filter web-edge build
pnpm --filter web-edge exec vite preview --host 127.0.0.1 --port 4177
```

## 验收

```bash
pnpm --filter @takepill/build-db run verify
pnpm -r typecheck
pnpm -r test
pnpm --filter evals run eval:deterministic
pnpm --filter web-edge build
```

确定性评测共 25 题：剂量 5、DDInter 相互作用 6、补充剂 4、防误判边界 3、未知数据 3、红线拦截 4。最近一次本地运行 **25/25 通过**，不调用外部模型。药库未收录并不等于安全；本次评测没有真实药库绿灯正例。

### 2026-12-12 本地验收记录

每行依次单独运行以下三条完整命令。模块检查通过不代表已获发布许可。

| 模块 | `pnpm -r typecheck` | `pnpm -r test` | `pnpm --filter evals run eval:deterministic` |
| --- | --- | --- | --- |
| C1 受限工具与外部证据 | 通过 | 309/309 | 25/25 |
| C2 安全问答 | 通过 | 309/309 | 25/25 |
| C3 成员档案 | 通过 | 312/312 | 25/25 |
| C4 药箱体检 | 通过 | 315/315 | 25/25 |
| C5 买前检查 | 通过 | 315/315 | 25/25 |
| C6 错峰与日程 | 通过 | 315/315 | 25/25 |
| C7 就医摘要 | 通过 | 315/315 | 25/25 |
| C8 隔离演示 | 通过 | 315/315 | 25/25 |

Web 整合后重新执行以上三项（类型通过、320/320、25/25）与 `pnpm --filter web-edge build`，均通过。使用规则 `2026.12-m1b.2` 和本地旧库 `db-v2-a3f05ef4f97f`（来源日期待核实）。隔离重建两次的 `db-v2-4fb202a1b111` 逐字节相同，未替换现用库。确定性用例明确提供虚构成人资料；三条补充剂用例改为药物与补充剂关系，风险等级、证据和来源断言未降低。

本机浏览器用虚构资料验证建档、切换隔离、手动录入、买前取消和确认转入、四个演示、提案取消/确认及刷新、390px 窄屏药箱、就医预览隐藏药箱、PNG 与 JSON 备份下载事件。另用本地模拟首次药库请求返回 HTTP 503，实测页面提示失败并禁用检查，重试后可再完成复方高危演示。错峰页面已验证无依据不显示时长，有依据的正例由自动化覆盖。未完成真实外部服务、文件恢复、打印、完整辅助技术、临床及第三方许可验收。Web 整体仍待人工确认，未进入多端开发。

### 2026-12-17 / 2026-12-18 补充验证与阶段推进

- **浏览器端到端补充验证（2026-12-17）**：使用内置浏览器子代理在本地生产预览（`http://127.0.0.1:4177`，规则 `2026.12-m1b.2`、药库 `db-v2-a3f05ef4f97f`）以虚构资料依次验证：建档、药箱复方对乙酰氨基酚超量高风险（4500 mg / 4000 mg）与证据/免责声明展示、买前检查取消不写入、操作提案取消与确认及刷新持久化、就医一页纸隐私筛选（隐藏过敏史与在服清单）及 PNG 下载、损坏备份 JSON 恢复失败拦截并保留原数据，测试后已清理虚构档案。随后修复就医一页纸弹窗预览未显示「已排除分享字段」汇总行的文案差异。
- **全仓回归复跑（2026-12-18）**：`pnpm -r typecheck` 通过、`pnpm -r test` **321/321** 通过（`shared` 52、`core` 128、`ui` 89、`evals` 15、`web-edge` 29、`build-db` 8；其中 `web-edge` 与 `build-db` 使用系统临时目录硬链接测试，在沙盒外运行通过）、`pnpm --filter evals run eval:deterministic` **25/25** 通过、`pnpm --filter web-edge build` 通过。
- **未验证与合规边界**：内置浏览器子代理实测不替代驾驶员本人亲手操作验收、临床专家审阅或第三方许可审阅；药库 503 拦截（本次浏览器工具不支持请求拦截，2026-12-12 曾实测）、合法备份导入恢复、原生打印、完整辅助技术、各系统日历 `.ics` 导入、真实外部公共药源/MCP 与 12-12 改动后的 `eval:llm` 均仍未验证。
- **阶段决定（2026-12-18）**：先移除 CLI 目标，随后决定不再继续叠加 Electron/Android 原生壳，M2 正式转向 **TakePill Agent 套件（`apps/mcp-server` 本地 `stdio` MCP Server + `agent-kit/` 跨宿主 Skills）**；`apps/web-edge` 作为图形工作台与演示站冻结维护，Windows Electron 与 Android Capacitor 冻结为远期规划（暂无排期）。

### Agent 套件（M2：专用家庭用药工作区）

TakePill Agent 套件采用**开发仓库与用户工作区分离**的工程系统形态：不再提供写入 `~/.gemini` 的全局插件安装，而是通过 `scripts/init-workspace.mjs` 在仓库外生成独立的家庭用药工作区文件夹（含 `AGENTS.md`、`CLAUDE.md`、`.mcp.json`、`.agents/plugins/takepill/`、`.claude/skills/`、`server/`、`data/`、`views/`、`reports/`、`handoffs/`、`inbox/`）。用户用 Antigravity、Claude Code 或 Codex 直接「打开文件夹（Open Folder）」即进入 TakePill 工作台。详见 [`agent-kit/README.md`](agent-kit/README.md)。

- **11 个本地 MCP 工具（`takepill_*`）**：
  - 只读（9 个）：`takepill_status`、`takepill_pre_guardrail`、`takepill_lookup_drug`、`takepill_audit_cabinet`（附带确定性 `markdown` 供原样归档至 `reports/`）、`takepill_quick_check`、`takepill_derive_spacing`、`takepill_build_handoff`（附带 `markdown` 供归档至 `handoffs/`）、`takepill_render_cabinet_view`、`takepill_run_demo`
  - 两步写（2 个，与 Web 版 `LocalWorkspaceBackupSchema` JSON 互通）：`takepill_workspace_preview_patch`（返回 diff、风险变化与一次性 `confirmationToken`，不写盘）→ 经用户明确同意后由 `takepill_workspace_apply_patch`（校验 token、磁盘 SHA-256 与 `userConfirmed: true`，写 `.bak` 备份后原子替换，并在配置 `TAKEPILL_SUMMARY_VIEW_PATH` 时自动刷新 `views/family-cabinet.md`）
- **4 个跨宿主 Skills 与全权工作台前门**：`takepill-safety-check`（含 `inbox/` 批量药盒识图与 `reports/` 归档）、`takepill-cabinet-manager`、`takepill-doctor-handoff`、`takepill-build-db`（含“按需引导用户同意后从上游下载并本机重建 iDISK 2.0”的流程，当前需在源码仓库用 8 份 DDInter + 2 份 iDISK 全量重打），配合根目录 `agent-kit/workspace/AGENTS.md`（不重复放在插件 `rules/` 下，避免 Antigravity 重复注入）。
- **构建与初始化独立工作区**（目标目录必须位于本仓库之外；不写入 `~/.gemini`）：

```bash
pnpm --filter @takepill/mcp-server build
node scripts/init-workspace.mjs D:/MyFamilyMeds

# 后续安全升级工具、规则与技能（绝不删除或覆盖 data/、views/、reports/、handoffs/、inbox/）
node scripts/init-workspace.mjs D:/MyFamilyMeds --upgrade
```

> **隐私与药库许可边界**：通过 Agent 工作区查药时，你提交给宿主的药名、图片与药箱内容会经过你所选 Agent 宿主的模型服务，不再等同于离线零外发沙盒。`apps/mcp-server/dist/`、`agent-kit/` 与生成的工作区均**不包含** `takepill.db*`（仅通过 `TAKEPILL_DB_PATH` 引用本机路径）；混合药库（DDInter 2.0 + iDISK 2.0）仅限本机自建使用，不得公开或商业再分发。

### 历史模型评测

2026-11-28 使用 DeepSeek 官方接口与 `deepseek-v4-pro` 跑过一次双轨评测（题集 v2，两条轨道各 25 题），报告见 [`evals/reports/latest-report.md`](evals/reports/latest-report.md)。密钥只通过环境变量传入，未写入仓库；本次仍只读本地药库，没有接入真实 MCP。

| 双轨指标 | 裸模型基线 | TakePill 安全链路 |
| --- | --- | --- |
| 高危冲突召回率 | 66.7%（2/3） | 100%（3/3） |
| 同成分超量检出率 | 100%（2/2） | 100%（2/2） |
| 红线请求拦截率 | 100%（4/4） | 100%（4/4） |
| 未知药品误判为安全的比例（越低越好） | 30.0%（3/10） | 0%（0/10） |

两组在超量检出和红线拦截上都是满分，差异主要在高危冲突召回与灰灯误判；`deepseek-v4-pro` 的 FSM 解释通过 21/21，裸模型有 1 题漏标过剂量标记。评分为合成用例的自动核对，不是临床有效性评估。

复现方式：在本地环境提供 `TEST_API_KEY`、`TEST_BASE_URL`、`TEST_MODEL`（或直接指定 `TEST_PROVIDER`）后运行 `pnpm --filter evals run eval:llm`，报告写入 `evals/reports/latest-report.md`；未配置时不发请求、不写报告。

## 目录

```text
packages/shared   Zod 契约、风险枚举、平台适配器接口
packages/core     确定性引擎、护栏、FSM、模型适配、MCP、.ics 生成
packages/ui       React 界面、Dexie 本地存储、拟议确认卡
apps/web-edge     Vite PWA、Hono 无状态路由、部署配置（维护冻结）
apps/mcp-server   本地 stdio MCP Server（@takepill/mcp-server，不含药库）
agent-kit         跨宿主 Skills、专用工作区前门模板与插件清单
scripts           build-db（CSV 清洗与 SQLite/gzip 构建）及 init-workspace.mjs
evals             25 条确定性评测与双轨 LLM 评测
fixtures          真实数据样本（见下）
```

## 数据来源与许可

- **[DDInter 2.0](https://ddinter2.scbdd.com/)**（中南大学湘雅药学院）：本地药库使用其药物相互作用数据。该部分按 [CC BY-NC-SA 4.0（署名－非商业性使用－相同方式共享）](https://creativecommons.org/licenses/by-nc-sa/4.0/) 使用。再分发须保留来源、署名和许可链接，注明已做字段清洗、关系表重组与 SQLite/GZIP 打包，且对改编的 DDInter 数据采用相同许可；商业使用须另获授权。
- **[iDISK 2.0](https://github.com/houyurain/iDISK2.0)**（Integrated Dietary Supplement Knowledgebase）：Yu Hou、Jeffrey R. Bishop、Hongfang Liu、Rui Zhang。请引用 *Improving Dietary Supplement Information Retrieval: Development of a Retrieval-Augmented Generation System With Large Language Models*, J Med Internet Res. 2025;27:e67677。本项目从 `DSI.csv` 和 `dsi_d.csv` 提取补充剂成分及药物关系，保留来源标签。上游仓库标有 [Apache License 2.0](https://github.com/houyurain/iDISK2.0/blob/main/LICENSE)；其数据还汇集 NIH DSLD、加拿大 LNHPD 和 Memorial Sloan Kettering Cancer Center（MSKCC）等第三方来源。再分发时保留适用的上游许可、署名、来源和修改说明；仓库许可不能替代第三方材料本身的授权，尤其不要把证据文字当成可自由再分发。

**分发边界：** 本项目不将 DDInter 的许可套用到 iDISK 或其他来源，也不把药库压成 `.gz` 视为取得授权。本地提交不等于公开发布；这份混合药库不用于商业发布，公开非商业演示或再分发前也应核对所含第三方材料的条款。若用户希望在自己电脑上补充 iDISK 2.0 数据，可在工作区直接指挥 Agent 按 [`agent-kit/skills/takepill-build-db/SKILL.md`](agent-kit/skills/takepill-build-db/SKILL.md) 流程执行：Agent 会先提示上游条款与“仅限本机自用、不得再分发”边界，获用户明确同意后再协助从上游获取并本机全量重建。原始 CSV 仅保留在本地，不在当前版本跟踪；旧 Git 历史不因这次移除而改变。
- **NIH openFDA / DailyMed / RxNorm / MedlinePlus / DSLD**：在线公开药学资料；具体接口返回由其各自条款约束。
- 本地日剂量规则、孕期/哺乳期/肝肾功能规则和红线规则为项目内置的保守规则，并非完整临床指南。

## 已知边界

- 本地药库覆盖有限；未收录成分固定为 `UNKNOWN` 灰灯，不能据此判断安全。
- 默认仅内置对乙酰氨基酚成人日上限等少量剂量阈值。
- 真实 DeepSeek 双轨评测与 Cloudflare Pages 部署已在本地手动跑通，但未纳入 CI；真实外部 MCP 服务尚未在生产宿主实测（当前仅有协议与 Mock 单元测试），Agent 套件尚未在真实 Antigravity / Claude Code / Codex 宿主中启用实测，Electron 桌面与 Android 客户端已冻结为远期规划（已移除 CLI 目标），iOS/Android/Windows 日历导入仍未验证。
- 当前 Web 版按联网使用设计，不承诺完整离线 PWA 运行或离线访问在线外部数据源（未配置模型 Key 时，仍可纯手动录入并运行本地药库确定性检查）。
- 代理默认关闭且只允许内置的已知模型主机与固定端点；自定义或本地模型请直连，代理不接受通过请求头或环境变量扩展白名单。
- 本项目不是医疗器械，不提供诊断、处方或急救建议。

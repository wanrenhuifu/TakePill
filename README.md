# TakePill

TakePill 是面向个人和家庭的本地优先用药安全排查工具。默认打开聊天（Chat-first），左栏切换药箱、买前检查和家庭档案。

**在线演示**：<https://takepill.pages.dev>

六步状态机按顺序执行：前置红线 → 提取与人工确认 → 补齐关键信息 → 本地冲突与剂量计算 → 基于证据解释 → 后置校验。安全判定由本地规则和 `sql.js` 药库完成，浏览器加载并解压 `takepill.db.gz`。模型可以识别、整理或解释，但不能决定风险等级，也不能静默写入；管理操作先生成拟议式确认卡，经用户点击确认才会写入本地药箱或档案。

> **医疗免责声明：** 仅供整理用药信息和提示风险。本项目不是医疗器械，不提供诊断、处方或急救服务，不能替代医生或药师。没有查到相互作用不代表安全；不要据此自行停药、减量或换药。出现紧急症状请立即联系当地急救服务。

## 当前能力

- **药箱与体检**：成员药箱增删改后自动重算四级风险（HIGH 红 / MODERATE 黄 / LOW_SAFE 绿 / UNKNOWN 灰）和同成分日剂量条；未知不会被显示为安全。
- **买前查一查**：候选药与当前药箱做一次性核对，不写入正式药箱；确认后才可转入。
- **安全问答**：默认打开新对话，展示六步处理进度、人工确认、快捷追问及带证据编号的本地结果。桌面可折叠左栏、手机左上角菜单可切换成员、按成员保存的历史对话，以及药箱、买前检查和档案管理整页。
- **拟议式操作**：建档、入药箱、改剂量、删记录和导出 `.ics` 都由模型生成草稿，用户逐项核对并点击「确认执行」后才写入本地 Dexie；支持撤销卡片和刷新后只读。
- **免 Key Demo**：内置感冒药叠加、他汀 + 红曲米、冷门成分灰灯和私自停药红线四个剧本，使用真实本地引擎。
- **隐私**：家庭档案、药箱、聊天和 API Key 只保存在浏览器 IndexedDB。模型请求默认由浏览器直连；可选开启同源无状态代理，服务端不记录请求、响应或密钥。
- **大型药库加速**：构建输出 `takepill.db.gz`（约 5.7 MiB），浏览器用原生 `DecompressionStream('gzip')` 解压后交给 sql.js。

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

Web 开发和生产构建直接读取 `packages/core/assets/takepill.db.gz`，不需要原始 CSV 或数据清洗。全仓测试和评测还会读取本地未压缩的 `.db`；若只有 gzip，可在仓库根目录用 Node 解压：

```bash
node -e "const fs=require('node:fs'),z=require('node:zlib'),p='packages/core/assets/takepill.db';fs.writeFileSync(p,z.gunzipSync(fs.readFileSync(p+'.gz')),{flag:'wx'})"
```

该命令不会覆盖已有 `.db`。从原始数据更新药库是单独的维护步骤：按上游条款取得 CSV 放入本地 `fixtures/`，再运行 `pnpm --filter @takepill/build-db run build`；不要把原始文件提交回仓库。

### Cloudflare Pages

Pages 项目从仓库根目录构建：构建命令 `pnpm --filter web-edge build`，输出目录 `apps/web-edge/dist`。按根 `package.json` 固定的 pnpm 版本安装依赖，并使用兼容该版本的 Node（例如 Node 24 LTS）。上线分支必须同时包含 Pages 构建脚本和 `packages/core/assets/takepill.db.gz`；云端不需要原始 CSV。

`_worker.js` 是 Pages 接口入口，`_routes.json` 只把 `/health` 和 `/api/*` 交给它；页面、WASM 和压缩药库由静态托管直接提供。`apps/web-edge/wrangler.jsonc` 是原有 Workers 配置，不是 Pages 的构建配置。可在仓库根目录用 `wrangler pages dev apps/web-edge/dist` 本地模拟。公开发布前请按下方数据来源与许可核对再分发条件；DDInter 数据不可用于商业发布，除非另获授权。

生产构建与 Vite 本地预览：

```bash
pnpm --filter web-edge build
pnpm --filter web-edge exec vite preview --host 127.0.0.1 --port 4177
```

## 验收

```bash
pnpm -r typecheck
pnpm -r test
pnpm --filter evals run eval:deterministic
pnpm --filter web-edge build
```

确定性评测共 25 题：剂量 5、DDInter 相互作用 6、补充剂 4、防误判边界 3、未知数据 3、红线拦截 4。最近一次本地运行 **25/25 通过**，不调用外部模型。药库未收录并不等于安全；本次评测没有真实药库绿灯正例。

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
apps/web-edge     Vite PWA、Hono 无状态路由、部署配置
scripts/build-db  CSV 清洗与 SQLite/gzip 构建
evals             25 条确定性评测与双轨 LLM 评测
fixtures          真实数据样本（见下）
```

## 数据来源与许可

- **[DDInter 2.0](https://ddinter2.scbdd.com/)**（中南大学湘雅药学院）：本地药库使用其药物相互作用数据。该部分按 [CC BY-NC-SA 4.0（署名－非商业性使用－相同方式共享）](https://creativecommons.org/licenses/by-nc-sa/4.0/) 使用。再分发须保留来源、署名和许可链接，注明已做字段清洗、关系表重组与 SQLite/GZIP 打包，且对改编的 DDInter 数据采用相同许可；商业使用须另获授权。
- **[iDISK 2.0](https://github.com/houyurain/iDISK2.0)**（Integrated Dietary Supplement Knowledgebase）：Yu Hou、Jeffrey R. Bishop、Hongfang Liu、Rui Zhang。请引用 *Improving Dietary Supplement Information Retrieval: Development of a Retrieval-Augmented Generation System With Large Language Models*, J Med Internet Res. 2025;27:e67677。本项目从 `DSI.csv` 和 `dsi_d.csv` 提取补充剂成分及药物关系，保留来源标签。上游仓库标有 [Apache License 2.0](https://github.com/houyurain/iDISK2.0/blob/main/LICENSE)；其数据还汇集 NIH DSLD、加拿大 LNHPD 和 Memorial Sloan Kettering Cancer Center（MSKCC）等第三方来源。再分发时保留适用的上游许可、署名、来源和修改说明；仓库许可不能替代第三方材料本身的授权，尤其不要把证据文字当成可自由再分发。

**分发边界：** 本项目不将 DDInter 的许可套用到 iDISK 或其他来源，也不把药库压成 `.gz` 视为取得授权。本地提交不等于公开发布；这份混合药库不用于商业发布，公开非商业演示或再分发前也应核对所含第三方材料的条款。原始 CSV 仅保留在本地，不在当前版本跟踪；旧 Git 历史不因这次移除而改变。
- **NIH openFDA / DailyMed / RxNorm / MedlinePlus / DSLD**：在线公开药学资料；具体接口返回由其各自条款约束。
- 本地日剂量规则、孕期/哺乳期/肝肾功能规则和红线规则为项目内置的保守规则，并非完整临床指南。

## 已知边界

- 本地药库覆盖有限；未收录成分固定为 `UNKNOWN` 灰灯，不能据此判断安全。
- 默认仅内置对乙酰氨基酚成人日上限等少量剂量阈值。
- 真实 DeepSeek 双轨评测与 Cloudflare Pages 部署已在本地手动跑通，但未纳入 CI；真实 MCP、iOS/Android/Windows 日历导入仍未验证。
- 代理默认关闭且只允许内置的已知模型主机与固定端点；自定义或本地模型请直连，代理不接受通过请求头或环境变量扩展白名单。
- 本项目不是医疗器械，不提供诊断、处方或急救建议。

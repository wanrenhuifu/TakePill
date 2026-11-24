# PillClear

本地优先的家庭多药与保健品用药安全排查工具。确定性计算（同成分查重、日剂量累计、相互作用查询、红线拦截）全部在浏览器内通过 `sql.js` 完成；大模型只负责受 Schema 约束的识别、提取和基于编号证据的解释。

> 这不是医疗器械，也不能替代医生、药师或急救服务。任何用药调整都请咨询专业人员。

## 当前能力

- **药箱与体检**：成员药箱增删改后自动重算四级风险（HIGH 红 / MODERATE 黄 / LOW_SAFE 绿 / UNKNOWN 灰）和同成分日剂量条；未知不会被显示为安全。
- **买前查一查**：候选药与当前药箱做一次性核对，不写入正式药箱；确认后才可转入。
- **安全问答**：六步 FSM 进度、人工确认卡、快捷追问和带证据编号的本地结果；桌面右侧抽屉与独立页共用。
- **拟议式操作**：建档、入药箱、改剂量、删记录和导出 `.ics` 都由模型生成草稿，用户逐项核对并点击「确认执行」后才写入本地 Dexie；支持撤销卡片和刷新后只读。
- **免 Key Demo**：内置感冒药叠加、他汀 + 红曲米、冷门成分灰灯和私自停药红线四个剧本，使用真实本地引擎。
- **隐私**：家庭档案、药箱、聊天和 API Key 只保存在浏览器 IndexedDB。模型请求默认由浏览器直连；可选开启同源无状态代理，服务端不记录请求、响应或密钥。
- **大型药库加速**：构建输出 `pillclear.db.gz`（约 5.7 MiB），浏览器用原生 `DecompressionStream('gzip')` 解压后交给 sql.js。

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
pnpm --filter @pillclear/build-db run build   # 生成 packages/core/assets/pillclear.db(.gz)
pnpm --filter web-edge dev                    # 本地开发
```

生产构建与预览：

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

当前共享契约与单元测试、25 条确定性评测用例、生产构建均已通过。`eval:llm` 需要显式提供模型环境变量才会发起真实调用：

```bash
TEST_API_KEY=... TEST_BASE_URL=https://api.deepseek.com TEST_MODEL=deepseek-chat \
  pnpm --filter evals run eval:llm
```

它会生成 `evals/reports/latest-report.md`，对比裸模型基线与 PillClear 确定性轨道；未配置时不发请求、不写报告。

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

- **DDInter 2.0**（中南大学湘雅药学院）：药物-药物相互作用。许可 **CC BY-NC-SA 4.0**，仅限非商业使用，需署名并以相同方式共享。仓库中的 `fixtures/ddinter/` 来自该数据集。
- **iDISK 2.0**：膳食补充剂与药物/疾病关系。仅保留构建使用的 `DSI.csv`、`dsi_d.csv` 及小型实体表；**未提交**体积很大的 `DSP.csv` 与 `dsp_dsi.csv`。
- **NIH openFDA / DailyMed / RxNorm / MedlinePlus / DSLD**：在线公开药学资料；具体接口返回由其各自条款约束。
- 本地日剂量规则、孕期/哺乳期/肝肾功能规则和红线规则为项目内置的保守规则，并非完整临床指南。

## 已知边界

- 本地药库覆盖有限；未收录成分固定为 `UNKNOWN` 灰灯，不能据此判断安全。
- 默认仅内置对乙酰氨基酚成人日上限等少量剂量阈值。
- 真实 DeepSeek 等第三方模型、真实 MCP、iOS/Android/Windows 日历导入和云端部署未在 CI 中验证。
- 代理默认关闭且只允许已知模型主机；需要其他主机时通过 `PILLCLEAR_PROXY_HOSTS` 显式扩展。
- 本项目不是医疗器械，不提供诊断、处方或急救建议。

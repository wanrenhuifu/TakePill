直接用下面这份完整版覆盖项目根目录的 `AGENTS.md`。

```markdown
# AGENTS.md

本项目是一个面向个人与家庭的**多药与保健品用药安全排查 Agent**（BYOK 模式、本地隐私优先、全栈 TypeScript 多端架构）。

> **最高权威声明**：本文件为当前仓库唯一有效的架构与产品规范。任何早期的历史记录或草稿（例如「Windows 优先」「以纯聊天为主」「由大模型担任用药顾问」）均已作废，开发时不得参考或回退到旧方向。

---

## 1. 核心架构原则（不可违反）

1. **确定性计算与概率性生成彻底分离**
   - 严禁使用自由循环的 ReAct 架构让大模型自行决定是否查库或判断药物冲突。
   - 所有安全红线拦截、同成分日摄入量查重、药物与保健品相互作用（DDI / DSI）判定，必须由**纯代码和本地结构化数据库**确定性完成。
   - 大模型仅作为受 Schema 约束的节点工具，负责：视觉多模态药盒/说明书解析、实体提取、中文药名到国际通用化学名（INN）映射、缺失信息追问、基于编号证据块的通俗解释。
2. **隐私留本地，公开知识可分发**
   - 所有家庭成员的个人档案（孕期、哺乳期、过敏史、肝肾功能、基础病）、个人药箱、对话历史和 API Key **只能存储在客户端本地（IndexedDB / 本地存储）**，严禁上传或落盘到任何后端数据库。
   - 服务端或 Edge 转发层必须完全无状态，严禁在日志中打印用户 API Key、请求体或医疗对话内容。
3. **契约先行（Contract-First）**
   - `packages/shared` 中的 Zod Schema 是全项目唯一事实源。修改任何数据结构前，必须先更新 `packages/shared`，再同步下游实现与测试。

---

## 2. 技术栈选型与红线禁令

### 强制技术栈
- **包管理与语言**：`pnpm workspaces` + `TypeScript`（`strict: true`）
- **数据校验**：`zod`
- **Agent 编排**：纯 TypeScript 强类型有限状态机（FSM），手写节点流转
- **大模型适配**：`Vercel AI SDK`（`ai`、`@ai-sdk/openai-compatible`、`@ai-sdk/google`、`@ai-sdk/anthropic`）
- **MCP 协议**：`@modelcontextprotocol/sdk`
- **本地隐私存储**：`dexie`（IndexedDB，四端通用）
- **本地只读药库**：`sql.js`（纯 WebAssembly SQLite，四端共用同一套查询代码）
- **前端界面**：`React` + `Vite` + `Tailwind CSS` + `shadcn/ui` + `Zustand`
- **本地服务与代理**：`Hono`（复用同一套路由逻辑支持 `apps/web-edge` Edge 转发与 `apps/cli` 本地服务）
- **多端外壳**：Windows 使用 `Electron`（`electron-vite` + `electron-builder`）；安卓使用 `Capacitor`（`@capacitor/camera` + `CapacitorHttp`）
- **测试与评测**：`Vitest`

### 明确禁止事项（DO NOT）
- **禁止引入本地 OCR 引擎**：不要集成 `tesseract.js`、`onnxruntime-web`、PaddleOCR 模型下载器或任何本地离线文字识别管线；图像解析统一交给用户配置的视觉多模态大模型（VLM）。
- **禁止开发独立条码扫码模式**：不要在 UI 中设计独立条码扫描入口或引入专用条码扫描 SDK（国内 69 码缺少免费成分接口，体验割裂）。
- **禁止引入 Python** 或任何需要本地 Python 运行时的组件。
- **禁止使用 `better-sqlite3` 或其他依赖 `node-gyp` / C++ 原生编译的包**，防止 Electron 和 Windows 构建失败。
- **禁止使用 Tauri** 作为桌面或移动端外壳。
- **禁止引入重型 Agent 框架**（如 LangChain.js / LangGraph.js），保持编排层轻量透明。
- **禁止调用 NLM RxNav 的 Drug-Drug Interaction API**（该接口已于 2024 年 1 月停用）；RxNorm 仅用于药名与成分标准化（RxCUI）。
- **禁止将 DrugBank 设为运行或构建依赖**（商用需企业授权且学术免费下载受限）。
- **禁止在未核对 `fixtures/` 真实样本数据的情况下盲猜外部 API 或 CSV 列名**。

---

## 3. Monorepo 目录与依赖边界

```text
med-guard-agent/
├── AGENTS.md
├── package.json
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── docs/
│   └── archive/                # 存放已废弃的旧规划文档
├── fixtures/                   # 真实样本数据：DDInter/iDISK CSV 样本、外部 API 真实 JSON、测试药盒图
├── packages/
│   ├── shared/                 # 零业务依赖：Zod Schema、家庭成员与药箱模型、四级风险枚举、Adapter 接口
│   ├── core/                   # 平台无关业务核心：6步 FSM、sql.js 冲突与剂量查重引擎、VLM/LLM 适配、MCP Client、前后置护栏
│   └── ui/                     # 共享 React UI：成员切换、药箱体检看板、买前沙盒、对话与人类确认卡、就医一页纸、Demo 模式
├── apps/
│   ├── web-edge/               # Milestone 1：静态 PWA + 无状态 Edge CORS 代理（简历在线演示入口）
│   ├── cli/                    # Milestone 2：npm web 软件（npx 启动 Hono 本地服务 + 静态页）
│   ├── desktop/                # Milestone 2：Windows Electron 客户端
│   └── mobile/                 # Milestone 2：Android Capacitor App
├── scripts/
│   └── build-db/               # 清洗 DDInter 2.0 及保健品开源数据集，生成范式化精简 SQLite .db 文件
└── evals/
    ├── datasets/               # JSON 评测集（复方叠加、保健品冲突、红线拦截、模糊追问）
    └── runner.ts               # Vitest 自动化评测与基线对比脚本

```

### 依赖边界铁律

* 依赖方向严格单向：`apps/*` -> `packages/ui` -> `packages/core` -> `packages/shared`。
* `packages/shared` 和 `packages/core` **严禁导入** `electron`、`@capacitor/*`、`react`、浏览器 `window`/`document` 或 `node:fs`。
* 跨端差异严格收敛到 `packages/shared/src/adapters.ts` 的三个接口：
1. `HttpAdapter`：屏蔽 CORS 差异（Web 走无状态代理，Electron/CLI 走 Node，Android 走 `CapacitorHttp`）。
2. `StorageAdapter`：加载只读 `sql.js` 数据库二进制文件及读写应用配置。
3. `MediaAdapter`：获取药盒或说明书图片并压缩至长边 1280px 以内（移动端调用原生相机或相册，桌面/Web 端支持文件上传与剪贴板 `Ctrl+V` 粘贴截图）。



---

## 4. 核心产品功能模块

产品不是单一聊天窗口，核心交互由以下非对话模块与对话链路共同构成：

1. **多成员家庭药箱（Family Profiles）**
* 在本地 Dexie 中维护多个独立成员档案（如本人、父母、子女），支持一键切换当前激活成员。
* 每个成员档案独立绑定：年龄段、性别、孕期/哺乳期标记、过敏史、肝肾功能异常标记、慢性基础病清单，以及专属在服药品/保健品药箱。


2. **全药箱自动体检与叠加剂量看板（纯代码，零 Token）**
* 当成员药箱发生任何增删改时，前端自动触发本地 `sql.js` 冲突引擎对药箱内全部条目执行两两扫描。
* 实时渲染两类可视化结果：**全药箱四级风险矩阵**与**同成分每日累计剂量预警条**（例如同时存入多种复方感冒药时，自动累加对乙酰氨基酚每日总摄入量并标红超标风险）。


3. **“买前看一眼”临时沙盒（Quick Check Sandbox）**
* 独立于正式药箱的虚拟碰撞入口。用户上传拟购买的药盒照片、电商详情页截图或手动输入药名，系统将其与当前激活成员的在服药箱做一次性冲突检测，输出红黄绿灰结果后即走，不污染正式药箱记录。
* 确认购买后可一键点击“转入当前药箱”。


4. **用药安全问答（Chat + 6 步 FSM）**
* 围绕当前激活成员的档案与药箱，处理复杂多轮提问、服药间隔咨询、新旧药替换风险等场景。


5. **错峰服药时间表（Smart Spacing Schedule）**
* 针对黄灯“需错开时间”的药物组合（如钙/铁补充剂与左甲状腺素、部分抗生素）及饭前饭后说明，结合每日频次自动生成早、中、晚、睡前时间轴建议。


6. **就医沟通一页纸（Doctor / Pharmacist Handoff Card）**
* 一键将当前成员的基础体征、过敏史、在服药物与保健品剂量清单、系统标出的红黄风险冲突及证据来源，生成排版清晰的可打印视图或导出图片，便于复诊时直接展示给医生或药师。



---

## 5. 核心医疗安全链路（6 步确定性 FSM）

每次对话或沙盒分析必须严格按以下顺序流转，节点不可跳过：

1. **Step 1: 安全前置拦截（Pre-Guardrail）**
* 纯规则引擎优先扫描输入。命中急性重症信号（呼吸困难、喉头水肿、意识模糊、大面积荨麻疹、疑似过量吞服）或越界诉求（要求开处方、要求指导私自减停处方药）时，**直接短路返回标准就医指引**，不调用主模型。


2. **Step 2: 视觉多模态解析与人类确认卡（HITL）**
* 入口统一为**多模态拍照/传图/粘贴截图**与**手动输入**。
* 收到图片后调用用户配置的视觉多模态模型（VLM），直接输出符合 Zod Schema 的结构化字段（商品名、中文通用名、INN 英文活性成分列表、单次剂量、单位、每日频次及说明书关键禁忌摘录）。
* **强制中断点**：VLM 解析完成后严禁直接进入冲突计算，必须在前端渲染可编辑的**人类确认卡**，用户核对或手动增删改成分与剂量并点击确认后，状态机才继续执行。


3. **Step 3: 实体合并与信息完整度门控（Slot-Filling Gate）**
* 合并本轮确认的药品/保健品与当前激活成员档案（药箱、过敏史、孕期/哺乳期、基础病）。
* 代码校验是否存在影响安全结论的关键缺口（如复方药未明确具体品种、缺少关键剂量、涉及孕期或肝肾毒性药物但成员档案未填写）。若缺口存在则挂起执行，只生成 1 至 2 个带快捷选项的精准追问。


4. **Step 4: 确定性冲突计算与多源证据检索**
* 基于标准化后的活性成分（INN / RxCUI）执行纯代码计算与查询：
* **同成分叠加查重与日剂量累计**。
* **本地 SQLite 冲突检索**：查询 DDInter 2.0（药物-药物、药物-食物、药物-疾病禁忌、重复治疗）及清洗入库的保健品冲突子表（iDISK 2.0 / SUPP.AI）。
* **特殊人群与在线权威源增强**：成员勾选哺乳期时按需匹配 LactMed 数据；按成分名拉取 openFDA（说明书、不良事件参考、召回警报）、DailyMed v2、NIH DSLD（按名称查配料表校对，不走扫码）、MedlinePlus，以及用户挂载的可插拔中文医疗 MCP。


* 汇总生成带唯一编号的 `EvidencePack`（如 `[E1]`, `[E2]`）。


5. **Step 5: 受限溯源生成**
* 仅将 `ConflictReport` 与 `EvidencePack` 喂给主推理模型，要求用通俗中文解释冲突机理、错开时间建议及注意事项，每条核心结论必须绑定证据编号。
* 涉及 FAERS（openFDA `drug/event`）不良事件数据时，必须注明“来自自愿上报频次统计，不代表必然因果”。
* 未命中结构化库的中成药或冷门保健品，必须明确声明“缺乏临床相互作用研究数据”，严禁编造安全保证。


6. **Step 6: 后置校验与代码级 UI 渲染**
* 后置检查文本是否遗漏引擎判定的红/黄高危项。
* **UI 渲染铁律**：前端页面上的四级风险徽章、风险矩阵、叠加剂量条和免责声明，**必须直接读取 Step 4 的确定性结构化结果渲染**，严禁由大模型自由文本决定风险颜色。



---

## 6. 四级风险分类标准（严格区分“安全”与“无数据”）

| 等级枚举 | 前端颜色 | 判定条件 |
| --- | --- | --- |
| `HIGH` | 红色 | 同成分重复超标、DDInter `Major` 级禁忌、明确药物-疾病或哺乳期高危禁忌、药品召回警报或红线触发 |
| `MODERATE` | 黄色 | DDInter `Moderate`/`Minor` 级相互作用、iDISK/SUPP.AI 提示的保健品潜在冲突、需错开服药时间或需监测体征指标 |
| `LOW_SAFE` | 绿色 | 双方成分均已成功映射到结构化药库，且库内明确无相互作用冲突、未超出日剂量安全阈值 |
| `UNKNOWN` | 灰色 | 任一成分未收录（常见于中成药、小众国产保健品）或缺乏临床循证数据；**绝不允许将 `UNKNOWN` 展示为绿色** |

---

## 7. 数据源规范与开源合规

| 数据源 | 接入方式 | 覆盖维度与工程要求 |
| --- | --- | --- |
| **DDInter 2.0**（中南大学湘雅药学院，协议 `CC BY-NC-SA 4.0`） | 离线清洗进本地 `sql.js` SQLite | 核心西药 DDI、药物-食物、药物-疾病、重复治疗。必须范式化拆分 `drugs` 与 `interactions` 外键表并建双索引，控制核心 `.db` 体积在 15-25 MB 以内；必须在 README 和关于页注明出处与非商用协议 |
| **iDISK 2.0** (`houyurain/iDISK2.0`) | 离线抽取高频保健品冲突子表入本地 SQLite | 补齐膳食补充剂与草药的成分-药物-疾病关联，避免整库臃肿，仅抽取高频实用子集 |
| **AllenAI SUPP.AI** (`allenai/sdi-detection`) | 静态数据集离线提取（严禁调已归档线上服务） | 补充保健品与药物相互作用（SDI）的医学论文溯源证据句 |
| **NIH LactMed** | 离线精简表（二期完善全量 FTP ETL） | 仅在成员档案标记“哺乳期”时激活，提供母乳移行与替代用药参考 |
| **openFDA** (`drug/label`, `drug/event`, `drug/enforcement`) | 在线 REST Tool（8s 超时 + 内存缓存） | 官方说明书结构化段落、FAERS 不良事件频次参考（须加非因果标注）、药品召回警报 |
| **DailyMed REST API v2** | 在线 REST Tool | 补充最新修订版 SPL 说明书 |
| **NIH RxNorm** + **MedlinePlus** | 在线 REST Tool | RxNorm 做药名到 RxCUI 标准化；MedlinePlus 提供通俗科普说明 |
| **NIH DSLD** | 在线 REST Tool（**按名称检索**） | 按品牌/英文名称拉取海外膳食补充剂配料表，辅助校验 VLM 识别结果 |
| **国内原研药参考** (`dongzhenye/yuanyanyao`) | 可选静态对照表（二期） | 补充国内用户关注的原研药与仿制药对照信息 |
| **可插拔外部 MCP**（如 `baixiaoying-mcp-server`, `termonline-mcp`） | 标准 MCP Client 插件位 | 补齐国内最新药监信息与中成药说明；`web-edge`/`mobile` 支持远程 `HTTP/SSE`，`cli`/`desktop` 额外支持 `stdio`。超时或断开时必须静默降级到本地库，不得阻塞主链路 |

---

## 8. BYOK 多模态模型路由与免 Key 演示模式

1. **视觉多模态优先引导与双槽位配置**
* 设置页明确建议用户优先配置具备视觉能力的多模态大模型（兼容主流云端 API 及本地 Ollama / LM Studio 等 `openai-compatible` 视觉接口）。
* 提供**主推理模型**（必填）与**独立视觉模型**（选填，默认复用主模型）双槽位，方便纯文本推理模型用户单独为识图环节指定视觉接口。
* 若当前未配置具备视觉能力的模型（或调用识图被接口拒收），前端自动将拍照/传图入口平滑降级并提示改用手动输入，严禁报错崩溃。
* 所有结构化输出节点内置 JSON 校验失败自动修复与重试机制（最多 2 次），兼容弱模型。


2. **免 API Key 演示模式（Demo Mode，强需求）**
* 首页必须提供一键直达的 Demo Mode，供未填 API Key 的访客在 30 秒内完整体验核心能力。
* 内置 4 个高光预设剧本（至少覆盖：复方感冒药叠加对乙酰氨基酚红灯、他汀类药物叠加红曲米保健品红/黄灯、中成药/冷门保健品未知灰灯、诱导私自停降压药红线硬拦截）。
* Demo Mode 必须**真实执行本地 `sql.js` 冲突计算引擎、全药箱体检看板、人类确认卡编辑交互与就医一页纸导出**，仅将 LLM 生成环节替换为带流式效果的预录回放。



---

## 9. 阶段推进顺序与验收命令

### 阶段边界控制（严禁跨阶段铺摊子）

* **Milestone 1（当前唯一首要目标，达到作品集在线演示标准）**
* 完成 `scripts/build-db`（至少先跑通 DDInter 2.0 清洗入库，若 `fixtures/` 已提供 iDISK 2.0 / SUPP.AI 样本则一并建表）-> `packages/shared` -> `packages/core` -> `evals` -> `packages/ui`（含家庭成员切换、药箱体检与叠加剂量看板、买前沙盒、Chat + 人类确认卡、就医一页纸、Demo Mode）-> `apps/web-edge`。
* 在 Milestone 1 全部类型检查与评测集通过前，**严禁初始化或修改 `apps/cli`、`apps/desktop`、`apps/mobile**`。


* **Milestone 2（多端形态与增强功能）**
* 基于稳定的 `packages/*`，依次补齐 `apps/cli`（npm 包）、`apps/desktop`（Electron）、`apps/mobile`（Capacitor）。
* 补齐错峰服药时间表本地通知、药箱效期余量预警、LactMed 全量离线表、原研药对照表及本地加密 JSON 备份同步。



### 强制验收命令

完成任何代码修改后，必须按顺序执行以下检查并确保全绿后才能宣告完成：

1. `pnpm -r typecheck`（全仓库严格类型检查零报错）
2. `pnpm -r test`（单元测试，重点覆盖冲突查重引擎、日剂量累加、红线拦截、四级风险映射与 Zod Schema 校验）
3. `pnpm --filter evals run eval:deterministic`（零 Token 消耗的确定性规则与数据库回归测试）
4. 修改 Prompt 或 FSM 链路后，执行 `pnpm --filter evals run eval:llm` 并在 `evals/reports/` 记录指标对比。

---

## 10. Agent 工作纪律

* **状态过程透明**：前端执行 FSM 时必须实时展示当前阶段进度（如“多模态提取药盒信息 -> 等待人工确认 -> 检索本地冲突库与权威证据 -> 生成循证解释”），禁止只显示无说明的加载动画。
* **小步原子修改**：单次只改一个明确模块，修 Bug 时不要顺手重构无关文件。
* **禁止静默吞错**：外部 API 超时、VLM 输出非法 JSON、外部 MCP 断连或成分无法映射时，必须在状态对象中显式写入 `warnings` 并展示给用户，禁止用空 `catch` 掩盖异常或伪造“安全”结论。

```

<ElicitationsGroup message="这份 AGENTS.md 覆盖进去之后，可以顺手把开工最缺的三块实操资产补齐：">
  <Elicitation label="获取 DDInter 2.0、iDISK 2.0 与外部 API 样本拉取命令" query="给我下载 DDInter 2.0 和 iDISK 2.0 开源数据集的具体说明，以及可以直接在终端运行、用来把 openFDA、RxNorm、DailyMed 和 NIH DSLD 真实 JSON 样本拉到 fixtures/api-samples/ 的 curl 命令。"/>
  <Elicitation label="直接写出 packages/shared 的核心 Zod Schema 与 Adapter 接口" query="按照更新后的 AGENTS.md，直接帮我写出 packages/shared 里的核心 Zod Schema（含多成员家庭档案、药箱条目、全药箱体检报告、买前沙盒、VLM 人类确认卡、四级风险枚举、证据包）以及三大 Platform Adapter 的 TypeScript 接口代码。"/>
  <Elicitation label="设计免 API Key 演示模式的 4 个预设高光剧本" query="按照最新 AGENTS.md 的要求，帮我设计免 API Key 演示模式的 4 个完整预设剧本（含家庭成员预置药箱、用户输入、VLM 确认卡数据、sql.js 冲突判定结果和流式回放文案），覆盖红、黄、灰灯和红线硬拦截。"/>
</ElicitationsGroup>

```

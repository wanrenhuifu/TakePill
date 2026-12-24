---
name: takepill-safety-check
description: 使用 TakePill 本地确定性安全引擎执行用药安全问答、药盒照片与 家庭药箱/随手记/ 批量识图核对、全药箱体检、买前沙盒排查、错峰参考、报告归档与免 Key 演示。当用户发来药盒照片、整理随手记图片、询问能否同服、体检药箱或运行演示时使用。
---

# TakePill 用药安全检查与买前排查

## 后台调用方式

所有确定性安全检查统一通过 `node scripts/takepill-tool.mjs <工具名>`（传 `--json`、`--file` 或 `--stdin`）执行；若当前宿主已挂载 TakePill MCP Server，也可调用同名 `takepill_*` MCP 工具。

## 铁律（不可跳过）

1. **前置红线优先**：收到任何用药或症状提问，先调用 `takepill_pre_guardrail`；若返回 `status: "BLOCKED"`，直接按 `guidance` 提示联系急救服务、医生或药师，若包含 `emergencyHandoverCard` 一并完整输出并提示拨打 120（仅唤起拨号盘）或联系紧急联系人，停止后续普通药物分析。
2. **识图先确认、再计算**：用户直接拖入药盒照片或要求整理 `家庭药箱/随手记/` 里的图片时，先逐盒读取并列出草稿表（商品名、中文通用名/英文 INN、活性成分、单次剂量+单位、服用频次、成分来源 `provenance`、可选拍盒说明书日上限 `labelMaxDailyDose`、来源文件名与看不清的待核对项），停下来请用户逐条确认；未获明确确认前，**严禁**编造 `confirmation.confirmedBy: "USER"` 或调用 `takepill_quick_check` / 写入药箱。
3. **缺项不瞎猜**：影响判断的成分、单次剂量、频次或成员档案信息（年龄段、孕哺、肝肾功能、过敏史）缺失时，一次只追问 1～2 个关键问题，绝不默认按“健康成人”套用上限。
4. **未知不等于安全**：本地药库未收录或查询无记录固定返回 `UNKNOWN`（灰灯），绝不能改写成“没有冲突”“可以一起吃”。
5. **不编错峰小时数**：仅当 `takepill_derive_spacing` 返回明确证据条目时才给出错峰说明；返回空列表时严禁凭常识编造间隔小时数。

## 标准执行步骤

### 场景 A：免 Key 演示
- 调用 `takepill_run_demo`（可选：`cold-overlap`、`statin-red-yeast`、`unknown-herb`、`stop-medication`）。
- 明确标出“这是虚构演示数据，不代表真实个体医疗建议”，展示返回的总体风险、证据编号与免责声明。

### 场景 B：买前查一查 / 单药与组合核对
1. 调用 `takepill_pre_guardrail`。
2. 调用 `takepill_status` 确认药库就绪与 `家庭药箱/workspace.json` 状态（若引擎未构建或药库未就绪，按故障原因转 `.agents/skills/takepill-build-db/SKILL.md` 排查）；如只需快速核对单一成分是否被本地药库收录，可先调用 `takepill_lookup_drug`。
3. 若输入来自图片、`家庭药箱/随手记/` 或口述，先列出结构化草稿等待用户确认（买前检查要求补全活性成分、单次剂量与频次）。
4. 取得用户确认后，调用 `takepill_quick_check`（绝不写盘；传入各成分的 `provenance` 与拍盒获取的 `labelMaxDailyDose`）；如有多药在服，可配合 `takepill_derive_spacing`。若用户确认要转入正式药箱，转 `.agents/skills/takepill-cabinet-manager/SKILL.md` 走两步预览确认写入。

### 场景 C：`家庭药箱/随手记/` 批量药盒图片核对
1. 列出 `家庭药箱/随手记/` 下的图片文件（忽略 `.gitkeep`），逐张读取并汇总成一张编号草稿表，标出模糊或缺失字段。
2. 请用户逐条确认哪些要加入哪位成员的药箱、哪些仅做买前核对。
3. 核对或入库完成后，提醒用户自行决定是否移走 `家庭药箱/随手记/` 里的原图，**不要擅自删除原图**。

### 场景 D：全药箱体检与 `家庭药箱/体检报告/` 归档
1. 调用 `takepill_audit_cabinet`（默认读取 `家庭药箱/workspace.json`）。
2. 如用户希望留档（或完成了重要变动后的正式体检），征得同意后将工具返回的 `markdown` 字段**一字不改**写入 `家庭药箱/体检报告/YYYY-MM-DD-<safeProfileId>-audit.md`（若同日已存在，追加序号如 `-2.md`，不静默覆盖旧记录）。构造文件名时必须先清洗 `<profileId>`：仅保留 `[A-Za-z0-9\u4e00-\u9fa5_-]`，其余字符替换为 `-`，拒绝包含 `..` 或路径分隔符。**严禁**让模型自行重写报告数字或删掉 `[E#]` 证据编号。

## 对话输出结构（必须保留）

1. **总体风险与结论**：原样写出 `HIGH`（红）/ `MODERATE`（黄）/ `LOW_SAFE`（绿，注明仅限当前规则与覆盖范围）/ `UNKNOWN`（灰）。
2. **关键发现与日剂量累计**：逐条列出原因及 `[E#]` 证据编号；日超限或缺失阈值需如实写明。
3. **覆盖缺口与警告**：完整转述 `warnings` 与食物/未收录成分缺口；若工具返回 `uncertaintyFallbackGuidance`（灰灯兜底），直接转述其中的最稳妥保底动作与 3 句可直接复制去问药师/医生的话术。
4. **版本与免责声明**：附上 `ruleVersion`、`databaseVersion`、`calculatedAt` 及工具返回的医疗免责声明。

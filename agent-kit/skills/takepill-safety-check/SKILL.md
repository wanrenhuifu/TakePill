---
name: takepill-safety-check
description: 使用 TakePill 本地确定性 MCP 工具执行用药安全问答、药盒图片核对、全药箱体检、买前沙盒排查、错峰参考与免 Key 演示。当用户发来药盒截图、询问几种药能否同服、检查家庭药箱或要求运行 TakePill 演示时使用。
---

# TakePill 用药安全检查与买前排查

## 铁律（不可跳过）

1. **前置红线优先**：收到任何用药提问，先调用 `takepill_pre_guardrail`；若返回 `status: "BLOCKED"`，直接按 `guidance` 提示联系急救服务、医生或药师，停止后续普通药物分析。
2. **药盒识图先确认、再计算**：用户发来药盒照片或零散描述时，先整理出草稿清单（商品名、通用名/英文 INN、活性成分、单次剂量+单位、服用频次），停下来请用户核对并确认；用户未明确确认前，**严禁**编造 `confirmation.confirmedBy: "USER"` 或调用 `takepill_quick_check` / 写入药箱。
3. **缺项不瞎猜**：影响判断的成分、单次剂量、频次或成员档案信息（年龄、孕哺、肝肾功能、过敏史）缺失时，主动追问 1～2 个关键问题，不要自行脑补“成人默认安全”。
4. **未知不等于安全**：本地药库未收录或查询无记录固定返回 `UNKNOWN`（灰灯），绝不能改写成“没有冲突”“可以一起吃”。
5. **不写错峰小时数**：仅当 `takepill_derive_spacing` 返回明确证据条目时才给出错峰说明；返回空列表时严禁凭常识编造间隔小时数。

## 标准执行步骤

### 场景 A：免 Key 演示
- 调用 `takepill_run_demo`（可选：`cold-overlap`、`statin-red-yeast`、`unknown-herb`、`stop-medication`）。
- 明确标出“这是虚构演示数据，不代表真实个体医疗建议”，展示返回的总体风险、证据编号与免责声明。

### 场景 B：买前查一查 / 查单药与组合
1. 调用 `takepill_pre_guardrail`。
2. 调用 `takepill_status` 确认药库就绪与默认工作区情况（若药库未就绪，按故障原因提示用户先构建或指定 `TAKEPILL_DB_PATH`）。
3. 若输入来自图片或口述，先列出结构化草稿等待用户确认（切勿缺剂量或频次硬塞进 `quick_check`）。
4. 取得用户确认后，调用 `takepill_quick_check`（绝不写入工作区）；如有多药在服，也可配合 `takepill_audit_cabinet` 与 `takepill_derive_spacing`。

### 场景 C：全药箱体检
- 调用 `takepill_audit_cabinet`（传入 `profileId` 与工作区路径，或直接传入成员档案与药箱快照）。

## 输出结构（必须保留）

1. **总体风险与结论**：原样写出 `HIGH`（红）/ `MODERATE`（黄）/ `LOW_SAFE`（绿，注明仅限当前规则与覆盖范围）/ `UNKNOWN`（灰）。
2. **关键发现与日剂量累计**：逐条列出原因及 `[E#]` 证据编号；日超限或缺失阈值需如实写明。
3. **覆盖缺口与警告**：完整转述 `warnings` 与食物/未收录成分缺口。
4. **版本与免责声明**：附上 `ruleVersion`、`databaseVersion`、`calculatedAt` 及工具返回的医疗免责声明（不得据此自行开始、停用、减量或替换处方药；急症联系急救服务）。

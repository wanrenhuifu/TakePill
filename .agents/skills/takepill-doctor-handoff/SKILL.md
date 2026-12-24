---
name: takepill-doctor-handoff
description: 基于 家庭药箱/workspace.json 与结构化体检报告生成可打印、可分享的 TakePill 就医沟通一页纸，并支持按需归档到 家庭药箱/就医一页纸/。当用户准备复诊、看病、咨询药师或要求导出一页纸并筛选隐藏隐私字段时使用。
---

# TakePill 就医沟通一页纸

## 核心原则

1. **先问隐私筛选**：调用生成前，主动提醒用户以下字段都可以按需隐藏（传入 `shareFields` 设为 `false`）：
   - `includeAllergies`（过敏史）
   - `includeChronicConditions`（慢性基础病）
   - `includeMedications`（在服药箱清单）
   - `includePregnancy` / `includeBreastfeeding`（孕哺状态）
   - `includeAgeGroup` / `includeSex` / `includeOrganFunction`
   - `includeUnknownGaps` / `includeWarnings`
2. **风险只来自结构化报告**：必须调用 `takepill_build_handoff`（通过 `node scripts/takepill-tool.mjs takepill_build_handoff` 或同名 MCP 工具），不得跳过工具直接由模型自由拼凑“安全摘要”。
3. **原样保留边界与版本**：交付的 Markdown 必须原样保留已排除字段提示（`excludedFields`）、`calculatedAt`、`generatedAt`、规则/药库版本及医疗免责声明。

## 执行步骤

1. 确认目标 `profileId`（若家庭药箱只有一位成员可先确认就是该成员）及用户希望隐藏的 `shareFields`。
2. 调用 `takepill_build_handoff`（默认读取 `家庭药箱/workspace.json`，药库就绪时自动运行 `analyzeCabinetAudit`，输出 `snapshot` 与 `markdown`）。
3. 在对话中原样呈现 `markdown`；经用户同意后，将工具返回的 `markdown` **原样**保存到 `家庭药箱/就医一页纸/YYYY-MM-DD-<safeProfileId>-handoff.md`（若同日已有文件，追加序号避免覆盖）。构造文件名时必须先清洗 `<profileId>`：仅保留 `[A-Za-z0-9\u4e00-\u9fa5_-]`，其余字符替换为 `-`，拒绝包含 `..` 或路径分隔符。提醒用户复诊时同步携带原药盒或处方单供医生/药师核对。

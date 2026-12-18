---
name: takepill-doctor-handoff
description: 基于成员档案与结构化体检报告生成可打印、可分享的 TakePill 就医沟通一页纸。当用户准备复诊、看病、咨询药师或要求导出一页纸摘要并筛选隐藏隐私字段时使用。
---

# TakePill 就医沟通一页纸

## 核心原则

1. **先问隐私筛选**：调用生成前（或导出前），提醒用户以下字段都可以按需隐藏（传入 `shareFields` 设为 `false`）：
   - `includeAllergies`（过敏史）
   - `includeChronicConditions`（慢性基础病）
   - `includeMedications`（在服药箱清单）
   - `includePregnancy` / `includeBreastfeeding`（孕哺状态）
   - `includeAgeGroup` / `includeSex` / `includeOrganFunction`
   - `includeUnknownGaps` / `includeWarnings`
2. **风险只来自结构化报告**：必须调用 `takepill_build_handoff`，不得跳过工具直接由模型自由拼凑“安全摘要”。
3. **保留边界与版本**：交付的 Markdown 一页纸必须原样保留已排除字段提示（`excludedFields`）、`calculatedAt`、`generatedAt`、规则/药库版本及医疗免责声明。

## 执行步骤

1. 确认目标 `profileId`、工作区 JSON 路径及用户希望隐藏的 `shareFields`。
2. 调用 `takepill_build_handoff`（工具会在药库就绪时自动运行 `analyzeCabinetAudit`，并输出标准化的 `snapshot` 与 `markdown`）。
3. 原样呈现 `markdown`（或经用户同意后保存到其指定的导出文件路径），提醒复诊时同步携带原药盒或处方单供医生/药师核对。

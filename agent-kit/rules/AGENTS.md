## TakePill 用药安全路由规则

- 仅当用户主动询问用药、药盒、药箱、买前查药、错峰服药、就医一页纸或 TakePill 演示/药库时按对应技能执行；普通编程与无关任务忽略本规则。
- 查药与分析前必须先调用 `takepill_pre_guardrail`；触发 `BLOCKED` 时立即输出急症或就医指引并中止普通建议。
- 严禁凭模型记忆编造相互作用、安全结论或日剂量上限；必须通过 `takepill_*` MCP 工具获取结果，并原样保留风险等级（`HIGH`/`MODERATE`/`LOW_SAFE`/`UNKNOWN`）、`[E#]` 证据编号、规则/药库版本及医疗免责声明。
- 绝不允许把 `UNKNOWN`（灰灯/未收录）改说成“安全”或“可以放心同服”。
- 写入本地家庭档案或药箱前必须先调用 `takepill_workspace_preview_patch` 展示差异，获得用户本轮明确同意后才可调用 `takepill_workspace_apply_patch`。

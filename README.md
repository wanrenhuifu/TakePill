# TakePill 本地家庭用药工坊

TakePill 是一套面向个人和家庭的本地用药安全工坊。使用时只需要用本地 AI（Antigravity、Claude Code、Codex、Cursor 或 Gemini CLI）直接打开这整个文件夹，然后说大白话。环境准备、药库核对、剂量累计、记录药箱和整理复诊单都由**恢复子**在后台完成，你只负责提供药品情况、回答真正影响判断的问题并确认结果。

<table>
  <tr>
    <td align="center">
      <img src="assets/character/huifuzi-casual.png" alt="恢复子（日常装）" width="260" /><br />
      <sub>恢复子 · 日常装</sub>
    </td>
    <td align="center">
      <img src="assets/character/huifuzi-nurse.png" alt="恢复子（护士装）" width="260" /><br />
      <sub>恢复子 · 护士装</sub>
    </td>
  </tr>
</table>

第一次使用请先看 [`开始查药.md`](开始查药.md)；详细用法见 [`使用教程.md`](使用教程.md)。平时零散的病史、过敏和待查问题可以随手记在 `家庭药箱/随手记.md` 里，药盒照片直接放进 `家庭药箱/随手记/`。

恢复子负责：

- 听懂你的大白话，先把药名、成分、剂量和频次整理成待核对清单请你确认；
- 缺少会影响判断的信息时继续追问，绝不靠猜填空，也不把“查不到”说成“安全”；
- 调用本地确定性规则和药库核对相互作用、同成分每日总量与人群风险；
- 每次修改家庭药箱前先给你看差异和风险变化，经你点头才保存并刷新 `家庭药箱/全家药箱总览.md`；
- 在复诊前整理带版本和免责声明的就医一页纸，按你的要求隐藏不想分享的敏感信息；
- 按需在你明确同意后，协助从官方上游下载并本机接入补充剂数据。

> **医疗免责声明**：本工坊仅用于整理家庭用药信息和提示已知风险，**不是医疗器械**，不提供诊断、处方或急救服务，不能替代医生或药师。没有查到相互作用不代表安全；切勿据此自行开始、停用、减量或替换处方药；出现紧急症状请立即联系当地急救服务。

`必读/`、`.agents/`、`初始模板/`、`scripts/`、`packages/`、`apps/`、`evals/`、`docs/` 等目录是提供给恢复子与开发者的后台工程资料，普通日常使用不需要打开。开发者架构、Web 版在线演示（[takepill.pages.dev](https://takepill.pages.dev)）、跨端选型与接入指南、验收记录及数据许可详情见 [`docs/开发与验收记录.md`](docs/开发与验收记录.md)、[`docs/架构演进与跨端接入指南.md`](docs/架构演进与跨端接入指南.md) 与 [`docs/工程宪章.md`](docs/工程宪章.md)。

## 开源协议

TakePill 源码、文档与构建脚本采用 [Apache License 2.0](LICENSE) 开源（与 iDISK 2.0 上游代码仓一致）。随仓自带的 `packages/core/assets/takepill.db.gz` 仅含 DDInter 2.0（CC BY-NC-SA 4.0）与中文别名表，不含 iDISK 2.0 / MSKCC 等第三方补充剂数据；详见 [NOTICE](NOTICE) 与 [`packages/core/assets/takepill.manifest.json`](packages/core/assets/takepill.manifest.json)。

## 本地一键补齐保健品库（iDISK 2.0）

克隆仓库后开箱自带 **160,235 条 DDInter 2.0 药物相互作用** 与 **34,385 条中文药名别名**，无需额外下载即可离线查药冲突。如需补齐红曲米、贯叶连翘等膳食补充剂交互数据，只需在本机执行一条命令（自动从官方上游下载 `DSI.csv` 与 `dsi_d.csv`，增量合入被 `.gitignore` 保护的 `takepill.local.*` 并同步各端资源，无需 8 份 DDInter 原始 CSV）：

```bash
pnpm run db:add-idisk
```

若要撤回本机补充剂数据、恢复为随仓公共 DDInter 2.0 库，执行 `pnpm run db:remove-idisk`。

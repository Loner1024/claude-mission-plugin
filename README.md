# claude-mission-plugin

`mission` 是一个本地任务编排插件：Claude 负责 orchestrator，按 task-first 流程推进任务，当前本地 provider 为 Kimi worker 与 Codex validator（adapter 设计，后续可扩展）。

主入口是 `/mission:start`。常用命令如下：

- `/mission:setup`：检查本地运行环境可用性，包含 Kimi CLI 与 Codex validator 状态，同时显示当前 workspace 默认 worker/validator 选择。优先使用显式 runner，其次回落到默认 Codex CLI runner。
- `/mission:providers [worker] [validator]`：查看或更新当前 workspace 默认 provider。当前可选值为 `kimi codex`；后续新增 provider 时不需要重做命令入口。
- `/mission:status [mission-id]`：查看任务优先（task-first）的任务进度视图。
- `/mission:result [mission-id]`：返回当前可用的最新结果摘要；若尚无 `result.summary` 则提示无结果。
- `/mission:resume <mission-id>`：推进一个可执行任务；mission 在 `/mission:start` 时会绑定当时的 provider 选择，后续 `resume` 按 mission 绑定的 worker/validator 继续执行。若下一步是 validate 且默认 Codex CLI 不可用、且也未配置显式 runner，会显式阻塞并提示修复，而不是直接判定失败。
- `/mission:cancel <mission-id>`：取消运行中的 mission，并把未完成任务同步置为 `canceled`。

## 本地依赖

- Node.js
- Bun
- Kimi CLI（worker provider）
- Codex（validator provider）

## Validator runner 配置

validate 任务默认使用本机 `codex` CLI 作为内置 runner。环境变量 `MISSION_CODEX_VALIDATOR_RUNNER` 只作为 override，用于替换成自定义脚本或二进制。

- `setup` 会优先检测显式 runner；未配置时会检测默认 `codex login status` 是否可用。
- `resume` 在 validate 节点若默认 `codex` CLI 不可用，且也未配置 override，会返回阻塞提示并保持任务为 pending。
- 如需覆盖默认 `codex` 可执行文件路径，可设置 `CODEX_BINARY`。

示例：

```bash
export MISSION_CODEX_VALIDATOR_RUNNER=/absolute/path/to/validator-runner.ts
```

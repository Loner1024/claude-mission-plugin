# claude-mission-plugin

`mission` 是一个本地任务编排插件：Claude 负责 orchestrator，按 task-first 流程推进任务，当前本地 provider 为 Kimi worker 与 Codex validator（adapter 设计，后续可扩展）。

主入口是 `/mission:start`。常用命令如下：

- `/mission:setup`：检查本地运行环境可用性，包含 Kimi CLI 与 Codex validator runner 配置状态。
- `/mission:status [mission-id]`：查看任务优先（task-first）的任务进度视图。
- `/mission:result [mission-id]`：返回当前可用的最新结果摘要；若尚无 `result.summary` 则提示无结果。
- `/mission:resume <mission-id>`：推进一个可执行任务；若下一步是 validate 且未配置 validator runner，会显式阻塞并提示配置，而不是直接判定失败。
- `/mission:cancel <mission-id>`：取消运行中的 mission，并把未完成任务同步置为 `canceled`。

## 本地依赖

- Node.js
- Bun
- Kimi CLI（worker provider）
- Codex（validator provider）

## Validator runner 配置

validate 任务通过环境变量 `MISSION_CODEX_VALIDATOR_RUNNER` 注入本地 runner（脚本或二进制）。

- `setup` 会检测并显示当前配置状态。
- `resume` 在 validate 节点若未配置该变量，会返回阻塞提示并保持任务为 pending。

示例：

```bash
export MISSION_CODEX_VALIDATOR_RUNNER=/absolute/path/to/validator-runner.ts
```

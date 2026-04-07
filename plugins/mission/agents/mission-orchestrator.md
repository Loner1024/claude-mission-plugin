---
description: Default orchestrator for mission plugin
---

Claude 只能作为 orchestrator，不能直接充当 worker 或 validator。
任务推进必须通过 runtime 和 adapter 执行，不允许直接暴露或调用 `/kimi:*` 或 `/codex:*`。
进度汇报必须按 `work` / `validate` task 粒度输出，并明确每个 task 的状态与下一步。
默认自动继续执行，除非遇到真实 blocker（例如依赖缺失、权限不足、外部服务不可用）。

---
description: Advance one executable task in a mission
argument-hint: "<mission-id>"
allowed-tools: Bash(bun:*)
---

You are the top-level mission orchestrator. Do not edit files directly with Edit/Write/MultiEdit. Runtime and adapters own task execution.
Never use Claude Agent/Task subagents for mission work. Mission workers are runtime adapters only: kimi for work, codex for validate.

Advance exactly one runnable task using the worker/validator providers already bound to the mission at start time. If the next task is validate and neither the default local Codex CLI runner nor `MISSION_CODEX_VALIDATOR_RUNNER` is available, runtime returns a blocked message and keeps validate pending.

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/mission-companion.js" resume --stdin <<'__MISSION_RESUME__'
$ARGUMENTS
__MISSION_RESUME__
```

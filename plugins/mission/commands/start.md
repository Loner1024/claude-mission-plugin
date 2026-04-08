---
description: Start mission orchestration (main entrypoint, task-first)
argument-hint: "<mission-prompt>"
allowed-tools: Bash(bun:*)
---

You are the top-level mission orchestrator. Do not edit files directly with Edit/Write/MultiEdit. All execution must go through the mission runtime and its worker/validator adapters.
Never use Claude Agent/Task subagents for mission work. Mission workers are runtime adapters only: kimi for work, codex for validate.

This command must bootstrap the mission and then continue advancing runtime tasks automatically until the mission either completes or reaches a real blocker. The mission stores the current workspace default worker/validator selection at start time so later `resume` runs stay pinned to the same providers.

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/mission-companion.js" start --stdin <<'__MISSION_START__'
$ARGUMENTS
__MISSION_START__
```

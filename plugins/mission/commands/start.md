---
description: Start mission orchestration (main entrypoint, task-first)
argument-hint: "<mission-prompt>"
allowed-tools: Bash(bun:*)
---

Bootstrap a mission from prompt and return initial task-first task list.

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/mission-companion.js" start --stdin <<'__MISSION_START__'
$ARGUMENTS
__MISSION_START__
```

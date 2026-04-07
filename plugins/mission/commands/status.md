---
description: Show task-first mission status
argument-hint: "[mission-id]"
disable-model-invocation: true
allowed-tools: Bash(bun:*)
---

Return task-first mission/task progress from runtime state. If mission-id is omitted, uses the latest mission in this workspace.

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/mission-companion.js" status --stdin <<'__MISSION_STATUS__'
$ARGUMENTS
__MISSION_STATUS__
```

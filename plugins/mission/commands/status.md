---
description: Show task-first mission status
argument-hint: "[mission-id] [--verbose]"
disable-model-invocation: true
allowed-tools: Bash(bun:*)
---

Run the mission companion in runtime mode and return stdout verbatim.

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/mission-companion.js" status --stdin <<'__MISSION_STATUS__'
$ARGUMENTS
__MISSION_STATUS__
```

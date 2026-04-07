---
description: Show mission execution result
argument-hint: "[mission-id]"
disable-model-invocation: true
allowed-tools: Bash(bun:*)
---

Run the mission companion in runtime mode and return stdout verbatim.

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/mission-companion.js" result --stdin <<'__MISSION_RESULT__'
$ARGUMENTS
__MISSION_RESULT__
```

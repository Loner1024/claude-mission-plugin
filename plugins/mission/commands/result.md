---
description: Show mission result summary
argument-hint: "[mission-id]"
disable-model-invocation: true
allowed-tools: Bash(bun:*)
---

Return mission result summary if available; otherwise report that no result is ready yet.

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/mission-companion.js" result --stdin <<'__MISSION_RESULT__'
$ARGUMENTS
__MISSION_RESULT__
```

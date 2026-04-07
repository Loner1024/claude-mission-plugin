---
description: Start a mission workflow
argument-hint: "<task>"
allowed-tools: Bash(bun:*)
---

Use the mission companion to bootstrap the runtime, then continue as the mission orchestrator.

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/mission-companion.js" start --stdin <<'__MISSION_START__'
$ARGUMENTS
__MISSION_START__
```

---
description: Resume a mission workflow
argument-hint: "<mission-id> [notes]"
allowed-tools: Bash(bun:*)
---

Use the mission companion to bootstrap the runtime, then continue as the mission orchestrator.

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/mission-companion.js" resume --stdin <<'__MISSION_RESUME__'
$ARGUMENTS
__MISSION_RESUME__
```

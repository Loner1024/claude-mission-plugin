---
description: Advance one executable task in a mission
argument-hint: "<mission-id>"
allowed-tools: Bash(bun:*)
---

Advance exactly one runnable task. If the next task is validate and no `MISSION_CODEX_VALIDATOR_RUNNER` is configured, runtime returns a blocked message and keeps validate pending.

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/mission-companion.js" resume --stdin <<'__MISSION_RESUME__'
$ARGUMENTS
__MISSION_RESUME__
```

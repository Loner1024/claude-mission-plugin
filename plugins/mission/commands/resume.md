---
description: Advance one executable task in a mission
argument-hint: "[mission-id]"
disable-model-invocation: true
allowed-tools: Bash(bun:*)
---

Runtime-only wrapper. Advance the next runnable task in runtime adapters (kimi worker + codex validator). If mission id is omitted, runtime resumes the latest active mission in this workspace.

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/mission-companion.js" resume --stdin <<'__MISSION_RESUME__'
$ARGUMENTS
__MISSION_RESUME__
```

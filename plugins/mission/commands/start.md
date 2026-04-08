---
description: Start mission orchestration (main entrypoint, task-first)
argument-hint: "<mission-prompt>"
disable-model-invocation: true
allowed-tools: Bash(bun:*)
---

Runtime-only wrapper. Start a mission and auto-advance the work/validate loop in runtime adapters (kimi worker + codex validator). Do not execute mission edits in Claude tools.

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/mission-companion.js" start --stdin <<'__MISSION_START__'
$ARGUMENTS
__MISSION_START__
```

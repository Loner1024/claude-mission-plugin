---
description: Cancel a running mission
argument-hint: "<mission-id>"
disable-model-invocation: true
allowed-tools: Bash(bun:*)
---

Run the mission companion in runtime mode and return stdout verbatim.

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/mission-companion.js" cancel --stdin <<'__MISSION_CANCEL__'
$ARGUMENTS
__MISSION_CANCEL__
```

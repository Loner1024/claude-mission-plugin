---
description: Setup mission runtime resources
argument-hint: "[mission-id]"
disable-model-invocation: true
allowed-tools: Bash(bun:*)
---

Run the mission companion in runtime mode and return stdout verbatim.

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/mission-companion.js" setup --stdin <<'__MISSION_SETUP__'
$ARGUMENTS
__MISSION_SETUP__
```

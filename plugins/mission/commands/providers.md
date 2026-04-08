---
description: Show or update workspace default worker and validator providers
argument-hint: "[worker] [validator]"
disable-model-invocation: true
allowed-tools: Bash(bun:*)
---

Without arguments, show the current workspace defaults and the available provider ids. With two arguments, persist the workspace default worker and validator provider pair.

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/mission-companion.js" providers --stdin <<'__MISSION_PROVIDERS__'
$ARGUMENTS
__MISSION_PROVIDERS__
```

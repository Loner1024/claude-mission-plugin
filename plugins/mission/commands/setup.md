---
description: Inspect mission runtime setup and provider availability
argument-hint: ""
disable-model-invocation: true
allowed-tools: Bash(bun:*)
---

Show runtime provider readiness, including Kimi CLI and Codex validator status, plus the current workspace default worker/validator selection. Validator support uses `MISSION_CODEX_VALIDATOR_RUNNER` as an override and otherwise falls back to the default local Codex CLI runner.

```bash
bun "${CLAUDE_PLUGIN_ROOT}/dist/mission-companion.js" setup --stdin <<'__MISSION_SETUP__'
$ARGUMENTS
__MISSION_SETUP__
```

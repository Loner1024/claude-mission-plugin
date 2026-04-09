---
description: Start mission orchestration (plan-first, then runtime execution)
argument-hint: "<mission-prompt>"
disable-model-invocation: false
allowed-tools: Bash(bun:*)
---

Plan-first wrapper. Use Claude to draft the mission milestones, then hand off execution to runtime adapters (kimi worker + codex validator).

Rules:
- Do not run Edit/Write/MultiEdit or any code implementation tool.
- Use Claude to produce an execution plan in English that follows mission-orchestrator planning style.
- Plan milestones as vertical slices (not technical layers), and keep each milestone independently verifiable.
- If input already has numbered milestones, normalize wording and keep user intent.
- Keep milestone count small and actionable (normally 2-6).
- After planning, call runtime exactly once via `mission-companion start`.

Required payload format passed to runtime:
- Line 1: mission goal summary in English
- Next lines: numbered milestones (`1. ...`, `2. ...`, ...)

```bash
# Replace <GENERATED_MISSION_PLAN_PAYLOAD> with the actual planned payload text.
bun "${CLAUDE_PLUGIN_ROOT}/dist/mission-companion.js" start --stdin <<'__MISSION_START__'
<GENERATED_MISSION_PLAN_PAYLOAD>
__MISSION_START__
```

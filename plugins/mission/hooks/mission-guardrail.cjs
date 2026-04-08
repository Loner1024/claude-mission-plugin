#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const cp = require("node:child_process");

const mode = String(process.argv[2] || "").trim();
const TERMINAL_MISSION_STATUS = new Set(["succeeded", "failed", "canceled"]);
const BLOCKING_TASK_STATUS = new Set(["pending", "running", "blocked"]);
const RISKY_BASH_PATTERNS = [
  /(^|\s)rm\s+-rf(\s|$)/i,
  /(^|\s)git\s+reset\s+--hard(\s|$)/i,
  /(^|\s)git\s+clean\s+-fd/i,
  /(^|\s)dd\s+if=/i,
  /(^|\s)mkfs(\.|\s)/i,
  /(^|\s)shutdown(\s|$)/i,
  /(^|\s)reboot(\s|$)/i,
  /(^|\s)killall(\s|$)/i,
  /curl\s+[^|\n]+\|\s*(sh|bash)/i,
  /wget\s+[^|\n]+\|\s*(sh|bash)/i,
];

function readStdin() {
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function parsePayload(raw) {
  try {
    return raw.trim().length > 0 ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function toolName(payload) {
  const value = payload.tool_name ?? payload.toolName ?? payload.name;
  return typeof value === "string" ? value : "";
}

function toolInput(payload) {
  const value = payload.tool_input ?? payload.toolInput ?? payload.input;
  return value && typeof value === "object" ? value : {};
}

function bashCommand(payload) {
  const input = toolInput(payload);
  if (typeof input.command === "string") {
    return input.command;
  }
  if (typeof payload.command === "string") {
    return payload.command;
  }
  return "";
}

function isRiskyBashCommand(command) {
  return RISKY_BASH_PATTERNS.some((pattern) => pattern.test(command));
}

function shouldEvaluate(modeName, payload) {
  const name = toolName(payload);
  if (modeName === "write") {
    return /^(Write|Edit|MultiEdit)$/.test(name);
  }
  if (modeName === "agent") {
    return /^(Agent|Task)$/.test(name);
  }
  if (modeName === "risky-bash") {
    return name === "Bash" && isRiskyBashCommand(bashCommand(payload));
  }
  return false;
}

function readJson(filePath) {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function findRuntimeDir(startDir) {
  let cursor = path.resolve(startDir);
  while (true) {
    const runtimeDir = path.join(cursor, ".claude-plugin", "runtime");
    if (fs.existsSync(runtimeDir) && fs.statSync(runtimeDir).isDirectory()) {
      return runtimeDir;
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return null;
    }
    cursor = parent;
  }
}

function listBucketDirs(runtimeDir) {
  return fs
    .readdirSync(runtimeDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(runtimeDir, entry.name));
}

function listMissions(bucketDir) {
  const missionDir = path.join(bucketDir, "missions");
  if (!fs.existsSync(missionDir)) {
    return [];
  }
  return fs
    .readdirSync(missionDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => readJson(path.join(missionDir, entry.name)))
    .filter((mission) => mission && mission.missionId && !TERMINAL_MISSION_STATUS.has(String(mission.status || "")));
}

function listTasks(bucketDir, missionId) {
  const taskDir = path.join(bucketDir, "tasks", encodeURIComponent(String(missionId)));
  if (!fs.existsSync(taskDir)) {
    return [];
  }
  return fs
    .readdirSync(taskDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => readJson(path.join(taskDir, entry.name)))
    .filter((task) => task && task.status && task.taskType)
    .sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
}

function nextExecutableTask(tasks) {
  for (let i = 0; i < tasks.length; i += 1) {
    const task = tasks[i];
    if (task.status !== "pending") {
      continue;
    }
    const hasBlockingPrevious = tasks.slice(0, i).some((candidate) => BLOCKING_TASK_STATUS.has(candidate.status));
    if (hasBlockingPrevious) {
      return null;
    }
    return task;
  }
  return null;
}

function codexBinary() {
  const value = process.env.CODEX_BINARY;
  return value && String(value).trim().length > 0 ? String(value).trim() : "codex";
}

function hasValidatorRunner() {
  const customRunner = process.env.MISSION_CODEX_VALIDATOR_RUNNER;
  if (customRunner && String(customRunner).trim().length > 0) {
    return true;
  }
  try {
    const result = cp.spawnSync(codexBinary(), ["login", "status"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    return result.status === 0;
  } catch {
    return false;
  }
}

function activeMissionContext(runtimeDir) {
  if (!runtimeDir) {
    return null;
  }

  const all = [];
  for (const bucketDir of listBucketDirs(runtimeDir)) {
    for (const mission of listMissions(bucketDir)) {
      const tasks = listTasks(bucketDir, mission.missionId);
      const nextTask = nextExecutableTask(tasks);
      all.push({
        mission,
        nextTask,
      });
    }
  }

  if (all.length === 0) {
    return null;
  }

  all.sort((a, b) => String(b.mission.updatedAt || "").localeCompare(String(a.mission.updatedAt || "")));
  return all[0];
}

function blockMessage(context) {
  const missionId = String(context.mission.missionId || "unknown");
  const lines = [
    "mission guardrail: active mission requires runtime-driven execution.",
    `mission id: ${missionId}`,
  ];

  if (context.nextTask) {
    const task = context.nextTask;
    lines.push(`next task: ${task.taskId} (${task.taskType}/${task.role}) ${task.title}`);
  } else {
    lines.push("next task: unavailable (mission has no executable pending task yet)");
  }

  lines.push(`Run: /mission:resume ${missionId}`);
  lines.push("Never use Claude Agent/Task subagents; mission workers are runtime adapters only: kimi for work, codex for validate.");

  if (context.nextTask && context.nextTask.taskType === "validate" && !hasValidatorRunner()) {
    lines.push(`Fix Codex login or MISSION_CODEX_VALIDATOR_RUNNER, then rerun /mission:resume ${missionId}`);
  }

  return `${lines.join("\n")}\n`;
}

function main() {
  const payload = parsePayload(readStdin());
  if (!shouldEvaluate(mode, payload)) {
    process.exit(0);
  }

  const runtimeDir = findRuntimeDir(process.cwd());
  const context = activeMissionContext(runtimeDir);
  if (!context) {
    process.exit(0);
  }

  process.stderr.write(blockMessage(context));
  process.exit(2);
}

main();

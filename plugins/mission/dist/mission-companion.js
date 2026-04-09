#!/usr/bin/env node

// src/main.ts
import { spawn as spawn2 } from "node:child_process";
import { mkdtemp, readFile as readFile4, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path5 from "node:path";

// src/lib/state.ts
import { mkdir as mkdir3, readdir, readFile as readFile3, rename as rename3, writeFile as writeFile3 } from "node:fs/promises";
import path4 from "node:path";

// src/adapters/kimi-worker.ts
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path2 from "node:path";

// src/lib/workspace.ts
import { createHash } from "node:crypto";
import { access, realpath } from "node:fs/promises";
import path from "node:path";
async function exists(candidate) {
  try {
    await access(candidate);
    return true;
  } catch {
    return false;
  }
}
async function resolveWorkspaceRoot(startDir = process.cwd()) {
  let cursor = path.resolve(startDir);
  while (true) {
    const hasGitDir = await exists(path.join(cursor, ".git"));
    const hasPackageJson = await exists(path.join(cursor, "package.json"));
    if (hasGitDir || hasPackageJson) {
      return realpath(cursor);
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) {
      return realpath(path.resolve(startDir));
    }
    cursor = parent;
  }
}
async function hashWorkspaceRoot(workspaceRoot) {
  const canonicalRoot = await realpath(path.resolve(workspaceRoot));
  return createHash("sha256").update(canonicalRoot).digest("hex");
}

// src/adapters/kimi-worker.ts
var DEFAULT_RUNTIME_SUBDIR = path2.join(".claude-plugin", "runtime");
var JOBS_SUBDIR = path2.join("worker-jobs", "kimi");
function sanitizeKimiOutput(raw) {
  const lines = String(raw ?? "").replace(/\r\n/g, `
`).split(`
`);
  while (lines.length > 0 && lines[lines.length - 1]?.trim() === "") {
    lines.pop();
  }
  const resumeLineIndex = lines.findIndex((line) => line.startsWith("To resume this session:"));
  const cleaned = resumeLineIndex >= 0 ? lines.slice(0, resumeLineIndex) : lines;
  while (cleaned.length > 0 && cleaned[cleaned.length - 1]?.trim() === "") {
    cleaned.pop();
  }
  return cleaned.join(`
`);
}
function toErrorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
function generateJobId() {
  return `kimi-job-${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
}
async function readJsonRecord(filePath) {
  try {
    const content = await readFile(filePath, "utf8");
    return JSON.parse(content);
  } catch (error) {
    if (error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}
async function writeJsonRecord(filePath, payload) {
  await mkdir(path2.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(payload, null, 2)}
`, "utf8");
  await rename(tempPath, filePath);
}
async function collectOutput(child, options = {}) {
  const { onStdoutChunk, onStderrChunk } = options;
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      const text = chunk.toString();
      stdout += text;
      if (onStdoutChunk) {
        onStdoutChunk(text);
      }
    });
    child.stderr?.on("data", (chunk) => {
      const text = chunk.toString();
      stderr += text;
      if (onStderrChunk) {
        onStderrChunk(text);
      }
    });
    child.on("error", reject);
    child.on("close", (code, signal) => {
      resolve({ code, signal, stdout, stderr });
    });
  });
}

class KimiCliWorkerAdapter {
  provider = "kimi";
  options;
  constructor(options = {}) {
    this.options = options;
  }
  async startTask(input) {
    const prompt = input.prompt.trim();
    if (!prompt) {
      throw new Error("prompt is required");
    }
    const runtime = await this.resolveRuntimePaths(input.workspaceRoot);
    const now = new Date().toISOString();
    const id = generateJobId();
    const queuedRecord = {
      id,
      role: "worker",
      provider: this.provider,
      status: "queued",
      input: {
        prompt,
        cwd: input.cwd,
        workspaceRoot: input.workspaceRoot
      },
      missionId: input.missionId,
      workspaceHash: runtime.workspaceHash,
      createdAt: now,
      updatedAt: now
    };
    await this.writeJobRecord(runtime, queuedRecord);
    const runningAt = new Date().toISOString();
    const runningRecord = {
      ...queuedRecord,
      status: "running",
      updatedAt: runningAt,
      startedAt: runningAt
    };
    await this.writeJobRecord(runtime, runningRecord);
    let finalStatus = "failed";
    try {
      const outcome = await this.runKimiPrompt(prompt, input.cwd);
      const finishedAt = new Date().toISOString();
      const normalizedOutput = sanitizeKimiOutput(outcome.stdout);
      const nextRecord = {
        ...runningRecord,
        status: outcome.code === 0 ? "completed" : "failed",
        output: { rawText: normalizedOutput },
        error: outcome.code === 0 ? undefined : outcome.stderr.trim() || `kimi exited with code ${outcome.code}`,
        exitCode: outcome.code,
        updatedAt: finishedAt,
        finishedAt
      };
      await this.writeJobRecord(runtime, nextRecord);
      finalStatus = nextRecord.status;
    } catch (error) {
      const finishedAt = new Date().toISOString();
      const failedRecord = {
        ...runningRecord,
        status: "failed",
        error: toErrorMessage(error),
        updatedAt: finishedAt,
        finishedAt
      };
      await this.writeJobRecord(runtime, failedRecord);
      finalStatus = failedRecord.status;
    }
    return { jobId: id, status: finalStatus };
  }
  async getTaskResult(jobId) {
    const runtime = await this.resolveRuntimePaths();
    const record = await readJsonRecord(this.jobFile(runtime, jobId));
    if (!record) {
      throw new Error(`job ${jobId} not found`);
    }
    return record;
  }
  async inspectAvailability() {
    try {
      const runtime = await this.resolveRuntimePaths();
      const child = spawn(this.binaryPath(), ["--version"], {
        cwd: runtime.workspaceRoot,
        env: this.execEnv(),
        stdio: ["ignore", "pipe", "pipe"]
      });
      const outcome = await collectOutput(child);
      if (outcome.code === 0) {
        return {
          available: true,
          message: outcome.stdout.trim() || "kimi cli available"
        };
      }
      return {
        available: false,
        message: outcome.stderr.trim() || `kimi exited with code ${outcome.code}`
      };
    } catch (error) {
      return {
        available: false,
        message: toErrorMessage(error)
      };
    }
  }
  binaryPath() {
    return this.options.binaryPath || process.env.KIMI_BINARY || "kimi";
  }
  execEnv() {
    return this.options.env ?? process.env;
  }
  async resolveRuntimePaths(workspaceRootHint) {
    const workspaceRoot = workspaceRootHint ? path2.resolve(workspaceRootHint) : this.options.workspaceRoot ? path2.resolve(this.options.workspaceRoot) : await resolveWorkspaceRoot(process.cwd());
    const workspaceHash = await hashWorkspaceRoot(workspaceRoot);
    const stateRootDir = this.options.stateRootDir ? path2.resolve(this.options.stateRootDir) : path2.join(workspaceRoot, DEFAULT_RUNTIME_SUBDIR);
    return {
      workspaceRoot,
      workspaceHash,
      stateRootDir,
      jobsDir: path2.join(stateRootDir, workspaceHash, JOBS_SUBDIR)
    };
  }
  jobFile(runtime, jobId) {
    return path2.join(runtime.jobsDir, `${encodeURIComponent(jobId)}.json`);
  }
  async writeJobRecord(runtime, record) {
    await writeJsonRecord(this.jobFile(runtime, record.id), record);
  }
  async runKimiPrompt(prompt, cwd) {
    const child = spawn(this.binaryPath(), ["--quiet", "--prompt", prompt], {
      cwd,
      env: this.execEnv(),
      stdio: ["ignore", "pipe", "pipe"]
    });
    return collectOutput(child, {
      onStdoutChunk: this.options.onStdoutChunk,
      onStderrChunk: this.options.onStderrChunk
    });
  }
}

// src/adapters/codex-validator.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import { mkdir as mkdir2, readFile as readFile2, rename as rename2, writeFile as writeFile2 } from "node:fs/promises";
import path3 from "node:path";
var DEFAULT_RUNTIME_SUBDIR2 = path3.join(".claude-plugin", "runtime");
var JOBS_SUBDIR2 = path3.join("validator-jobs", "codex");
var JOB_HANDLE_PREFIX = "codex-validator-job";
function toErrorMessage2(error) {
  return error instanceof Error ? error.message : String(error);
}
function generateJobId2(workspaceHash) {
  return `${JOB_HANDLE_PREFIX}:${workspaceHash}:${Date.now().toString(36)}-${randomUUID2().slice(0, 8)}`;
}
function parseJobHandle(jobId) {
  const parts = jobId.split(":");
  if (parts.length !== 3 || parts[0] !== JOB_HANDLE_PREFIX) {
    return null;
  }
  const [_, workspaceHash, nonce] = parts;
  if (!workspaceHash || !nonce) {
    return null;
  }
  return { workspaceHash, nonce };
}
function isObjectRecord(value) {
  return typeof value === "object" && value !== null;
}
function normalizeLine(raw) {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return;
  }
  const line = Math.floor(raw);
  return line > 0 ? line : undefined;
}
function normalizeFinding(raw, index) {
  const candidate = isObjectRecord(raw) ? raw : {};
  const severityRaw = typeof candidate.severity === "string" ? candidate.severity.trim().toLowerCase() : "";
  const severity = severityRaw === "critical" ? "critical" : severityRaw === "high" || severityRaw === "error" ? "high" : severityRaw === "medium" || severityRaw === "warning" || severityRaw === "warn" ? "medium" : severityRaw === "low" ? "low" : "low";
  const title = typeof candidate.title === "string" && candidate.title.trim() ? candidate.title.trim() : `Finding ${index + 1}`;
  const detail = typeof candidate.detail === "string" && candidate.detail.trim() ? candidate.detail.trim() : "No detail provided.";
  const normalized = {
    severity,
    title,
    detail
  };
  if (typeof candidate.file === "string" && candidate.file.trim()) {
    normalized.file = candidate.file.trim();
  }
  const line = normalizeLine(candidate.line);
  if (typeof line === "number") {
    normalized.line = line;
  }
  return normalized;
}
function parseVerdict(raw) {
  if (raw === "pass" || raw === "fail" || raw === "warning") {
    return raw;
  }
  throw new Error("invalid validation verdict");
}
function normalizeValidationSummary(raw) {
  if (!isObjectRecord(raw)) {
    throw new Error("invalid validation payload");
  }
  const candidate = isObjectRecord(raw.validationSummary) ? raw.validationSummary : raw;
  const verdict = parseVerdict(candidate.verdict);
  if (typeof candidate.summary !== "string" || !candidate.summary.trim()) {
    throw new Error("invalid validation summary");
  }
  if (!Array.isArray(candidate.findings)) {
    throw new Error("invalid validation findings");
  }
  const findings = candidate.findings.map((finding, index) => normalizeFinding(finding, index));
  return {
    verdict,
    summary: candidate.summary.trim(),
    findings
  };
}
async function readJsonRecord2(filePath) {
  try {
    const content = await readFile2(filePath, "utf8");
    return JSON.parse(content);
  } catch (error) {
    if (error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}
async function writeJsonRecord2(filePath, payload) {
  await mkdir2(path3.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  await writeFile2(tempPath, `${JSON.stringify(payload, null, 2)}
`, "utf8");
  await rename2(tempPath, filePath);
}

class CodexAppServerValidatorAdapter {
  provider = "codex";
  options;
  constructor(options = {}) {
    this.options = options;
  }
  async startValidation(input) {
    const prompt = input.prompt.trim();
    if (!prompt) {
      throw new Error("prompt is required");
    }
    const runtime = await this.resolveRuntimePaths(input.workspaceRoot);
    const now = new Date().toISOString();
    const id = generateJobId2(runtime.workspaceHash);
    const queuedRecord = {
      id,
      role: "validator",
      provider: this.provider,
      status: "queued",
      input: {
        prompt,
        cwd: input.cwd,
        workspaceRoot: input.workspaceRoot
      },
      missionId: input.missionId,
      workspaceHash: runtime.workspaceHash,
      createdAt: now,
      updatedAt: now
    };
    await this.writeJobRecord(runtime, queuedRecord);
    const runningAt = new Date().toISOString();
    const runningRecord = {
      ...queuedRecord,
      status: "running",
      updatedAt: runningAt,
      startedAt: runningAt
    };
    await this.writeJobRecord(runtime, runningRecord);
    let finalStatus = "failed";
    try {
      const raw = await this.runSession()({
        ...input,
        prompt
      });
      const validationSummary = normalizeValidationSummary(raw);
      const finishedAt = new Date().toISOString();
      const completedRecord = {
        ...runningRecord,
        status: "completed",
        validationSummary,
        updatedAt: finishedAt,
        finishedAt
      };
      await this.writeJobRecord(runtime, completedRecord);
      finalStatus = completedRecord.status;
    } catch (error) {
      const finishedAt = new Date().toISOString();
      const failedRecord = {
        ...runningRecord,
        status: "failed",
        error: toErrorMessage2(error),
        updatedAt: finishedAt,
        finishedAt
      };
      await this.writeJobRecord(runtime, failedRecord);
      finalStatus = failedRecord.status;
    }
    return {
      jobId: id,
      status: finalStatus
    };
  }
  async getValidationResult(jobId) {
    const locator = parseJobHandle(jobId);
    const record = locator ? await readJsonRecord2(this.jobFileByWorkspaceHash(await this.resolveStateRootDir(), locator.workspaceHash, jobId)) : await readJsonRecord2(this.jobFile(await this.resolveRuntimePaths(), jobId));
    if (!record) {
      throw new Error(`job ${jobId} not found`);
    }
    return record;
  }
  runSession() {
    return this.options.runSession ?? (async () => {
      throw new Error("Codex validator runner is not configured");
    });
  }
  async resolveStateRootDir(workspaceRootHint) {
    if (this.options.stateRootDir) {
      return path3.resolve(this.options.stateRootDir);
    }
    const workspaceRoot = workspaceRootHint ? path3.resolve(workspaceRootHint) : this.options.workspaceRoot ? path3.resolve(this.options.workspaceRoot) : await resolveWorkspaceRoot(process.cwd());
    return path3.join(workspaceRoot, DEFAULT_RUNTIME_SUBDIR2);
  }
  async resolveRuntimePaths(workspaceRootHint) {
    const workspaceRoot = workspaceRootHint ? path3.resolve(workspaceRootHint) : this.options.workspaceRoot ? path3.resolve(this.options.workspaceRoot) : await resolveWorkspaceRoot(process.cwd());
    const workspaceHash = await hashWorkspaceRoot(workspaceRoot);
    const stateRootDir = await this.resolveStateRootDir(workspaceRoot);
    return {
      workspaceRoot,
      workspaceHash,
      jobsDir: path3.join(stateRootDir, workspaceHash, JOBS_SUBDIR2)
    };
  }
  jobFile(runtime, jobId) {
    return path3.join(runtime.jobsDir, `${encodeURIComponent(jobId)}.json`);
  }
  jobFileByWorkspaceHash(stateRootDir, workspaceHash, jobId) {
    return path3.join(stateRootDir, workspaceHash, JOBS_SUBDIR2, `${encodeURIComponent(jobId)}.json`);
  }
  async writeJobRecord(runtime, record) {
    await writeJsonRecord2(this.jobFile(runtime, record.id), record);
  }
}

// src/types/providers.ts
var WORKER_PROVIDERS = ["kimi"];
var VALIDATOR_PROVIDERS = ["codex"];
var DEFAULT_MISSION_PROVIDER_SELECTION = {
  worker: "kimi",
  validator: "codex"
};

// src/lib/providers.ts
function isWorkerProvider(value) {
  return WORKER_PROVIDERS.includes(value);
}
function isValidatorProvider(value) {
  return VALIDATOR_PROVIDERS.includes(value);
}
function normalizeMissionProviderSelection(selection) {
  const worker = selection?.worker ?? DEFAULT_MISSION_PROVIDER_SELECTION.worker;
  const validator = selection?.validator ?? DEFAULT_MISSION_PROVIDER_SELECTION.validator;
  if (!isWorkerProvider(worker)) {
    throw new Error(`unsupported worker provider: ${worker}. Available worker providers: ${WORKER_PROVIDERS.join(", ")}`);
  }
  if (!isValidatorProvider(validator)) {
    throw new Error(`unsupported validator provider: ${validator}. Available validator providers: ${VALIDATOR_PROVIDERS.join(", ")}`);
  }
  return {
    worker,
    validator
  };
}
function parseMissionProviderSelectionArgs(args) {
  if (args.length === 0) {
    return null;
  }
  if (args.length !== 2) {
    throw new Error("providers accepts either no arguments or `<worker> <validator>`.");
  }
  return normalizeMissionProviderSelection({
    worker: args[0]?.trim(),
    validator: args[1]?.trim()
  });
}
function listWorkerProviders() {
  return WORKER_PROVIDERS.join(", ");
}
function listValidatorProviders() {
  return VALIDATOR_PROVIDERS.join(", ");
}
function createWorkerAdapter(provider, options = {}) {
  switch (provider) {
    case "kimi":
      return new KimiCliWorkerAdapter({
        onStdoutChunk: options.onKimiStdoutChunk,
        onStderrChunk: options.onKimiStderrChunk
      });
  }
}
function createValidatorAdapter(provider, options = {}) {
  switch (provider) {
    case "codex":
      return new CodexAppServerValidatorAdapter({
        runSession: options.runCodexValidationSession
      });
  }
}

// src/lib/state.ts
var MISSIONS_DIR = "missions";
var TASKS_DIR = "tasks";
var PROVIDER_SELECTION_FILE = "provider-selection.json";
function sortByUpdatedAtDesc(records) {
  return [...records].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
function sortByCreatedAtAsc(records) {
  return [...records].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
function encodeId(id) {
  return encodeURIComponent(id);
}
async function readJsonRecord3(filePath) {
  try {
    const content = await readFile3(filePath, "utf8");
    return JSON.parse(content);
  } catch (error) {
    if (error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}
async function listJsonRecords(dirPath) {
  try {
    const entries = await readdir(dirPath, { withFileTypes: true });
    const files = entries.filter((entry) => entry.isFile() && entry.name.endsWith(".json")).map((entry) => path4.join(dirPath, entry.name));
    const records = await Promise.all(files.map((file) => readJsonRecord3(file)));
    const result = [];
    for (const record of records) {
      if (record !== null) {
        result.push(record);
      }
    }
    return result;
  } catch (error) {
    if (error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}
async function writeJsonRecord3(filePath, payload) {
  const dir = path4.dirname(filePath);
  await mkdir3(dir, { recursive: true });
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  await writeFile3(tempPath, `${JSON.stringify(payload, null, 2)}
`, "utf8");
  await rename3(tempPath, filePath);
}
function missionRecordFile(bucketDir, missionId) {
  return path4.join(bucketDir, MISSIONS_DIR, `${encodeId(missionId)}.json`);
}
function missionTasksDir(bucketDir, missionId) {
  return path4.join(bucketDir, TASKS_DIR, encodeId(missionId));
}
function taskRecordFile(bucketDir, missionId, taskId) {
  return path4.join(missionTasksDir(bucketDir, missionId), `${encodeId(taskId)}.json`);
}
function providerSelectionFile(bucketDir) {
  return path4.join(bucketDir, PROVIDER_SELECTION_FILE);
}
async function createRuntimeStateStore(options = {}) {
  const workspaceRoot = options.workspaceRoot ? path4.resolve(options.workspaceRoot) : await resolveWorkspaceRoot(process.cwd());
  const workspaceHash = await hashWorkspaceRoot(workspaceRoot);
  const stateRoot = options.stateRoot ? path4.resolve(options.stateRoot) : path4.join(workspaceRoot, ".claude-plugin", "runtime");
  const bucketDir = path4.join(stateRoot, workspaceHash);
  async function listMissions() {
    const missions = await listJsonRecords(path4.join(bucketDir, MISSIONS_DIR));
    return sortByUpdatedAtDesc(missions);
  }
  async function readMission(missionId) {
    return readJsonRecord3(missionRecordFile(bucketDir, missionId));
  }
  async function upsertMission(mission) {
    await writeJsonRecord3(missionRecordFile(bucketDir, mission.missionId), {
      ...mission,
      workspaceRoot,
      workspaceHash
    });
  }
  async function listTasks(missionId) {
    const tasks = await listJsonRecords(missionTasksDir(bucketDir, missionId));
    return sortByCreatedAtAsc(tasks);
  }
  async function readTask(missionId, taskId) {
    return readJsonRecord3(taskRecordFile(bucketDir, missionId, taskId));
  }
  async function upsertTask(task) {
    await writeJsonRecord3(taskRecordFile(bucketDir, task.missionId, task.taskId), task);
  }
  async function upsertTasks(tasks) {
    await Promise.all(tasks.map((task) => upsertTask(task)));
  }
  async function readProviderSelection() {
    const record = await readJsonRecord3(providerSelectionFile(bucketDir));
    return record ? normalizeMissionProviderSelection(record) : null;
  }
  async function getProviderSelection() {
    return normalizeMissionProviderSelection(await readProviderSelection());
  }
  async function upsertProviderSelection(selection) {
    await writeJsonRecord3(providerSelectionFile(bucketDir), normalizeMissionProviderSelection(selection));
  }
  await mkdir3(bucketDir, { recursive: true });
  return {
    workspaceRoot,
    workspaceHash,
    stateRoot,
    bucketDir,
    readMission,
    listMissions,
    upsertMission,
    readTask,
    listTasks,
    upsertTask,
    upsertTasks,
    readProviderSelection,
    getProviderSelection,
    upsertProviderSelection
  };
}

// src/lib/render.ts
var TASK_STATUS_ORDER = [
  "running",
  "blocked",
  "pending",
  "succeeded",
  "failed",
  "canceled"
];
function statusCount(tasks, status) {
  return tasks.filter((task) => task.status === status).length;
}
function sortTasks(tasks) {
  return [...tasks].sort((a, b) => {
    const byStatus = TASK_STATUS_ORDER.indexOf(a.status) - TASK_STATUS_ORDER.indexOf(b.status);
    if (byStatus !== 0) {
      return byStatus;
    }
    return a.createdAt.localeCompare(b.createdAt);
  });
}
function renderMissionStatus(input) {
  const tasks = sortTasks(input.tasks);
  const doneCount = tasks.filter((task) => task.status === "succeeded").length;
  const lines = [
    `Tasks: ${tasks.length} total | done ${doneCount} | running ${statusCount(tasks, "running")} | pending ${statusCount(tasks, "pending")} | blocked ${statusCount(tasks, "blocked")} | failed ${statusCount(tasks, "failed")} | canceled ${statusCount(tasks, "canceled")}`
  ];
  if (tasks.length === 0) {
    lines.push("- No tasks recorded yet.");
  } else {
    for (const task of tasks) {
      lines.push(`- [${task.status}] ${task.taskId} (${task.taskType}/${task.role}) ${task.title}`);
    }
  }
  lines.push(`Mission: ${input.mission.missionId} (${input.mission.status})`);
  lines.push(`Updated: ${input.mission.updatedAt}`);
  if (input.mission.result?.summary) {
    lines.push(`Result: ${input.mission.result.summary}`);
  }
  return lines.join(`
`);
}

// src/orchestrator/runner.ts
import { randomUUID as randomUUID4 } from "node:crypto";

// src/orchestrator/plan.ts
import { randomUUID as randomUUID3 } from "node:crypto";
function createTaskId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${randomUUID3().slice(0, 8)}`;
}
function serializeTaskDetail(detail) {
  return JSON.stringify(detail, null, 2);
}
function shiftIsoTimestamp(timestamp, offsetMs) {
  return new Date(new Date(timestamp).getTime() + offsetMs).toISOString();
}
function normalizeWhitespace(value) {
  return value.replace(/\s+/g, " ").trim();
}
function sanitizeMilestoneTitle(value) {
  return normalizeWhitespace(value).replace(/[。；;]+$/u, "").trim();
}
function extractMissionGoal(prompt) {
  const firstMilestoneIndex = prompt.search(/\b1[.)、]\s+/u);
  if (firstMilestoneIndex < 0) {
    return prompt;
  }
  const prefix = prompt.slice(0, firstMilestoneIndex).replace(/(?:任务列表|task list|tasks|milestones|steps)\s*[:：]\s*$/iu, "").trim();
  return prefix || prompt;
}
function extractNumberedMilestones(prompt) {
  const matches = [
    ...prompt.matchAll(/\b\d+[.)、]\s+([\s\S]*?)(?=(?:\s+\d+[.)、]\s+)|$)/gu)
  ];
  return matches.map((match) => sanitizeMilestoneTitle(match[1] ?? "")).filter((title) => title.length > 0);
}
function extractBulletedMilestones(prompt) {
  return prompt.split(/\r?\n/u).map((line) => line.match(/^\s*(?:[-*•]|\d+[.)、])\s+(.+)$/u)?.[1] ?? "").map((title) => sanitizeMilestoneTitle(title)).filter((title) => title.length > 0);
}
function milestoneProgressLabel(milestoneIndex, milestoneCount) {
  return `Milestone ${milestoneIndex}/${milestoneCount}`;
}
function milestoneTaskTitle(prefix, milestoneIndex, milestoneCount, milestoneTitle) {
  if (!prefix) {
    return `${milestoneProgressLabel(milestoneIndex, milestoneCount)}: ${milestoneTitle}`;
  }
  return `${prefix} milestone ${milestoneIndex}/${milestoneCount}: ${milestoneTitle}`;
}
function createWorkPrompt(missionGoal, milestoneIndex, milestoneCount, milestoneTitle) {
  return [
    "Mission worker task (work): implement only the current milestone in this workspace.",
    "",
    "Execution model:",
    "- Follow mission-orchestrator flow: work -> validate -> repair (if needed).",
    "- Do not jump to later milestones.",
    "- Keep changes scoped to this milestone.",
    "",
    "Scope:",
    `Mission goal: ${missionGoal.trim()}`,
    `Current milestone: ${milestoneTitle}`,
    `Milestone progress: ${milestoneIndex}/${milestoneCount}`,
    "",
    "Quality requirements:",
    "- Apply TDD for code changes (red -> green -> refactor).",
    "- Run targeted verification commands before handoff.",
    "- Record concrete evidence (commands, exit codes, and observations).",
    "- Report discovered issues and any unfinished non-blocking items explicitly."
  ].join(`
`);
}
function createValidationPrompt(missionGoal, milestoneIndex, milestoneCount, milestoneTitle) {
  return [
    "Mission validator task (validate): review the latest completed work for the current milestone.",
    "",
    "Validation scope:",
    `Mission goal: ${missionGoal.trim()}`,
    `Current milestone: ${milestoneTitle}`,
    `Milestone progress: ${milestoneIndex}/${milestoneCount}`,
    "",
    "Output contract:",
    "- Return validationSummary with verdict, summary, and findings.",
    "- Use verdict pass only when no actionable issues remain.",
    "- Use verdict warning for non-blocking follow-ups.",
    "- Use verdict fail for blocking defects that require repair.",
    "- Include file and line when possible for each finding."
  ].join(`
`);
}
function createRepairPrompt(summary, taskDetail) {
  const findings = summary.findings.length ? summary.findings.map((finding, index) => {
    const location = finding.file && finding.line ? ` (${finding.file}:${finding.line})` : finding.file ? ` (${finding.file})` : "";
    return `${index + 1}. [${finding.severity}] ${finding.title}${location}: ${finding.detail}`;
  }).join(`
`) : "No findings were provided.";
  return [
    "Mission worker repair task: address validator findings for the current milestone.",
    "Follow mission-orchestrator flow and prepare output for validator rerun.",
    taskDetail?.missionGoal ? `Mission goal: ${taskDetail.missionGoal}` : "",
    taskDetail?.milestoneTitle ? `Current milestone: ${taskDetail.milestoneTitle}` : "",
    taskDetail?.milestoneIndex && taskDetail.milestoneCount ? `Milestone progress: ${taskDetail.milestoneIndex}/${taskDetail.milestoneCount}` : "",
    `Validation verdict: ${summary.verdict}`,
    `Validation summary: ${summary.summary}`,
    "Findings:",
    findings
  ].filter(Boolean).join(`
`);
}
function serializeMilestoneDetail(prompt, missionGoal, milestoneIndex, milestoneCount, milestoneTitle, extra = {}) {
  return serializeTaskDetail({
    prompt,
    missionGoal,
    milestoneIndex,
    milestoneCount,
    milestoneTitle,
    ...extra
  });
}
function buildMissionPlan(prompt) {
  const normalizedPrompt = prompt.trim();
  if (!normalizedPrompt) {
    throw new Error("prompt is required");
  }
  const numberedMilestones = extractNumberedMilestones(normalizedPrompt);
  const bulletedMilestones = numberedMilestones.length > 1 ? [] : extractBulletedMilestones(normalizedPrompt);
  const milestoneTitles = numberedMilestones.length > 1 ? numberedMilestones : bulletedMilestones.length > 1 ? bulletedMilestones : [normalizeWhitespace(normalizedPrompt)];
  return {
    goal: extractMissionGoal(normalizedPrompt),
    milestones: milestoneTitles.map((title, index) => ({
      index: index + 1,
      title
    })),
    nextMilestoneIndex: Math.min(1, milestoneTitles.length)
  };
}
function buildMilestoneTasks(missionId, plan, milestonePosition, options = {}) {
  const milestone = plan.milestones[milestonePosition];
  if (!milestone) {
    throw new Error(`milestone ${milestonePosition + 1} is not available`);
  }
  const now = options.now ?? new Date().toISOString();
  const validateAt = shiftIsoTimestamp(now, 1);
  const workTaskId = createTaskId("work");
  const providers = options.providers ?? DEFAULT_MISSION_PROVIDER_SELECTION;
  const milestoneCount = plan.milestones.length;
  return [
    {
      missionId,
      taskId: workTaskId,
      taskType: "work",
      role: providers.worker,
      status: "pending",
      title: milestoneTaskTitle("", milestone.index, milestoneCount, milestone.title),
      detail: serializeMilestoneDetail(createWorkPrompt(plan.goal, milestone.index, milestoneCount, milestone.title), plan.goal, milestone.index, milestoneCount, milestone.title),
      createdAt: now,
      updatedAt: now
    },
    {
      missionId,
      taskId: createTaskId("validate"),
      taskType: "validate",
      role: providers.validator,
      status: "pending",
      title: milestoneTaskTitle("Validate", milestone.index, milestoneCount, milestone.title),
      detail: serializeMilestoneDetail(createValidationPrompt(plan.goal, milestone.index, milestoneCount, milestone.title), plan.goal, milestone.index, milestoneCount, milestone.title, {
        sourceTaskId: workTaskId,
        notes: "validator waits for the latest completed work task"
      }),
      createdAt: validateAt,
      updatedAt: validateAt
    }
  ];
}
function parseTaskDetail(detail) {
  if (!detail) {
    return null;
  }
  try {
    const parsed = JSON.parse(detail);
    if (typeof parsed.prompt !== "string" || !parsed.prompt.trim()) {
      return null;
    }
    return {
      ...parsed,
      prompt: parsed.prompt.trim()
    };
  } catch {
    return {
      prompt: detail
    };
  }
}
function queueFollowUpAfterValidation(missionId, summary, options = {}) {
  const now = options.now ?? new Date().toISOString();
  const providers = options.providers ?? DEFAULT_MISSION_PROVIDER_SELECTION;
  const taskDetail = options.taskDetail;
  const repairIteration = (taskDetail?.repairIteration ?? 0) + 1;
  const title = taskDetail?.milestoneIndex && taskDetail.milestoneCount && taskDetail.milestoneTitle ? `repair milestone ${taskDetail.milestoneIndex}/${taskDetail.milestoneCount}: ${taskDetail.milestoneTitle}` : "repair validation findings";
  return [
    {
      missionId,
      taskId: createTaskId("repair"),
      taskType: "work",
      role: providers.worker,
      status: "pending",
      title,
      detail: serializeTaskDetail({
        prompt: createRepairPrompt(summary, taskDetail),
        summary: summary.summary,
        validationSummary: summary,
        missionGoal: taskDetail?.missionGoal,
        milestoneIndex: taskDetail?.milestoneIndex,
        milestoneCount: taskDetail?.milestoneCount,
        milestoneTitle: taskDetail?.milestoneTitle,
        repairIteration
      }),
      createdAt: now,
      updatedAt: now
    }
  ];
}

// src/orchestrator/runner.ts
var TERMINAL_MISSION_STATUSES = new Set([
  "succeeded",
  "failed",
  "canceled"
]);
var BLOCKING_TASK_STATUSES = new Set([
  "pending",
  "running",
  "blocked"
]);
var TERMINAL_TASK_STATUSES = new Set([
  "succeeded",
  "failed",
  "canceled"
]);
function createMissionId() {
  return `mission-${Date.now().toString(36)}-${randomUUID4().slice(0, 8)}`;
}
function clock(now) {
  return (now ?? (() => new Date().toISOString()))();
}
function toErrorMessage3(error) {
  return error instanceof Error ? error.message : String(error);
}
function serializeTaskDetail2(detail) {
  return JSON.stringify(detail, null, 2);
}
function taskPrompt(task) {
  return parseTaskDetail(task.detail)?.prompt?.trim() || task.title;
}
function summarizeValidation(summary) {
  if (summary.findings.length === 0) {
    return summary.summary;
  }
  return [
    summary.summary,
    ...summary.findings.map((finding, index) => {
      const filePart = finding.file && finding.line ? ` (${finding.file}:${finding.line})` : finding.file ? ` (${finding.file})` : "";
      return `${index + 1}. [${finding.severity}] ${finding.title}${filePart}: ${finding.detail}`;
    })
  ].join(`
`);
}
function createValidateTaskFromWork(missionId, sourceTask, output, providers, now) {
  const detail = parseTaskDetail(sourceTask.detail);
  const milestoneIndex = detail?.milestoneIndex;
  const milestoneCount = detail?.milestoneCount;
  const milestoneTitle = detail?.milestoneTitle;
  const repairIteration = detail?.repairIteration;
  const prompt = [
    "Mission validator task (validate): review the latest completed work for the current milestone.",
    detail?.missionGoal ? `Mission goal: ${detail.missionGoal}` : "",
    milestoneTitle ? `Current milestone: ${milestoneTitle}` : "",
    milestoneIndex && milestoneCount ? `Milestone progress: ${milestoneIndex}/${milestoneCount}` : "",
    `Source task: ${sourceTask.taskId}`,
    output ? `Worker output:
${output}` : "Worker output was not captured.",
    detail?.prompt ? `Original worker prompt:
${detail.prompt}` : "",
    "",
    "Output contract:",
    "- Return validationSummary with verdict, summary, and findings.",
    "- Use verdict pass only when no actionable issues remain.",
    "- Use verdict warning for non-blocking follow-ups.",
    "- Use verdict fail for blocking defects that require repair.",
    "- Include file and line when possible for each finding."
  ].filter(Boolean).join(`

`);
  return {
    missionId,
    taskId: `validate-${Date.now().toString(36)}-${randomUUID4().slice(0, 8)}`,
    taskType: "validate",
    role: providers.validator,
    status: "pending",
    title: milestoneIndex && milestoneCount && milestoneTitle ? `Validate milestone ${milestoneIndex}/${milestoneCount}${repairIteration ? ` repair ${repairIteration}` : ""}: ${milestoneTitle}` : "Validate repaired work",
    detail: serializeTaskDetail2({
      prompt,
      sourceTaskId: sourceTask.taskId,
      workerOutput: output,
      missionGoal: detail?.missionGoal,
      milestoneIndex,
      milestoneCount,
      milestoneTitle,
      repairIteration
    }),
    createdAt: now,
    updatedAt: now
  };
}
function nextExecutableTask(tasks) {
  for (let index = 0;index < tasks.length; index += 1) {
    const task = tasks[index];
    if (task.status !== "pending") {
      continue;
    }
    const hasBlockingPreviousTask = tasks.slice(0, index).some((candidate) => BLOCKING_TASK_STATUSES.has(candidate.status));
    if (hasBlockingPreviousTask) {
      return null;
    }
    return task;
  }
  return null;
}
function queuePlannedMilestoneTasks(mission, providers, now) {
  const plan = mission.plan;
  if (!plan || plan.nextMilestoneIndex >= plan.milestones.length) {
    return {
      mission: {
        ...mission,
        status: "running",
        updatedAt: now
      },
      createdTasks: []
    };
  }
  const createdTasks = buildMilestoneTasks(mission.missionId, plan, plan.nextMilestoneIndex, {
    now,
    providers
  });
  return {
    mission: {
      ...mission,
      status: "running",
      updatedAt: now,
      plan: {
        ...plan,
        nextMilestoneIndex: plan.nextMilestoneIndex + 1
      }
    },
    createdTasks
  };
}
async function persistMissionAndTasks(store, mission, tasks) {
  await store.upsertMission(mission);
  await store.upsertTasks(tasks);
}
async function completeMission(store, mission, status, summary, now) {
  const nextMission = {
    ...mission,
    status,
    updatedAt: now,
    result: {
      summary,
      finishedAt: now
    }
  };
  await store.upsertMission(nextMission);
  return nextMission;
}
function withTaskJobDetail(task, job, now) {
  const previous = parseTaskDetail(task.detail);
  return {
    ...task,
    updatedAt: now,
    detail: serializeTaskDetail2({
      ...previous,
      prompt: taskPrompt(task),
      jobId: job.id,
      jobStatus: job.status,
      error: job.error,
      workerOutput: job.output?.rawText,
      validationSummary: "validationSummary" in job ? job.validationSummary : previous?.validationSummary
    })
  };
}
function withTaskErrorDetail(task, error, now) {
  const previous = parseTaskDetail(task.detail);
  return {
    ...task,
    updatedAt: now,
    detail: serializeTaskDetail2({
      ...previous,
      prompt: taskPrompt(task),
      error: toErrorMessage3(error)
    })
  };
}
async function bootstrapMission(input) {
  const normalizedPrompt = input.prompt.trim();
  if (!normalizedPrompt) {
    throw new Error("start requires a mission prompt.");
  }
  const now = clock(input.now);
  const providers = normalizeMissionProviderSelection(input.providers);
  const plan = buildMissionPlan(normalizedPrompt);
  const mission = {
    missionId: createMissionId(),
    workspaceHash: input.store.workspaceHash,
    workspaceRoot: input.store.workspaceRoot,
    providers,
    plan,
    status: "running",
    createdAt: now,
    updatedAt: now
  };
  const tasks = buildMilestoneTasks(mission.missionId, plan, 0, { now, providers });
  await persistMissionAndTasks(input.store, mission, tasks);
  return {
    mission,
    tasks
  };
}
async function getMissionExecutionState(store, missionId) {
  const mission = await store.readMission(missionId);
  if (!mission) {
    throw new Error(`Mission ${missionId} not found.`);
  }
  const tasks = await store.listTasks(missionId);
  return {
    mission,
    tasks,
    nextTask: nextExecutableTask(tasks)
  };
}
async function runWorkTask(mission, tasks, task, input, now) {
  const runningTask = {
    ...task,
    status: "running",
    updatedAt: now
  };
  await input.store.upsertTask(runningTask);
  let job;
  try {
    const start = await input.worker.startTask({
      missionId: mission.missionId,
      workspaceRoot: input.store.workspaceRoot,
      cwd: input.store.workspaceRoot,
      prompt: taskPrompt(task)
    });
    job = await input.worker.getTaskResult(start.jobId);
  } catch (error) {
    const finishedAt2 = clock(input.now);
    const failedTask = {
      ...withTaskErrorDetail(runningTask, error, finishedAt2),
      status: "failed"
    };
    await input.store.upsertTask(failedTask);
    const failedMission = await completeMission(input.store, mission, "failed", `Work task ${task.taskId} failed: ${toErrorMessage3(error)}`, finishedAt2);
    return {
      mission: failedMission,
      tasks: await input.store.listTasks(mission.missionId),
      advancedTask: failedTask,
      createdTasks: [],
      nextTask: null
    };
  }
  const finishedAt = clock(input.now);
  if (job.status !== "completed") {
    const failedTask = {
      ...withTaskJobDetail(runningTask, job, finishedAt),
      status: "failed"
    };
    await input.store.upsertTask(failedTask);
    const failedMission = await completeMission(input.store, mission, "failed", `Work task ${task.taskId} failed: ${job.error ?? job.status}`, finishedAt);
    return {
      mission: failedMission,
      tasks: await input.store.listTasks(mission.missionId),
      advancedTask: failedTask,
      createdTasks: [],
      nextTask: null
    };
  }
  const succeededTask = {
    ...withTaskJobDetail(runningTask, job, finishedAt),
    status: "succeeded"
  };
  const providers = normalizeMissionProviderSelection(mission.providers);
  const currentIndex = tasks.findIndex((candidate) => candidate.taskId === task.taskId);
  const existingNextValidate = tasks.slice(currentIndex + 1).find((candidate) => candidate.taskType === "validate" && candidate.status === "pending");
  const createdTasks = existingNextValidate ? [] : [
    createValidateTaskFromWork(mission.missionId, succeededTask, job.output?.rawText, providers, finishedAt)
  ];
  const runningMission = {
    ...mission,
    status: "running",
    updatedAt: finishedAt
  };
  await persistMissionAndTasks(input.store, runningMission, [succeededTask, ...createdTasks]);
  const latestTasks = await input.store.listTasks(mission.missionId);
  return {
    mission: runningMission,
    tasks: latestTasks,
    advancedTask: succeededTask,
    createdTasks,
    nextTask: nextExecutableTask(latestTasks)
  };
}
async function runValidateTask(mission, task, input, now) {
  const runningTask = {
    ...task,
    status: "running",
    updatedAt: now
  };
  await input.store.upsertTask(runningTask);
  let job;
  try {
    const start = await input.validator.startValidation({
      missionId: mission.missionId,
      workspaceRoot: input.store.workspaceRoot,
      cwd: input.store.workspaceRoot,
      prompt: taskPrompt(task)
    });
    job = await input.validator.getValidationResult(start.jobId);
  } catch (error) {
    const finishedAt2 = clock(input.now);
    const failedTask = {
      ...withTaskErrorDetail(runningTask, error, finishedAt2),
      status: "failed"
    };
    await input.store.upsertTask(failedTask);
    const failedMission = await completeMission(input.store, mission, "failed", `Validation task ${task.taskId} failed: ${toErrorMessage3(error)}`, finishedAt2);
    return {
      mission: failedMission,
      tasks: await input.store.listTasks(mission.missionId),
      advancedTask: failedTask,
      createdTasks: [],
      nextTask: null
    };
  }
  const finishedAt = clock(input.now);
  if (job.status !== "completed" || !job.validationSummary) {
    const failedTask = {
      ...withTaskJobDetail(runningTask, job, finishedAt),
      status: "failed"
    };
    await input.store.upsertTask(failedTask);
    const failedMission = await completeMission(input.store, mission, "failed", `Validation task ${task.taskId} failed: ${job.error ?? "missing validation summary"}`, finishedAt);
    return {
      mission: failedMission,
      tasks: await input.store.listTasks(mission.missionId),
      advancedTask: failedTask,
      createdTasks: [],
      nextTask: null
    };
  }
  if (job.validationSummary.verdict === "pass") {
    const succeededTask = {
      ...withTaskJobDetail(runningTask, job, finishedAt),
      status: "succeeded"
    };
    const providers = normalizeMissionProviderSelection(mission.providers);
    const queued = queuePlannedMilestoneTasks(mission, providers, finishedAt);
    if (queued.createdTasks.length > 0) {
      await persistMissionAndTasks(input.store, queued.mission, [
        succeededTask,
        ...queued.createdTasks
      ]);
      const latestTasks2 = await input.store.listTasks(mission.missionId);
      return {
        mission: queued.mission,
        tasks: latestTasks2,
        advancedTask: succeededTask,
        createdTasks: queued.createdTasks,
        nextTask: nextExecutableTask(latestTasks2)
      };
    }
    await input.store.upsertTask(succeededTask);
    const succeededMission = await completeMission(input.store, mission, "succeeded", job.validationSummary.summary, finishedAt);
    return {
      mission: succeededMission,
      tasks: await input.store.listTasks(mission.missionId),
      advancedTask: succeededTask,
      createdTasks: [],
      nextTask: null
    };
  }
  const completedTask = {
    ...withTaskJobDetail(runningTask, job, finishedAt),
    status: "succeeded"
  };
  const createdTasks = queueFollowUpAfterValidation(mission.missionId, job.validationSummary, {
    now: finishedAt,
    providers: normalizeMissionProviderSelection(mission.providers),
    taskDetail: parseTaskDetail(task.detail)
  });
  const runningMission = {
    ...mission,
    status: "running",
    updatedAt: finishedAt,
    result: {
      summary: summarizeValidation(job.validationSummary)
    }
  };
  await persistMissionAndTasks(input.store, runningMission, [completedTask, ...createdTasks]);
  const latestTasks = await input.store.listTasks(mission.missionId);
  return {
    mission: runningMission,
    tasks: latestTasks,
    advancedTask: completedTask,
    createdTasks,
    nextTask: nextExecutableTask(latestTasks)
  };
}
async function resumeMission(input) {
  const mission = await input.store.readMission(input.missionId);
  if (!mission) {
    throw new Error(`Mission ${input.missionId} not found.`);
  }
  const tasks = await input.store.listTasks(input.missionId);
  const nextTask = nextExecutableTask(tasks);
  if (TERMINAL_MISSION_STATUSES.has(mission.status) || !nextTask) {
    return {
      mission,
      tasks,
      advancedTask: null,
      createdTasks: [],
      nextTask
    };
  }
  const now = clock(input.now);
  if (nextTask.taskType === "work") {
    return runWorkTask(mission, tasks, nextTask, input, now);
  }
  return runValidateTask(mission, nextTask, input, now);
}
function missionNeedsValidationSupport(task) {
  return task?.taskType === "validate" && task.status === "pending";
}

// src/main.ts
var VALIDATOR_RUNNER_ENV = "MISSION_CODEX_VALIDATOR_RUNNER";
var CODEX_BINARY_ENV = "CODEX_BINARY";
var HEARTBEAT_INTERVAL_ENV = "MISSION_HEARTBEAT_INTERVAL_MS";
var TERMINAL_MISSION_STATUSES2 = new Set(["succeeded", "failed", "canceled"]);
var DEFAULT_MISSION_HEARTBEAT_INTERVAL_MS = 15000;
var MISSION_HEARTBEAT_INTERVAL_MS = parseHeartbeatIntervalMs();
function parseHeartbeatIntervalMs() {
  const raw = process.env[HEARTBEAT_INTERVAL_ENV]?.trim();
  if (!raw) {
    return DEFAULT_MISSION_HEARTBEAT_INTERVAL_MS;
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_MISSION_HEARTBEAT_INTERVAL_MS;
  }
  return parsed;
}
function renderUsage() {
  return [
    "Mission runtime companion",
    "",
    "Usage:",
    "  mission-companion <subcommand> [args] [--stdin]",
    "",
    "Subcommands:",
    "  setup",
    "  status [mission-id]",
    "  result [mission-id]",
    "  cancel <mission-id>",
    "  start <mission-prompt>",
    "  providers [--worker <provider>] [--validator <provider>]",
    "  resume [mission-id]",
    "",
    "Notes:",
    "  - `start` bootstraps a mission then auto-advances work/validate tasks.",
    "  - `resume` advances one runnable task; if mission id is omitted it targets the latest active mission."
  ].join(`
`);
}
function createMissionProgressReporter() {
  return (line) => {
    process.stderr.write(`${line}
`);
  };
}
function reportProgress(reporter, line) {
  if (!reporter) {
    return;
  }
  reporter(line);
}
function parseStdinArgument(raw) {
  return raw.split(/\s+/).map((token) => token.trim()).filter((token) => token.length > 0);
}
async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}
async function parseArgs(argv) {
  const [subcommand, ...rest] = argv;
  if (!subcommand) {
    throw new Error(`mission runtime bootstrap requires a subcommand
${renderUsage()}`);
  }
  if (subcommand === "help" || subcommand === "--help" || subcommand === "-h") {
    return { subcommand: "help", args: [] };
  }
  const stdinFlagIndex = rest.indexOf("--stdin");
  if (stdinFlagIndex < 0) {
    return { subcommand, args: rest };
  }
  const before = rest.slice(0, stdinFlagIndex);
  const after = rest.slice(stdinFlagIndex + 1);
  const stdinPayload = await readStdin();
  const stdinArgs = parseStdinArgument(stdinPayload);
  return { subcommand, args: [...before, ...stdinArgs, ...after] };
}
async function renderSetup() {
  const store = await createRuntimeStateStore();
  const kimiAvailability = await createWorkerAdapter("kimi").inspectAvailability();
  const kimiLine = kimiAvailability.available ? `- kimi worker: available (local cli, ${kimiAvailability.message})` : `- kimi worker: unavailable (local cli, ${kimiAvailability.message})`;
  const validatorSupport = await inspectValidatorSupport();
  const validatorLine = validatorSupport.available ? `- codex validator: available (${validatorSupport.message})` : `- codex validator: unavailable (${validatorSupport.message})`;
  const providerSelection = await store.getProviderSelection();
  return [
    "Mission runtime setup",
    "Providers:",
    "- claude orchestrator: available (runtime-local)",
    kimiLine,
    validatorLine,
    "Selected defaults:",
    `- worker: ${providerSelection.worker}`,
    `- validator: ${providerSelection.validator}`
  ].join(`
`);
}
function configuredValidatorRunner() {
  const candidate = process.env[VALIDATOR_RUNNER_ENV]?.trim();
  return candidate ? candidate : null;
}
function configuredCodexBinary() {
  const candidate = process.env[CODEX_BINARY_ENV]?.trim();
  return candidate ? candidate : "codex";
}
function resolveConfiguredValidatorRunnerCommand() {
  const runner = configuredValidatorRunner();
  if (!runner) {
    return null;
  }
  if (/\.(?:[cm]?js|ts)$/i.test(runner)) {
    return {
      command: "bun",
      args: [runner]
    };
  }
  return {
    command: runner,
    args: []
  };
}
async function collectChildOutput(child, options = {}) {
  const { stdinPayload, onStdoutChunk, onStderrChunk } = options;
  const stdoutChunks = [];
  const stderrChunks = [];
  child.stdout?.on("data", (chunk) => {
    const buffered = Buffer.from(chunk);
    stdoutChunks.push(buffered);
    if (onStdoutChunk) {
      onStdoutChunk(buffered.toString("utf8"));
    }
  });
  child.stderr?.on("data", (chunk) => {
    const buffered = Buffer.from(chunk);
    stderrChunks.push(buffered);
    if (onStderrChunk) {
      onStderrChunk(buffered.toString("utf8"));
    }
  });
  const exitResult = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code, signal) => resolve({ code, signal }));
    if (stdinPayload === undefined) {
      child.stdin?.end();
      return;
    }
    child.stdin?.end(stdinPayload);
  });
  return {
    code: exitResult.code,
    signal: exitResult.signal,
    stdout: Buffer.concat(stdoutChunks).toString("utf8").trim(),
    stderr: Buffer.concat(stderrChunks).toString("utf8").trim()
  };
}
async function inspectDefaultCodexSupport() {
  try {
    const child = spawn2(configuredCodexBinary(), ["login", "status"], {
      cwd: process.cwd(),
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"]
    });
    const outcome = await collectChildOutput(child);
    if (outcome.code === 0) {
      return {
        available: true,
        mode: "default",
        message: `default codex cli, ${outcome.stdout || "logged in"}`
      };
    }
    return {
      available: false,
      mode: "default",
      message: outcome.stderr || outcome.stdout || `run \`codex login status\` successfully or set ${VALIDATOR_RUNNER_ENV} to override`
    };
  } catch (error) {
    return {
      available: false,
      mode: "default",
      message: `${configuredCodexBinary()} not available (${error instanceof Error ? error.message : String(error)}). Set ${VALIDATOR_RUNNER_ENV} to override.`
    };
  }
}
async function inspectValidatorSupport() {
  const runner = configuredValidatorRunner();
  if (runner) {
    return {
      available: true,
      mode: "configured",
      message: `runner: ${runner}`
    };
  }
  return inspectDefaultCodexSupport();
}
async function runConfiguredValidatorSession(input) {
  const command = resolveConfiguredValidatorRunnerCommand();
  if (!command) {
    throw new Error(`validator runner is not configured: set ${VALIDATOR_RUNNER_ENV}`);
  }
  const child = spawn2(command.command, command.args, {
    cwd: input.cwd,
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"]
  });
  const outcome = await collectChildOutput(child, {
    stdinPayload: `${JSON.stringify(input)}
`,
    onStderrChunk: (chunk) => {
      process.stderr.write(chunk);
    }
  });
  if (outcome.code !== 0) {
    throw new Error(outcome.stderr || `validator runner exited with code ${outcome.code}${outcome.signal ? ` (${outcome.signal})` : ""}`);
  }
  if (!outcome.stdout) {
    throw new Error("validator runner returned no output");
  }
  return JSON.parse(outcome.stdout);
}
function buildDefaultCodexValidatorPrompt(input) {
  return [
    "You are the default Codex validator runner for the Claude mission plugin.",
    "Review the current workspace and the validation request below.",
    "Follow mission-orchestrator validator behavior: validate current scope only, return actionable findings for any repair loop.",
    "Return exactly one JSON object and nothing else.",
    'JSON shape: {"verdict":"pass|fail|warning","summary":"string","findings":[{"severity":"critical|high|medium|low","title":"string","detail":"string","file":"optional","line":123}]}',
    "Rules:",
    "- Use verdict `pass` only when no actionable issues remain.",
    "- Use verdict `warning` for non-blocking follow-up issues.",
    "- Use verdict `fail` for blocking problems that require repair work.",
    "- Use an empty findings array only when verdict is `pass`.",
    "",
    "Validation request:",
    input.prompt
  ].join(`
`);
}
async function runDefaultCodexValidatorSession(input) {
  const tempDir = await mkdtemp(path5.join(tmpdir(), "mission-codex-validator-"));
  const lastMessagePath = path5.join(tempDir, "last-message.json");
  try {
    const child = spawn2(configuredCodexBinary(), [
      "exec",
      "-C",
      input.cwd,
      "--skip-git-repo-check",
      "-s",
      "read-only",
      "-o",
      lastMessagePath,
      buildDefaultCodexValidatorPrompt(input)
    ], {
      cwd: input.cwd,
      env: process.env,
      stdio: ["ignore", "ignore", "pipe"]
    });
    const outcome = await collectChildOutput(child, {
      onStderrChunk: (chunk) => {
        process.stderr.write(chunk);
      }
    });
    if (outcome.code !== 0) {
      throw new Error(outcome.stderr || `codex default validator exited with code ${outcome.code}${outcome.signal ? ` (${outcome.signal})` : ""}`);
    }
    const lastMessage = (await readFile4(lastMessagePath, "utf8")).trim();
    if (!lastMessage) {
      throw new Error("codex default validator returned no output");
    }
    return JSON.parse(lastMessage);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
async function runValidatorSession(input) {
  if (configuredValidatorRunner()) {
    return runConfiguredValidatorSession(input);
  }
  return runDefaultCodexValidatorSession(input);
}
async function runStatus(args) {
  const store = await createRuntimeStateStore();
  const missionId = args[0];
  const mission = missionId ? await store.readMission(missionId) : (await store.listMissions())[0] ?? null;
  if (!mission) {
    return "No mission found in current workspace.";
  }
  const tasks = await store.listTasks(mission.missionId);
  return renderMissionStatus({ mission, tasks });
}
async function runResult(args) {
  const store = await createRuntimeStateStore();
  const missionId = args[0];
  const mission = missionId ? await store.readMission(missionId) : (await store.listMissions())[0] ?? null;
  if (!mission) {
    return "No mission result available yet.";
  }
  if (!mission.result?.summary) {
    return `Mission ${mission.missionId} has no result yet.`;
  }
  return `Mission ${mission.missionId} result: ${mission.result.summary}`;
}
async function runCancel(args) {
  const store = await createRuntimeStateStore();
  const missionId = args[0];
  if (!missionId) {
    return "cancel requires a mission id.";
  }
  const mission = await store.readMission(missionId);
  if (!mission) {
    return `Mission ${missionId} not found; nothing canceled.`;
  }
  if (mission.status === "succeeded" || mission.status === "failed" || mission.status === "canceled") {
    return `Mission ${missionId} already ${mission.status}; nothing canceled.`;
  }
  const now = new Date().toISOString();
  const tasks = await store.listTasks(missionId);
  const pendingStatuses = new Set([
    "pending",
    "running",
    "blocked"
  ]);
  const unfinishedTasks = tasks.filter((task) => pendingStatuses.has(task.status));
  await Promise.all(unfinishedTasks.map((task) => store.upsertTask({
    ...task,
    status: "canceled",
    updatedAt: now
  })));
  await store.upsertMission({
    ...mission,
    status: "canceled",
    updatedAt: now
  });
  return `Mission ${missionId} canceled.`;
}
async function runStart(args) {
  const prompt = args.join(" ").trim();
  if (!prompt) {
    return "start requires a mission prompt.";
  }
  const store = await createRuntimeStateStore();
  const providers = await store.getProviderSelection();
  const result = await bootstrapMission({
    prompt,
    store,
    providers
  });
  const lines = [
    `Mission bootstrapped: ${result.mission.missionId}`,
    `Providers: worker ${result.mission.providers?.worker} | validator ${result.mission.providers?.validator}`,
    `Milestones planned: ${result.mission.plan?.milestones.length ?? 1}`,
    ...result.tasks.map((task) => `- ${task.taskId} (${task.taskType}/${task.role}) ${task.status} ${task.title}`)
  ];
  const progress = createMissionProgressReporter();
  for (const line of lines) {
    reportProgress(progress, line);
  }
  return runMissionLoop(result.mission.missionId, store, lines, progress);
}
async function runProviders(args) {
  const store = await createRuntimeStateStore();
  const selection = parseMissionProviderSelectionArgs(args);
  if (selection) {
    await store.upsertProviderSelection(selection);
    return [
      "Mission provider defaults updated.",
      `- worker: ${selection.worker}`,
      `- validator: ${selection.validator}`
    ].join(`
`);
  }
  const current = await store.getProviderSelection();
  return [
    "Mission provider defaults",
    `- worker: ${current.worker}`,
    `- validator: ${current.validator}`,
    `Available worker providers: ${listWorkerProviders()}`,
    `Available validator providers: ${listValidatorProviders()}`
  ].join(`
`);
}
async function runResume(args) {
  const store = await createRuntimeStateStore();
  const requestedMissionId = args[0]?.trim() ?? "";
  const missionId = requestedMissionId.length > 0 ? requestedMissionId : await resolveLatestActiveMissionId(store);
  if (!missionId) {
    return "resume requires a mission id or an active mission in this workspace.";
  }
  const execution = await getMissionExecutionState(store, missionId);
  const providers = execution.mission.providers ?? await store.getProviderSelection();
  const validatorSupport = await inspectValidatorSupport();
  if (missionNeedsValidationSupport(execution.nextTask) && !validatorSupport.available) {
    return [
      `Mission ${missionId} is blocked on validate task ${execution.nextTask.taskId}.`,
      `Codex validator is unavailable (${validatorSupport.message}). Install/login Codex CLI or set ${VALIDATOR_RUNNER_ENV} to a local runner script or binary to continue.`,
      renderMissionStatus({
        mission: execution.mission,
        tasks: execution.tasks
      })
    ].join(`
`);
  }
  const worker = createWorkerAdapter(providers.worker, {
    onKimiStdoutChunk: (chunk) => {
      process.stderr.write(chunk);
    },
    onKimiStderrChunk: (chunk) => {
      process.stderr.write(chunk);
    }
  });
  const validator = createValidatorAdapter(providers.validator, {
    runCodexValidationSession: runValidatorSession
  });
  const progress = createMissionProgressReporter();
  const lines = [];
  appendProviderInvocationLine(lines, execution.nextTask, progress);
  const result = await runStepWithHeartbeat(execution.nextTask, progress, () => resumeMission({
    missionId,
    store,
    worker,
    validator
  }));
  if (!result.advancedTask) {
    const emptyLine = `Mission ${missionId} has no executable task to advance.`;
    const status = renderMissionStatus({
      mission: result.mission,
      tasks: result.tasks
    });
    lines.push(emptyLine, status);
    reportProgress(progress, emptyLine);
    reportProgress(progress, status);
    return lines.join(`
`);
  }
  appendAdvanceLines(lines, result, progress);
  const missionStatus = renderMissionStatus({
    mission: result.mission,
    tasks: result.tasks
  });
  lines.push(missionStatus);
  reportProgress(progress, missionStatus);
  return lines.join(`
`);
}
async function resolveLatestActiveMissionId(store) {
  const missions = await store.listMissions();
  const active = missions.find((mission) => !TERMINAL_MISSION_STATUSES2.has(mission.status));
  return active?.missionId ?? null;
}
function appendAdvanceLines(lines, result, progress) {
  if (!result.advancedTask) {
    return;
  }
  const advancedLine = `Advanced task: ${result.advancedTask.taskId} (${result.advancedTask.taskType}/${result.advancedTask.role}) -> ${result.advancedTask.status}`;
  lines.push(advancedLine);
  reportProgress(progress, advancedLine);
  if (result.createdTasks.length > 0) {
    const queuedLines = result.createdTasks.map((task) => `Queued task: ${task.taskId} (${task.taskType}/${task.role}) ${task.status}`);
    lines.push(...queuedLines);
    for (const line of queuedLines) {
      reportProgress(progress, line);
    }
  }
}
function appendProviderInvocationLine(lines, task, progress) {
  if (!task) {
    return;
  }
  const line = `Calling ${task.role}: ${task.taskId} (${task.taskType}) ${task.title}`;
  lines.push(line);
  reportProgress(progress, line);
}
function formatMissionHeartbeat(task, elapsedSeconds) {
  return `Task still running: ${task.taskId} (${task.taskType}/${task.role}) ${elapsedSeconds}s elapsed`;
}
async function runStepWithHeartbeat(task, reporter, run) {
  if (!task || !reporter) {
    return run();
  }
  const startedAt = Date.now();
  const timer = setInterval(() => {
    const elapsedSeconds = Math.max(1, Math.floor((Date.now() - startedAt) / 1000));
    reportProgress(reporter, formatMissionHeartbeat(task, elapsedSeconds));
  }, MISSION_HEARTBEAT_INTERVAL_MS);
  timer.unref();
  try {
    return await run();
  } finally {
    clearInterval(timer);
  }
}
async function runMissionLoop(missionId, store, initialLines, progress) {
  const lines = [...initialLines];
  const maxSteps = 50;
  for (let step = 0;step < maxSteps; step += 1) {
    const execution = await getMissionExecutionState(store, missionId);
    const providers = execution.mission.providers ?? await store.getProviderSelection();
    const validatorSupport = await inspectValidatorSupport();
    if (missionNeedsValidationSupport(execution.nextTask) && !validatorSupport.available) {
      const blockedLines = [
        `Mission ${missionId} is blocked on validate task ${execution.nextTask.taskId}.`,
        `Codex validator is unavailable (${validatorSupport.message}). Install/login Codex CLI or set ${VALIDATOR_RUNNER_ENV} to a local runner script or binary to continue.`,
        renderMissionStatus({
          mission: execution.mission,
          tasks: execution.tasks
        })
      ];
      lines.push(...blockedLines);
      for (const line of blockedLines) {
        reportProgress(progress, line);
      }
      return lines.join(`
`);
    }
    const worker = createWorkerAdapter(providers.worker, {
      onKimiStdoutChunk: (chunk) => {
        process.stderr.write(chunk);
      },
      onKimiStderrChunk: (chunk) => {
        process.stderr.write(chunk);
      }
    });
    const validator = createValidatorAdapter(providers.validator, {
      runCodexValidationSession: runValidatorSession
    });
    appendProviderInvocationLine(lines, execution.nextTask, progress);
    const result = await runStepWithHeartbeat(execution.nextTask, progress, () => resumeMission({
      missionId,
      store,
      worker,
      validator
    }));
    if (!result.advancedTask) {
      if (lines.length === 0) {
        const line = `Mission ${missionId} has no executable task to advance.`;
        lines.push(line);
        reportProgress(progress, line);
      }
      const missionStatus = renderMissionStatus({
        mission: result.mission,
        tasks: result.tasks
      });
      lines.push(missionStatus);
      reportProgress(progress, missionStatus);
      return lines.join(`
`);
    }
    appendAdvanceLines(lines, result, progress);
    if (!result.nextTask) {
      const missionStatus = renderMissionStatus({
        mission: result.mission,
        tasks: result.tasks
      });
      lines.push(missionStatus);
      reportProgress(progress, missionStatus);
      return lines.join(`
`);
    }
  }
  throw new Error(`mission ${missionId} exceeded ${maxSteps} runtime steps`);
}
async function main(argv = process.argv.slice(2)) {
  try {
    const { subcommand, args } = await parseArgs(argv);
    if (subcommand === "help") {
      console.log(renderUsage());
      return;
    }
    if (subcommand === "setup") {
      console.log(await renderSetup());
      return;
    }
    if (subcommand === "status") {
      console.log(await runStatus(args));
      return;
    }
    if (subcommand === "result") {
      console.log(await runResult(args));
      return;
    }
    if (subcommand === "cancel") {
      console.log(await runCancel(args));
      return;
    }
    if (subcommand === "start") {
      console.log(await runStart(args));
      return;
    }
    if (subcommand === "providers") {
      console.log(await runProviders(args));
      return;
    }
    if (subcommand === "resume") {
      console.log(await runResume(args));
      return;
    }
    console.error(`unsupported subcommand: ${subcommand}`);
    process.exitCode = 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exitCode = 1;
  }
}
main();
export {
  main as default
};

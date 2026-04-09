#!/usr/bin/env node

import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRuntimeStateStore } from "./lib/state.js";
import { renderMissionStatus } from "./lib/render.js";
import type { StartValidationInput } from "./adapters/validator.js";
import type { TaskRecord } from "./types/mission.js";
import {
  createValidatorAdapter,
  createWorkerAdapter,
  listValidatorProviders,
  listWorkerProviders,
  parseMissionProviderSelectionArgs,
} from "./lib/providers.js";
import {
  bootstrapMission,
  getMissionExecutionState,
  missionNeedsValidationSupport,
  resumeMission,
} from "./orchestrator/runner.js";

const VALIDATOR_RUNNER_ENV = "MISSION_CODEX_VALIDATOR_RUNNER";
const CODEX_BINARY_ENV = "CODEX_BINARY";
const HEARTBEAT_INTERVAL_ENV = "MISSION_HEARTBEAT_INTERVAL_MS";

type ExecutionOutcome = {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
};

type CollectChildOutputOptions = {
  stdinPayload?: string;
  onStdoutChunk?: (chunk: string) => void;
  onStderrChunk?: (chunk: string) => void;
};

type ValidatorSupportStatus = {
  available: boolean;
  mode: "configured" | "default";
  message: string;
};

const TERMINAL_MISSION_STATUSES = new Set(["succeeded", "failed", "canceled"]);
const DEFAULT_MISSION_HEARTBEAT_INTERVAL_MS = 15000;
const MISSION_HEARTBEAT_INTERVAL_MS = parseHeartbeatIntervalMs();

type MissionProgressReporter = (line: string) => void;

function parseHeartbeatIntervalMs(): number {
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

function renderUsage(): string {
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
    "  - `resume` advances one runnable task; if mission id is omitted it targets the latest active mission.",
  ].join("\n");
}

function createMissionProgressReporter(): MissionProgressReporter {
  return (line: string) => {
    process.stderr.write(`${line}\n`);
  };
}

function reportProgress(
  reporter: MissionProgressReporter | undefined,
  line: string
): void {
  if (!reporter) {
    return;
  }
  reporter(line);
}

function parseStdinArgument(raw: string): string[] {
  return raw
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0);
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function parseArgs(argv: string[]): Promise<{ subcommand: string; args: string[] }> {
  const [subcommand, ...rest] = argv;
  if (!subcommand) {
    throw new Error(`mission runtime bootstrap requires a subcommand\n${renderUsage()}`);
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

async function renderSetup(): Promise<string> {
  const store = await createRuntimeStateStore();
  const kimiAvailability = await createWorkerAdapter("kimi").inspectAvailability();
  const kimiLine = kimiAvailability.available
    ? `- kimi worker: available (local cli, ${kimiAvailability.message})`
    : `- kimi worker: unavailable (local cli, ${kimiAvailability.message})`;
  const validatorSupport = await inspectValidatorSupport();
  const validatorLine = validatorSupport.available
    ? `- codex validator: available (${validatorSupport.message})`
    : `- codex validator: unavailable (${validatorSupport.message})`;
  const providerSelection = await store.getProviderSelection();

  return [
    "Mission runtime setup",
    "Providers:",
    "- claude orchestrator: available (runtime-local)",
    kimiLine,
    validatorLine,
    "Selected defaults:",
    `- worker: ${providerSelection.worker}`,
    `- validator: ${providerSelection.validator}`,
  ].join("\n");
}

function configuredValidatorRunner(): string | null {
  const candidate = process.env[VALIDATOR_RUNNER_ENV]?.trim();
  return candidate ? candidate : null;
}

function configuredCodexBinary(): string {
  const candidate = process.env[CODEX_BINARY_ENV]?.trim();
  return candidate ? candidate : "codex";
}

function resolveConfiguredValidatorRunnerCommand(): { command: string; args: string[] } | null {
  const runner = configuredValidatorRunner();
  if (!runner) {
    return null;
  }

  if (/\.(?:[cm]?js|ts)$/i.test(runner)) {
    return {
      command: "bun",
      args: [runner],
    };
  }

  return {
    command: runner,
    args: [],
  };
}

async function collectChildOutput(
  child: ReturnType<typeof spawn>,
  options: CollectChildOutputOptions = {}
): Promise<ExecutionOutcome> {
  const { stdinPayload, onStdoutChunk, onStderrChunk } = options;
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];

  child.stdout?.on("data", (chunk: Buffer) => {
    const buffered = Buffer.from(chunk);
    stdoutChunks.push(buffered);
    if (onStdoutChunk) {
      onStdoutChunk(buffered.toString("utf8"));
    }
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    const buffered = Buffer.from(chunk);
    stderrChunks.push(buffered);
    if (onStderrChunk) {
      onStderrChunk(buffered.toString("utf8"));
    }
  });

  const exitResult = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve, reject) => {
      child.on("error", reject);
      child.on("close", (code, signal) => resolve({ code, signal }));
      if (stdinPayload === undefined) {
        child.stdin?.end();
        return;
      }
      child.stdin?.end(stdinPayload);
    }
  );

  return {
    code: exitResult.code,
    signal: exitResult.signal,
    stdout: Buffer.concat(stdoutChunks).toString("utf8").trim(),
    stderr: Buffer.concat(stderrChunks).toString("utf8").trim(),
  };
}

async function inspectDefaultCodexSupport(): Promise<ValidatorSupportStatus> {
  try {
    const child = spawn(configuredCodexBinary(), ["login", "status"], {
      cwd: process.cwd(),
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const outcome = await collectChildOutput(child);
    if (outcome.code === 0) {
      return {
        available: true,
        mode: "default",
        message: `default codex cli, ${outcome.stdout || "logged in"}`,
      };
    }
    return {
      available: false,
      mode: "default",
      message:
        outcome.stderr ||
        outcome.stdout ||
        `run \`codex login status\` successfully or set ${VALIDATOR_RUNNER_ENV} to override`,
    };
  } catch (error) {
    return {
      available: false,
      mode: "default",
      message: `${configuredCodexBinary()} not available (${error instanceof Error ? error.message : String(error)}). Set ${VALIDATOR_RUNNER_ENV} to override.`,
    };
  }
}

async function inspectValidatorSupport(): Promise<ValidatorSupportStatus> {
  const runner = configuredValidatorRunner();
  if (runner) {
    return {
      available: true,
      mode: "configured",
      message: `runner: ${runner}`,
    };
  }
  return inspectDefaultCodexSupport();
}

async function runConfiguredValidatorSession(input: StartValidationInput): Promise<unknown> {
  const command = resolveConfiguredValidatorRunnerCommand();
  if (!command) {
    throw new Error(`validator runner is not configured: set ${VALIDATOR_RUNNER_ENV}`);
  }

  const child = spawn(command.command, command.args, {
    cwd: input.cwd,
    env: process.env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const outcome = await collectChildOutput(child, {
    stdinPayload: `${JSON.stringify(input)}\n`,
    onStderrChunk: (chunk) => {
      process.stderr.write(chunk);
    },
  });
  if (outcome.code !== 0) {
    throw new Error(
      outcome.stderr ||
        `validator runner exited with code ${outcome.code}${
          outcome.signal ? ` (${outcome.signal})` : ""
        }`
    );
  }
  if (!outcome.stdout) {
    throw new Error("validator runner returned no output");
  }

  return JSON.parse(outcome.stdout);
}

function buildDefaultCodexValidatorPrompt(input: StartValidationInput): string {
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
    input.prompt,
  ].join("\n");
}

async function runDefaultCodexValidatorSession(input: StartValidationInput): Promise<unknown> {
  const tempDir = await mkdtemp(path.join(tmpdir(), "mission-codex-validator-"));
  const lastMessagePath = path.join(tempDir, "last-message.json");

  try {
    const child = spawn(
      configuredCodexBinary(),
      [
        "exec",
        "-C",
        input.cwd,
        "--skip-git-repo-check",
        "-s",
        "read-only",
        "-o",
        lastMessagePath,
        buildDefaultCodexValidatorPrompt(input),
      ],
      {
        cwd: input.cwd,
        env: process.env,
        stdio: ["ignore", "ignore", "pipe"],
      }
    );
    const outcome = await collectChildOutput(child, {
      onStderrChunk: (chunk) => {
        process.stderr.write(chunk);
      },
    });
    if (outcome.code !== 0) {
      throw new Error(
        outcome.stderr ||
          `codex default validator exited with code ${outcome.code}${
            outcome.signal ? ` (${outcome.signal})` : ""
          }`
      );
    }

    const lastMessage = (await readFile(lastMessagePath, "utf8")).trim();
    if (!lastMessage) {
      throw new Error("codex default validator returned no output");
    }
    return JSON.parse(lastMessage);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

async function runValidatorSession(input: StartValidationInput): Promise<unknown> {
  if (configuredValidatorRunner()) {
    return runConfiguredValidatorSession(input);
  }
  return runDefaultCodexValidatorSession(input);
}

async function runStatus(args: string[]): Promise<string> {
  const store = await createRuntimeStateStore();
  const missionId = args[0];
  const mission = missionId
    ? await store.readMission(missionId)
    : (await store.listMissions())[0] ?? null;

  if (!mission) {
    return "No mission found in current workspace.";
  }

  const tasks = await store.listTasks(mission.missionId);
  return renderMissionStatus({ mission, tasks });
}

async function runResult(args: string[]): Promise<string> {
  const store = await createRuntimeStateStore();
  const missionId = args[0];
  const mission = missionId
    ? await store.readMission(missionId)
    : (await store.listMissions())[0] ?? null;

  if (!mission) {
    return "No mission result available yet.";
  }
  if (!mission.result?.summary) {
    return `Mission ${mission.missionId} has no result yet.`;
  }
  return `Mission ${mission.missionId} result: ${mission.result.summary}`;
}

async function runCancel(args: string[]): Promise<string> {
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
  const pendingStatuses = new Set<TaskRecord["status"]>([
    "pending",
    "running",
    "blocked",
  ]);
  const unfinishedTasks = tasks.filter((task) => pendingStatuses.has(task.status));

  await Promise.all(
    unfinishedTasks.map((task) =>
      store.upsertTask({
        ...task,
        status: "canceled",
        updatedAt: now,
      })
    )
  );

  await store.upsertMission({
    ...mission,
    status: "canceled",
    updatedAt: now,
  });
  return `Mission ${missionId} canceled.`;
}

async function runStart(args: string[]): Promise<string> {
  const prompt = args.join(" ").trim();
  if (!prompt) {
    return "start requires a mission prompt.";
  }
  const store = await createRuntimeStateStore();
  const providers = await store.getProviderSelection();
  const result = await bootstrapMission({
    prompt,
    store,
    providers,
  });

  const lines = [
    `Mission bootstrapped: ${result.mission.missionId}`,
    `Providers: worker ${result.mission.providers?.worker} | validator ${result.mission.providers?.validator}`,
    `Milestones planned: ${result.mission.plan?.milestones.length ?? 1}`,
    ...result.tasks.map(
      (task) => `- ${task.taskId} (${task.taskType}/${task.role}) ${task.status} ${task.title}`
    ),
  ];
  const progress = createMissionProgressReporter();
  for (const line of lines) {
    reportProgress(progress, line);
  }
  return runMissionLoop(result.mission.missionId, store, lines, progress);
}

async function runProviders(args: string[]): Promise<string> {
  const store = await createRuntimeStateStore();
  const selection = parseMissionProviderSelectionArgs(args);

  if (selection) {
    await store.upsertProviderSelection(selection);
    return [
      "Mission provider defaults updated.",
      `- worker: ${selection.worker}`,
      `- validator: ${selection.validator}`,
    ].join("\n");
  }

  const current = await store.getProviderSelection();
  return [
    "Mission provider defaults",
    `- worker: ${current.worker}`,
    `- validator: ${current.validator}`,
    `Available worker providers: ${listWorkerProviders()}`,
    `Available validator providers: ${listValidatorProviders()}`,
  ].join("\n");
}

async function runResume(args: string[]): Promise<string> {
  const store = await createRuntimeStateStore();
  const requestedMissionId = args[0]?.trim() ?? "";
  const missionId =
    requestedMissionId.length > 0
      ? requestedMissionId
      : await resolveLatestActiveMissionId(store);
  if (!missionId) {
    return "resume requires a mission id or an active mission in this workspace.";
  }
  const execution = await getMissionExecutionState(store, missionId);
  const providers = execution.mission.providers ?? (await store.getProviderSelection());
  const validatorSupport = await inspectValidatorSupport();
  if (missionNeedsValidationSupport(execution.nextTask) && !validatorSupport.available) {
    return [
      `Mission ${missionId} is blocked on validate task ${execution.nextTask!.taskId}.`,
      `Codex validator is unavailable (${validatorSupport.message}). Install/login Codex CLI or set ${VALIDATOR_RUNNER_ENV} to a local runner script or binary to continue.`,
      renderMissionStatus({
        mission: execution.mission,
        tasks: execution.tasks,
      }),
    ].join("\n");
  }

  const worker = createWorkerAdapter(providers.worker, {
    onKimiStdoutChunk: (chunk) => {
      process.stderr.write(chunk);
    },
    onKimiStderrChunk: (chunk) => {
      process.stderr.write(chunk);
    },
  });
  const validator = createValidatorAdapter(providers.validator, {
    runCodexValidationSession: runValidatorSession,
  });
  const progress = createMissionProgressReporter();
  const lines: string[] = [];
  appendProviderInvocationLine(lines, execution.nextTask, progress);
  const result = await runStepWithHeartbeat(execution.nextTask, progress, () =>
    resumeMission({
      missionId,
      store,
      worker,
      validator,
    })
  );

  if (!result.advancedTask) {
    const emptyLine = `Mission ${missionId} has no executable task to advance.`;
    const status = renderMissionStatus({
      mission: result.mission,
      tasks: result.tasks,
    });
    lines.push(emptyLine, status);
    reportProgress(progress, emptyLine);
    reportProgress(progress, status);
    return lines.join("\n");
  }

  appendAdvanceLines(lines, result, progress);
  const missionStatus = renderMissionStatus({
    mission: result.mission,
    tasks: result.tasks,
  });
  lines.push(missionStatus);
  reportProgress(progress, missionStatus);
  return lines.join("\n");
}

async function resolveLatestActiveMissionId(
  store: Awaited<ReturnType<typeof createRuntimeStateStore>>
): Promise<string | null> {
  const missions = await store.listMissions();
  const active = missions.find((mission) => !TERMINAL_MISSION_STATUSES.has(mission.status));
  return active?.missionId ?? null;
}

function appendAdvanceLines(
  lines: string[],
  result: Awaited<ReturnType<typeof resumeMission>>,
  progress?: MissionProgressReporter
): void {
  if (!result.advancedTask) {
    return;
  }

  const advancedLine = `Advanced task: ${result.advancedTask.taskId} (${result.advancedTask.taskType}/${result.advancedTask.role}) -> ${result.advancedTask.status}`;
  lines.push(advancedLine);
  reportProgress(progress, advancedLine);
  if (result.createdTasks.length > 0) {
    const queuedLines = result.createdTasks.map(
      (task) => `Queued task: ${task.taskId} (${task.taskType}/${task.role}) ${task.status}`
    );
    lines.push(...queuedLines);
    for (const line of queuedLines) {
      reportProgress(progress, line);
    }
  }
}

function appendProviderInvocationLine(
  lines: string[],
  task: TaskRecord | null,
  progress?: MissionProgressReporter
): void {
  if (!task) {
    return;
  }

  const line = `Calling ${task.role}: ${task.taskId} (${task.taskType}) ${task.title}`;
  lines.push(line);
  reportProgress(progress, line);
}

function formatMissionHeartbeat(
  task: TaskRecord,
  elapsedSeconds: number
): string {
  return `Task still running: ${task.taskId} (${task.taskType}/${task.role}) ${elapsedSeconds}s elapsed`;
}

async function runStepWithHeartbeat<T>(
  task: TaskRecord | null,
  reporter: MissionProgressReporter | undefined,
  run: () => Promise<T>
): Promise<T> {
  if (!task || !reporter) {
    return run();
  }

  const startedAt = Date.now();
  const timer = setInterval(() => {
    const elapsedSeconds = Math.max(
      1,
      Math.floor((Date.now() - startedAt) / 1000)
    );
    reportProgress(reporter, formatMissionHeartbeat(task, elapsedSeconds));
  }, MISSION_HEARTBEAT_INTERVAL_MS);
  timer.unref();

  try {
    return await run();
  } finally {
    clearInterval(timer);
  }
}

async function runMissionLoop(
  missionId: string,
  store: Awaited<ReturnType<typeof createRuntimeStateStore>>,
  initialLines: string[],
  progress?: MissionProgressReporter
): Promise<string> {
  const lines = [...initialLines];
  const maxSteps = 50;

  for (let step = 0; step < maxSteps; step += 1) {
    const execution = await getMissionExecutionState(store, missionId);
    const providers = execution.mission.providers ?? (await store.getProviderSelection());
    const validatorSupport = await inspectValidatorSupport();
    if (missionNeedsValidationSupport(execution.nextTask) && !validatorSupport.available) {
      const blockedLines = [
        `Mission ${missionId} is blocked on validate task ${execution.nextTask!.taskId}.`,
        `Codex validator is unavailable (${validatorSupport.message}). Install/login Codex CLI or set ${VALIDATOR_RUNNER_ENV} to a local runner script or binary to continue.`,
        renderMissionStatus({
          mission: execution.mission,
          tasks: execution.tasks,
        }),
      ];
      lines.push(...blockedLines);
      for (const line of blockedLines) {
        reportProgress(progress, line);
      }
      return lines.join("\n");
    }

    const worker = createWorkerAdapter(providers.worker, {
      onKimiStdoutChunk: (chunk) => {
        process.stderr.write(chunk);
      },
      onKimiStderrChunk: (chunk) => {
        process.stderr.write(chunk);
      },
    });
    const validator = createValidatorAdapter(providers.validator, {
      runCodexValidationSession: runValidatorSession,
    });
    appendProviderInvocationLine(lines, execution.nextTask, progress);
    const result = await runStepWithHeartbeat(execution.nextTask, progress, () =>
      resumeMission({
        missionId,
        store,
        worker,
        validator,
      })
    );

    if (!result.advancedTask) {
      if (lines.length === 0) {
        const line = `Mission ${missionId} has no executable task to advance.`;
        lines.push(line);
        reportProgress(progress, line);
      }
      const missionStatus = renderMissionStatus({
        mission: result.mission,
        tasks: result.tasks,
      });
      lines.push(missionStatus);
      reportProgress(progress, missionStatus);
      return lines.join("\n");
    }

    appendAdvanceLines(lines, result, progress);
    if (!result.nextTask) {
      const missionStatus = renderMissionStatus({
        mission: result.mission,
        tasks: result.tasks,
      });
      lines.push(missionStatus);
      reportProgress(progress, missionStatus);
      return lines.join("\n");
    }
  }

  throw new Error(`mission ${missionId} exceeded ${maxSteps} runtime steps`);
}

export default async function main(
  argv: string[] = process.argv.slice(2)
): Promise<void> {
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

void main();
